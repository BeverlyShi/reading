/**
 * summary/summarizer.ts — 滚动摘要生成编排（BEV-362）
 *
 * 触发/回落/失效/降级见 Linear BEV-362 §3。模型固定 deepseek flash（thinking=false, json），
 * 只输出 SummaryPatch；版本/校验/应用/裁剪由 patch.ts 负责。模型调用可注入，便于单测不打网络。
 *
 * 降级底线：摘要失败绝不阻塞用户提问，也不猜测远距离指代——生成失败时调用方标 failed 并只用近期原文。
 */

import { chatComplete } from '../../llm/llmClient';
import type { LlmMessage } from '../../llm/types';
import { withLlmTrace } from '../traceLlm';
import { parseJsonLoose } from '../../jsonParse';
import {
  parseRef,
  type ConversationTurn,
  type MemoryScope,
  type RollingSummary,
  type SummaryPatch,
} from '../protocol';
import { estimateConversationTokens, TOKEN_BUDGET } from '../tokens';
import { applySummaryPatch, assertSummaryPatch, type ApplyPatchResult } from './patch';

export const SUMMARIZER_VERSION = 'agentv2-summarizer-1';

/** 近期逐字上下文是否超过触发阈值 */
export function shouldTriggerSummary(recentTurns: ConversationTurn[]): boolean {
  return estimateConversationTokens(recentTurns) > TOKEN_BUDGET.summaryTrigger;
}

function foldFnv1a(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h;
}

/**
 * 链式 sourceHash（FNV-1a：先折入上一版 hash，再折入本次挤出段的 `id:content`）。
 *
 * 语义是「血统打点」而非失效检测：摘要的覆盖范围随会话增长只增不减，早期已被覆盖的原文
 * 迟早滑出加载窗口，拿当前窗口重算全量 hash 去比对必然对不上——这正是长会话必然误判
 * stale、每轮退化成全量重建丢记忆的根因。失效判定已收归 status='stale' 单一通道
 * （写侧编辑消息 / schema 降级），hash 只用来标记「这一版摘要是沿哪条链累积出来的」。
 *
 * prevHash=null 时与旧的全量 computeSourceHash(turns) 逐位相同——空串折入是 FNV 恒等
 * 操作。老库旧行的全量 hash 因此可以直接当链种子：平滑接链、零迁移，不升
 * SUMMARY_SCHEMA_VERSION。（research/actionId.ts 注释提到的「computeSourceHash 同款
 * FNV-1a」指的就是这里的折叠算法。）
 */
export function computeChainedSourceHash(
  prevHash: string | null,
  evictedTurns: ConversationTurn[],
): string {
  let h = foldFnv1a(0x811c9dc5, prevHash ?? '');
  for (const t of evictedTurns) {
    h = foldFnv1a(h, `${t.messageId}:${t.content}\n`);
  }
  return (h >>> 0).toString(16);
}

/**
 * 从 ref 中取出「本应表示消息」的裸 id：模型可能直接输出裸 messageId（旧约定，
 * summary.test.ts 既有用例即此形态），也可能输出已按 protocol/refs.ts 加了
 * `message:<id>` 前缀的 ref——两种输出都必须能通过校验，否则合法引用会被错杀。
 * 只解 message kind：非消息类 ref（如 book:xxx）本就不在本会话消息 id 集合里，
 * 校验失败是既有、预期行为，不受本次改动影响。
 */
function extractMessageId(ref: string): string {
  const parsed = parseRef(ref);
  return parsed?.kind === 'message' ? parsed.id : ref;
}

/** ref 真值校验器：ref（裸 messageId 或 message:<id> 前缀）必须是本会话已知消息 id */
export function refValidatorFromTurns(turns: ConversationTurn[]): (ref: string) => boolean {
  const ids = new Set(turns.map(t => t.messageId));
  return ref => ids.has(extractMessageId(ref));
}

/**
 * 注入式模型调用：给定提示，返回解析后的 SummaryPatch 候选（未校验外形）。
 * mode 区分增量与重建：重建时 prev 仍是既有摘要（保状态重建），但给定消息是「重新对齐的
 * 整段历史」而非新挤出的一段，提示词需要额外要求模型修正冲突项、保留无关项。
 */
export type SummaryPatchGenerator = (input: {
  prev: RollingSummary | null;
  evictedTurns: ConversationTurn[];
  mode?: 'update' | 'rebuild';
}) => Promise<unknown>;

/**
 * SummaryPatch 的完整 schema 文本（A3-a）。
 *
 * **两处同步**：本常量与 protocol/context.ts 的 SummaryPatch / SummaryConstraint /
 * SummaryDecision / SummaryReferent / SummaryPriorAnswer / SummaryOpenThread /
 * SummaryCorrection 字段逐一对应，改一边必须改另一边——否则模型照着过时的 schema 产出，
 * 新字段永远为空、废字段被 patch.ts 的元素级校验（sanitizeSummaryPatch）整条拒收。
 *
 * 之所以要把 schema 写进提示词：旧提示词只用一句自然语言描述该记什么，模型得靠猜字段名，
 * 缺必填、枚举写成中文是常态；元素级校验上线后这些都会被拒收，命中率直接反映在遥测里。
 */
const SUMMARY_PATCH_SCHEMA = `SummaryPatch 字段（全部可选，除 summarizerVersion / coveredThroughMessageId 外没有的就不要给）：
- summarizerVersion: string（固定值，见下）
- coveredThroughMessageId: string（本次移出消息中最后一条的 id）
- setActiveGoal: { text: string, sourceMessageId: string } | null（历史目标索引；null 表示清空。它不是下一轮当前目标）
- addUserProvidedContext: [{ text: string, sourceMessageId: string }]
- addConstraints: [{ type: "source"|"scope"|"time"|"format"|"language"|"depth", value: string,
    scope: "turn"|"conversation", sourceMessageId: string, status: "active"|"superseded" }]
- supersedeConstraintSourceIds: [string]（按 sourceMessageId 作废既有约束）
- addDecisions: [{ text: string, sourceMessageId: string, relatedRefs: [string] }]
- upsertReferents: [{ expression: string, targetRef: string, label: string, lastMentionMessageId: string }]
    （expression 只能是仍需消解的代词/指示词/序数指代，如“它”“上述”“第二个观点”；
    人名、书名、领域概念等普通实体不是 referent，不得写入）
- addPriorAnswers: [{ messageRef: string, summary: string, evidenceIds: [string], limitations: [string] }]
- upsertOpenThreads: [{ text: string, sourceMessageId: string, status: "open"|"resolved"|"abandoned" }]
    （只用来**新增**未完成问题；要关闭已有线程请用下面的 resolveThreadSourceIds）
- resolveThreadSourceIds: [string]（把「当初在这条消息里提出的」未决问题标记为已解决；
    旧摘要状态 openThreads 里每条都带 sourceMessageId，直接填那个 id 即可，不必复述原文）
- addCorrections: [{ sourceMessageId: string, supersededRef: string, correction: string }]
枚举值必须逐字使用上面的英文字面量，不要翻译；数组字段的每个元素都必须填齐全部字段，
缺字段的元素会被整条丢弃。`;

/**
 * few-shot 示例（A3-a）：两轮对话 → 最小可用 patch。
 * 只演示最常见的三类产出（目标 / 约束 / 指代），刻意不铺满全部字段——示例越长模型越
 * 倾向于照抄形状硬凑内容，产出一堆编造的 ref。
 */
const SUMMARY_PATCH_EXAMPLE = `示例——
移出的对话轮：
[msg-a1] user: 我在读《置身事内》，帮我梳理地方政府的融资渠道，只用书里的内容
[msg-a2] assistant: 书中把融资渠道分为土地财政、城投平台债与专项债三类……
应输出：
{"summarizerVersion":"<固定值>","coveredThroughMessageId":"msg-a2",
 "setActiveGoal":{"text":"梳理地方政府的融资渠道","sourceMessageId":"msg-a1"},
 "addConstraints":[{"type":"source","value":"只用书内内容，不检索网络","scope":"conversation",
   "sourceMessageId":"msg-a1","status":"active"}],
 "upsertReferents":[{"expression":"这三类","targetRef":"msg-a2",
   "label":"土地财政/城投平台债/专项债","lastMentionMessageId":"msg-a2"}]}
（若旧摘要状态的 openThreads 里有一条 {"text":"还没讲专项债","sourceMessageId":"msg-a0",
 "status":"open"}，而上面的消息已经把它讲清楚了，就再加一项
 "resolveThreadSourceIds":["msg-a0"]，不要用 upsertOpenThreads 复述那句话。）`;

/**
 * 生成提示词（A3-a 起导出，供单测直接断言内容——提示词是这条链上最容易悄悄退化的环节）。
 */
export function buildPrompt(
  prev: RollingSummary | null,
  evictedTurns: ConversationTurn[],
  mode: 'update' | 'rebuild' = 'update',
): string {
  const prevJson = prev ? JSON.stringify(prev.state) : '{}';
  const msgs = evictedTurns
    .map(t => `[${t.messageId}] ${t.role}: ${t.content}`)
    .join('\n');
  // 重建（消息被编辑/删除后重新对齐）不是「从零重写」：旧摘要里还有大量来自更早历史、
  // 本次给不到原文的条目，抹掉它们就是丢记忆——只让模型修正与给定消息冲突的部分。
  const rebuildNote = mode === 'rebuild'
    ? [
      '本次为「重建」：旧摘要状态中与下列消息冲突的条目，用 supersedeConstraintSourceIds'
      + ' 作废、用 addCorrections 记录纠正；与下列消息无关的条目（来自更早历史）一律原样保留，不要试图删除或重写。',
    ]
    : [];
  return [
    '你是对话状态摘要器。基于「旧摘要状态」与「移出的已完成对话轮」，输出严格 JSON 的 SummaryPatch。',
    '只记录：历史目标、用户约束/确认决定/纠正、长距离指代、未完成问题、旧回答摘要及其来源消息 id。',
    '当前任务目标永远由最新 user message 决定；旧摘要里的 goal 只是 historicalGoal，不得延续为当前目标。',
    'provenance/validation 是代码可信度字段，不得输出或猜测；摘要模型产出的约束与旧回答默认未验证，不能自行声明 validated。',
    'referents 只记录仍需回看历史才能消解的指代表达；普通领域实体即使反复出现也不得登记为 referent。',
    '不要输出证据原文、工具结果、思考过程。所有 ref 必须来自给定消息的真实 messageId，禁止编造 ID；',
    '直接写消息 id 本身即可（如 upsertReferents[].targetRef 填给定消息前 [] 里的那串 id）。',
    `summarizerVersion 固定为 "${SUMMARIZER_VERSION}"，coveredThroughMessageId 取移出消息中最后一条的 id。`,
    ...rebuildNote,
    '',
    SUMMARY_PATCH_SCHEMA,
    '',
    SUMMARY_PATCH_EXAMPLE,
    '',
    `旧摘要状态：${prevJson}`,
    '移出的对话轮：',
    msgs,
  ].join('\n');
}

/** 默认生成器：走 flash（thinking=false, json）。apiKey 由调用方经 opts 传入或 keychain 解析 */
export function createDefaultGenerator(apiKey?: string): SummaryPatchGenerator {
  return async ({ prev, evictedTurns, mode }) => {
    const messages: LlmMessage[] = [{ role: 'user', content: buildPrompt(prev, evictedTurns, mode) }];
    const result = await withLlmTrace('滚动摘要', messages, () => chatComplete(
      'summary',
      messages,
      { thinking: false, responseFormat: 'json', temperature: 0, apiKey },
    ));
    // 用 parseJsonLoose 而非裸 JSON.parse：模型常包 ``` 围栏或尾随说明，
    // 这类纯格式瑕疵不该让整份摘要降级（与仓库其余 LLM-JSON 调用点一致）。
    return parseJsonLoose<unknown>(result.content);
  };
}

/** update / rebuild 的共同尾段：调模型 → 校验外形 → 用代码权威值应用 patch */
async function generateAndApply(params: {
  conversationId: string;
  prev: RollingSummary | null;
  /** 本次交给模型的消息段 */
  turns: ConversationTurn[];
  /** ref 真值校验域（可比 turns 更宽） */
  refScope: ConversationTurn[];
  sourceHash: string;
  mode: 'update' | 'rebuild';
  generate: SummaryPatchGenerator;
  /** 新条目的范围盖章器（§4.2）；本层只透传，回查在接线层（maintenance.ts） */
  scopeOf?: (sourceMessageId: string) => MemoryScope | undefined;
}): Promise<ApplyPatchResult> {
  // 空消息段没有任何可派生的覆盖游标——调用方应在此之前就跳过，走到这里说明接线出错。
  // 用下标而非 Array.prototype.at：tsconfig 的 lib 目标尚未到 ES2022
  const last: ConversationTurn | undefined = params.turns[params.turns.length - 1];
  if (!last) {
    throw new Error(`${params.mode}RollingSummary: evictedTurns 为空，无法派生 coveredThroughMessageId`);
  }
  const raw = await params.generate({
    prev: params.prev,
    evictedTurns: params.turns,
    mode: params.mode,
  });
  assertSummaryPatch(raw);
  const patch: SummaryPatch = raw;
  // 元素级校验（sanitizeSummaryPatch）不在这里显式调一次：它已内联在 applySummaryPatch 里，
  // 保证任何调用点都过同一道门，拒收计数也和 ref 拒收出自同一次应用（见 patch.ts 头注释）。
  return applySummaryPatch({
    prev: params.prev,
    patch,
    conversationId: params.conversationId,
    sourceHash: params.sourceHash,
    coveredThroughMessageId: last.messageId,
    summarizerVersion: SUMMARIZER_VERSION,
    refValidator: refValidatorFromTurns(params.refScope),
    ...(params.scopeOf ? { scopeOf: params.scopeOf } : {}),
  });
}

/**
 * 用移出的对话轮生成/更新摘要（不落库；持久化由调用方决定）。
 * 失败（模型/解析/校验）时抛错，由调用方降级——绝不静默产出坏摘要。
 *
 * 覆盖游标以「本次挤出段末条」为权威值：这是代码能确定性推导的事实，模型输出只做打点。
 * sourceHash 在上一版 hash 上接链（只折入本次挤出段），不再重算全量——见
 * computeChainedSourceHash 的说明。
 *
 * coveredTurns 的语义已收窄：只服务 refValidatorFromTurns（判定模型给的 ref 是否是本次
 * 加载窗口内的真实消息），不再参与 hash 计算。
 */
export function updateRollingSummary(params: {
  conversationId: string;
  prev: RollingSummary | null;
  evictedTurns: ConversationTurn[];
  coveredTurns: ConversationTurn[];
  generate: SummaryPatchGenerator;
  scopeOf?: (sourceMessageId: string) => MemoryScope | undefined;
}): Promise<ApplyPatchResult> {
  return generateAndApply({
    conversationId: params.conversationId,
    prev: params.prev,
    turns: params.evictedTurns,
    refScope: params.coveredTurns,
    sourceHash: computeChainedSourceHash(params.prev?.sourceHash ?? null, params.evictedTurns),
    mode: 'update',
    generate: params.generate,
    ...(params.scopeOf ? { scopeOf: params.scopeOf } : {}),
  });
}

/**
 * 保状态重建：消息被编辑/删除（status='stale'）后，拿当前窗口内的全部待覆盖历史重新对齐。
 *
 * prev 不是 null——重建的是「覆盖范围」，不是「记忆」：旧摘要里来自更早历史（已滑出窗口、
 * 本次拿不到原文）的条目必须保留，模型只负责用 supersede/correction 修正与给定消息冲突
 * 的部分（见 buildPrompt 的 rebuild 分支）。prev=null 式的从零重写等于每次编辑消息都
 * 清空长期记忆。
 *
 * sourceHash 以 chain(null, coveredTurns) 在当前窗口处重锚：链在此断开并重新起头，
 * 之后的增量再从这里接下去。
 *
 * refScope 与 coveredTurns 是两件事（A3-e）：coveredTurns 是「本次喂给模型的这一批」，
 * refScope 是「模型给的 ref 允许落在哪个范围」。重建会被分批，若不拆开这两个参数，首批的
 * 校验域就只有那一小批消息——模型引用同一段历史里靠后的消息全被当成编造拒收。缺省回落到
 * coveredTurns（单批重建时两者本就相同）。
 *
 * chainFrom 缺省 null = 在当前窗口重锚（整段重建的第一批）；分轮续跑的重建（上一轮被
 * MAX_BATCHES_PER_RUN 截断，见 maintenance.ts rebuildResumeIndex）要传上一版 hash 接着
 * 链下去，否则每轮都重锚一次，链上就再也读不出「已经重建到哪」。
 */
export function rebuildRollingSummary(params: {
  conversationId: string;
  prev: RollingSummary | null;
  coveredTurns: ConversationTurn[];
  refScope?: ConversationTurn[];
  chainFrom?: string | null;
  generate: SummaryPatchGenerator;
  scopeOf?: (sourceMessageId: string) => MemoryScope | undefined;
}): Promise<ApplyPatchResult> {
  return generateAndApply({
    conversationId: params.conversationId,
    prev: params.prev,
    turns: params.coveredTurns,
    refScope: params.refScope ?? params.coveredTurns,
    sourceHash: computeChainedSourceHash(params.chainFrom ?? null, params.coveredTurns),
    mode: 'rebuild',
    generate: params.generate,
    ...(params.scopeOf ? { scopeOf: params.scopeOf } : {}),
  });
}
