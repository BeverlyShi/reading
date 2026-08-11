/**
 * Evidence Decision Policy（Trace/UI 沿用用户已熟悉的 Sufficiency Gate 名称）：研究状态机的
 * 正式环节，也是 checklist 语义充分性的唯一判官。只做语义判断——不读库、不执行检索、不写
 * canonical 进度，输出的 nextQueries 只是**意图**，能否变成工具调用由 Runtime 决定。
 *
 * P2-1：system prompt 恢复为用户确认版本（允许合理推断/常识补全，取消「候选必须直接回答」的
 * 收紧口径，找回「新 query 不能扩大化用户问题」约束），输出契约相应从判别 union
 * `nextAcquisitions`（search | expand_page）收窄回纯 search 意图的 `nextQueries`——expand_page
 * 不再是 Gate 的输出形状，精读能力已随 P2-3 删除的 Action Resolver 一并下线。
 *
 * P2-3：judge() 增加一次原地修正重试（模式同 answer/composeServiceV2.compose）——首次输出
 * 校验失败时，把具体错误信息回灌给模型，只重新生成一次；两次都失败才把 ProtocolValidationError
 * 抛给调用方（research/loopDriver.ts assessEvidence），由它决定是否再问一次（repairAssessment）
 * 或按协议修复预算收口。
 *
 * P2-4：parseSufficiencyGateResult 内部分两层校验——语义层（verdict/decisionReason/dimensions，
 * 含 supportingAliases）与路由层（nextQueries：重复 query、语言、gapId、rationale）。路由层的
 * 错误不再抹除已经合法的语义判断：语义层通过而路由层失败时，抛出携带 `.semantic` 的
 * SufficiencyGateRoutingError，judge() 据此把重试提示收窄成「只重写 nextQueries」（并把已经
 * 合法的 verdict/decisionReason/dimensions 逐字回灌，供模型照抄），而不是让模型连已经判对的
 * dimensions 一起重新猜一遍。verdict='sufficient' 时若仍带杂质 nextQueries，按“裁剪并记录”
 * 处理而不是拒绝整份输出——sufficient 本就要求 nextQueries 为空，这是一个可以由代码直接修复的
 * 格式瑕疵，不值得因此丢弃整批语义判断（事故链回顾见本文件同目录
 * docs/agent-v2-十题验收回答校验失败分析-20260810.md §P2-4）。
 *
 * 特斯拉方案 3（docs/agent-v2-检索取证与收口修复主线-20260811.md §独立并行项）：判官拿到日期
 * 锚——payload 注入 currentDate（与 Probe 同源的 formatCurrentDateLine），候选行带上证据自身的
 * 发布日期（缺省显式渲染 [日期未知]），system prompt 相应加一条时效性硬对比规则。此前两侧都没有
 * 日期，同一批「8/7 收盘价」证据在"最新收盘价"提问下会被判 sufficient，成文以「最新」名义输出
 * 了三个月前的价格。
 */
import { chatComplete } from '../../llm/llmClient';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { parseJsonLoose } from '../../jsonParse';
import { formatCurrentDateLine } from '../currentDate';
import { ProtocolValidationError, type AnswerDimensionStatus } from '../protocol';
import { withLlmTrace } from '../traceLlm';
import type { EvidenceCandidate } from './evidenceRevision';
import { isQuerySubstantiallySame } from './queryFingerprint';
import { isQueryLanguageMismatch } from './tools/queryLanguage';
import { publishedDateTag } from './tools/toolResultView';

export const EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT = `你是一个问题判官，你的唯一职责是判断现有给出的文本是否能够回答用户提出的问题，并在证据不足时根据现有文本内容和query提出更精确的下一条检索 query。

判定规则：
1. 你需要要非常认真的研读给出的摘录文本的内容！！！。并检查 checklist。只有给出的文本也就是候选摘录可以回答该问题时，对应问题的status 才能是 "supported"，并且要列出真实出现的 src_N alias。在判断候选摘录是否可以回答问题时，可以对摘录内容进行合理推断，综合考虑所有的摘录内容从而进行回答
2. 如果碰到一个候选摘录只有少数信息缺失，你可以靠常识进行补全。你可以对问题和答案进行合理的推测，并结合你自己的常识进行回答。但是如果遇到你不了解的事情，一定要表达自己的局限性
3. 如果问题已经被充分回答，所有 necessity="required" 项均 supported 时，verdict="sufficient"，nextQueries 必须为空数组。
4. 如果判定摘录没有充分回答问题时，需要根据已有的摘录和query生成下一次检索的query。新的query必须和旧的query**实质不同**（不是换几个词或调换语序，要换检索角度或补限定词）。但是注意query不能扩大化用户的问题，保持研究的规范性
5. **确认缺席（confirmed_absent）**：当摘录**积极表明**所要的内容并不在当前可检索的来源里时，把该维度判成 "confirmed_absent"，**不要再为它产 query**。典型信号：材料明说该内容需要去某个外部网站/机构获取、明说它不在本书范围内、或明确指出它只以另一种形式存在。
   - confirmed_absent **必须**在 supportingAliases 里给出证明缺席的那条摘录 alias（就是说出"去某网站做测试""本书不含"的那条），不能为空。
   - 它和 missing 的区别是证据方向：missing 是"还没搜到"（继续搜有希望），confirmed_absent 是"搜到了，而材料告诉我们它不在这里"（再搜只是浪费）。拿不准就用 missing。
   - 所有 required 项都是 supported 或 confirmed_absent 时，verdict="sufficient"，nextQueries 为空——此时"充分"的含义是"取证到此为止"，不代表问题被完整回答，后续成文会如实说明。
   - 反例（不要这样做）：材料只是没提到某内容，就判 confirmed_absent。"没提到"是 missing。
6. 时效性硬对比：输入里的 currentDate 字段是**今天的日期**（格式 2026-08-11（周二）），候选行里 [日期: YYYY-MM-DD] 是这条证据本身的发布日期，[日期未知] 表示这条证据的日期查不到。当问题要求的是某个具体日期 D 的数据（"最新/今天/当前/昨天/最近一次"等相对说法一律以 currentDate 为基准折算出 D），日期 ≠ D 的候选和 [日期未知] 的候选都**不得单独**把对应 checklist 项判成 supported，也不得单独支撑 verdict="sufficient"——此时判 insufficient，并在 decisionReason / analysis 里写明缺的是哪一天的数据、现有证据分别是哪一天的。日期与时效无关的问题不受本条约束。
7. query 使用 resourceLanguage 指定的语言；保留书名、术语和专名。
8. analysis 要短，只说明候选具体支持了什么或还缺什么。不要输出面向最终用户的答案。

只输出一个合法 JSON 对象，不要 Markdown 代码块，不要额外文字。结构必须是：
{
  "verdict": "sufficient" | "insufficient",
  "decisionReason": "一句话说明整体判定",
  "dimensions": [
    {
      "id": "完全复制 checklist 的 id",
      "status": "supported" | "missing" | "confirmed_absent",
      "supportingAliases": ["src_N"],
      "analysis": "证据支持点或精确缺口"
    }
  ],
  "nextQueries": [
    {
      "gapId": "status 仍为 missing 的 required 项的 id（confirmed_absent 项不得出现在这里）",
      "query": "改写后的下一条检索 query",
      "queryLanguage": "ISO 639-1",
      "rationale": "新 query 相比 currentQuery 补什么"
    }
  ]
}`;

export interface SufficiencyGateChecklistItem {
  id: string;
  label: string;
  necessity: 'required' | 'optional';
}

export interface SufficiencyGateInput {
  question: string;
  currentQuery: string;
  /**
   * 目标资源正文语言。阶段 5 起**可选**（§五-阶段5 的宽松模式）：纯网页研究、多语言 scope、
   * 语言未回填的书本就判不出唯一语言，此时 query 语言一致性校验相应放宽——与执行侧同口径
   * （检索第 5 道闸 tools/toolGate.checkQueryLanguage 在语言无法唯一确定时一律放行）。
   * 给出时校验一如既往严格：queryLanguage 必须与它一致，且 query 文本不得明显不符。
   */
  resourceLanguage?: 'zh' | 'en';
  checklist: SufficiencyGateChecklistItem[];
  /**
   * 阶段 2（方案 §3.3 末条）：结构化候选，来源是登记簿里的 EvidenceCandidate。Gate 与
   * Checkpoint 一律直接消费它，不再从展示文本、tool result 前缀或正则反解 alias；模型看到的
   * 候选文本由 renderCandidates 单向渲染出来（见 createSufficiencyGateService）。
   */
  candidates: EvidenceCandidate[];
  /** 该输入绑定的 Evidence Revision 与冻结契约（§3.9 幂等键，Gate 自身不解释这两个值） */
  evidenceRevisionId: string;
  taskContractHash: string;
}

export interface SufficiencyGateDimension {
  id: string;
  /** 三态语义见 protocol/researchAssessment.ts AnswerDimensionStatus */
  status: AnswerDimensionStatus;
  supportingAliases: string[];
  analysis: string;
}

/**
 * P2-1：Gate 的输出收窄回纯 search 意图（撤销 WP-9 的 search | expand_page 判别 union）——
 * 精读整页不再是判官能建议的动作，那条能力（如果还要）留给 Action Resolver。它仍然只是
 * **意图**——能不能变成真的工具调用，由 Runtime 按工具门禁、来源约束与预算决定
 * （sufficiencyCheckpoint.ts acquisitionCallsFromGate）。
 */
export interface SufficiencyGateNextQuery {
  gapId: string;
  query: string;
  queryLanguage: string;
  rationale: string;
}

export interface SufficiencyGateResult {
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: SufficiencyGateDimension[];
  nextQueries: SufficiencyGateNextQuery[];
}

/** P2-4：分层校验的语义层——verdict 与 dimensions 内部自洽，与 nextQueries 无关。 */
export interface SufficiencyGateSemantic {
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: SufficiencyGateDimension[];
}

/**
 * P2-4：路由层（nextQueries）校验失败、但语义层已经合法时抛出——携带语义层结论，
 * 供 judge() 的原地修正把重试范围收窄到「只重写 nextQueries」，不连带丢弃 verdict/dimensions。
 */
export class SufficiencyGateRoutingError extends ProtocolValidationError {
  constructor(public readonly semantic: SufficiencyGateSemantic, detail: string) {
    super('SufficiencyGateResult', detail);
    this.name = 'SufficiencyGateRoutingError';
  }
}

export interface SufficiencyGateService {
  judge(input: SufficiencyGateInput, signal: AbortSignal): Promise<SufficiencyGateResult>;
}

export type SufficiencyGateCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

const PROTOCOL = 'SufficiencyGateResult';
const ALIAS_PATTERN = /^src_\d+$/;
/** ISO 639-1 两字母语言码（宽松模式下 queryLanguage 只做格式校验，不限定 zh/en 之外的语言）。 */
const ISO_639_1_PATTERN = /^[a-z]{2}$/;

/**
 * 结构化候选 → 模型可见的候选文本（唯一的渲染方向）。行格式
 * `- src_N [book|web] 摘录`，web 候选在来源类型后多一个日期标记（`[日期: 2026-08-07]` /
 * 缺省时 `[日期未知]`）——特斯拉方案 3：判官要能拿证据日期跟 payload.currentDate 硬比，
 * 缺省绝不能省略不写，否则模型默认候选是新的，把三个月前的收盘价当"最新"放过。
 * book 候选没有发布日期语义，渲染逐字不变。
 */
export function renderCandidates(candidates: EvidenceCandidate[]): string {
  return candidates
    .map(candidate => {
      const date = candidate.sourceType === 'web' ? ` ${publishedDateTag(candidate.publishedAt)}` : '';
      return `- ${candidate.alias} [${candidate.sourceType}]${date} ${candidate.excerpt}`;
    })
    .join('\n\n');
}

function fail(detail: string): never {
  throw new ProtocolValidationError(PROTOCOL, detail);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${field} 必须是对象`);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${field} 必须是非空字符串`);
  return value.trim();
}

function aliasesIn(candidates: EvidenceCandidate[]): Set<string> {
  return new Set(candidates.map(candidate => candidate.alias));
}

export function assertSufficiencyGateResultShape(value: unknown): asserts value is SufficiencyGateResult {
  const root = record(value, PROTOCOL);
  if (root.verdict !== 'sufficient' && root.verdict !== 'insufficient') fail('verdict 不合法');
  text(root.decisionReason, 'decisionReason');
  if (!Array.isArray(root.dimensions)) fail('dimensions 必须是数组');
  // P2-1：契约从 nextAcquisitions（search | expand_page 判别 union）收窄回 nextQueries（纯
  // search）。旧契约的持久化 operation 输出在这里就会被拒——恢复路径按既有 fail-open 纪律
  // 当作「这批证据评不了」处理（换向或确定性收口），不会拿着读不懂的形状去路由
  // （见 loopDriver.ts assessEvidence）。
  if (!Array.isArray(root.nextQueries)) fail('nextQueries 必须是数组');
}

/** 语义层内部结论：checklist 逐项状态 + 仍开放的 required 缺口（供路由层复用，不重算）。 */
interface SemanticParseResult {
  semantic: SufficiencyGateSemantic;
  openRequired: SufficiencyGateChecklistItem[];
}

/**
 * P2-4 分层校验·语义层：verdict + decisionReason + dimensions（含 supportingAliases），以及
 * verdict 与「是否还有 required missing」的内部自洽。不看 nextQueries——路由层的任何错误都不该
 * 让这一层已经成立的结论被抹掉。
 */
function parseSemanticLayer(root: Record<string, unknown>, input: SufficiencyGateInput): SemanticParseResult {
  const checklistById = new Map(input.checklist.map(item => [item.id, item]));
  if (checklistById.size !== input.checklist.length || checklistById.size === 0) fail('checklist id 必须非空且唯一');
  const knownAliases = aliasesIn(input.candidates);
  const dimensions = (root.dimensions as unknown[]).map((raw, index): SufficiencyGateDimension => {
    const item = record(raw, `dimensions[${index}]`);
    const id = text(item.id, `dimensions[${index}].id`);
    if (!checklistById.has(id)) fail(`dimensions 包含未知 id：${id}`);
    if (item.status !== 'supported' && item.status !== 'missing' && item.status !== 'confirmed_absent') {
      fail(`${id} 的 status 不合法`);
    }
    if (!Array.isArray(item.supportingAliases)) fail(`${id} 的 supportingAliases 必须是数组`);
    const supportingAliases = item.supportingAliases.map((alias, aliasIndex) => {
      const parsed = text(alias, `${id}.supportingAliases[${aliasIndex}]`);
      if (!ALIAS_PATTERN.test(parsed) || !knownAliases.has(parsed)) fail(`${id} 使用未知 alias：${parsed}`);
      return parsed;
    });
    if (new Set(supportingAliases).size !== supportingAliases.length) fail(`${id} 的 supportingAliases 重复`);
    if (item.status === 'supported' && supportingAliases.length === 0) fail(`${id} supported 但没有真实 alias`);
    // 主线 B：confirmed_absent 是「证据积极表明内容不在可及来源中」，那条缺席证明摘录就是
    // 它的凭据——没有凭据的 confirmed_absent 等于无依据地宣布放弃搜索，比 missing 更危险
    // （missing 至少还会继续搜）。同时它也是 compose 能如实成文并带上引用的唯一材料来源
    // （researchOutcome.composeAllowlistOf 会放行这批别名），空了就又回到「零引用被
    // assertCitationConsistency 拒掉」的老路。
    if (item.status === 'confirmed_absent' && supportingAliases.length === 0) {
      fail(`${id} 判 confirmed_absent 但没有给出缺席证明的 alias`);
    }
    return {
      id,
      status: item.status,
      supportingAliases,
      analysis: text(item.analysis, `${id}.analysis`),
    };
  });
  const dimensionIds = dimensions.map(item => item.id);
  if (new Set(dimensionIds).size !== dimensionIds.length) fail('dimensions id 重复');
  if (dimensionIds.length !== input.checklist.length || input.checklist.some(item => !dimensionIds.includes(item.id))) {
    fail('dimensions 必须与 checklist id 一一对应');
  }

  const dimensionById = new Map(dimensions.map(item => [item.id, item]));
  // 主线 B：「还开着的缺口」只认 status==='missing'。confirmed_absent 与 supported 一样是
  // 终止状态——前者是「拿到了」，后者是「确认拿不到」，两者都不该再产 query。此前这里写的是
  // `!== 'supported'`，等价于把「已确认不在书里」硬编码成「必须再搜一条」，模型在 schema 上
  // 没有任何停止通道（见 protocol/researchAssessment.ts AnswerDimensionStatus 头注释）。
  const openRequired = input.checklist.filter(item => item.necessity === 'required'
    && dimensionById.get(item.id)?.status === 'missing');
  const verdict = root.verdict === 'sufficient' ? 'sufficient' as const : 'insufficient' as const;
  if (verdict === 'sufficient') {
    if (openRequired.length > 0) fail('sufficient 时仍有 required missing');
  } else if (openRequired.length === 0) {
    fail('insufficient 时必须有 required missing');
  }
  return {
    semantic: { verdict, decisionReason: text(root.decisionReason, 'decisionReason'), dimensions },
    openRequired,
  };
}

/**
 * P2-4 分层校验·路由层：nextQueries（重复 query、语言、gapId、rationale）。verdict='sufficient'
 * 时不再对杂质 nextQueries 报错——直接裁剪并在 judge() 侧记一条 console.warn，不把「模型多输出了
 * 一个空数组之外的东西」这种可机械修复的格式瑕疵升级成整份输出作废。
 */
function parseRoutingLayer(
  root: Record<string, unknown>,
  input: SufficiencyGateInput,
  semantic: SemanticParseResult,
  currentQueriesByGap: Record<string, string>,
): { nextQueries: SufficiencyGateNextQuery[]; trimmedNextQueries: number } {
  const rawNextQueries = root.nextQueries as unknown[];
  if (semantic.semantic.verdict === 'sufficient') {
    return { nextQueries: [], trimmedNextQueries: rawNextQueries.length };
  }
  if (rawNextQueries.length === 0) fail('insufficient 时必须提供下一条 query');
  const nextQueries = rawNextQueries.map((raw, index): SufficiencyGateNextQuery => {
    const field = `nextQueries[${index}]`;
    const item = record(raw, field);
    const gapId = text(item.gapId, `${field}.gapId`);
    // 每条下一条 query 都必须对应一个仍开放的 required gap。
    if (!semantic.openRequired.some(gap => gap.id === gapId)) {
      fail(`next query 指向的不是 missing required：${gapId}`);
    }
    const rationale = text(item.rationale, `${field}.rationale`);
    const query = text(item.query, `${field}.query`);
    const priorQuery = currentQueriesByGap[gapId] ?? input.currentQuery;
    // 方案 4b：与 toolGate 第 7 道闸「换措辞才放行」用同一把尺子（queryFingerprint 的
    // Dice 相似度），不再是 fingerprintQuery 全等比对。全等比对只归一空白与大小写，措辞
    // 微调即可绕过——Busy Brain 案例里模型连发 3 条近似 query 全部溜过这道校验。两处口径
    // 必须同源：这里判「太像了（拒）」、toolGate 判「够不够不同（放行）」，各写一份尺子会
    // 出现「Gate 放过、闸门拦下」的自相矛盾。
    if (isQuerySubstantiallySame(query, priorQuery)) fail(`${gapId} 的新 query 与旧 query 实质相同`);
    const queryLanguage = text(item.queryLanguage, `${field}.queryLanguage`);
    if (!ISO_639_1_PATTERN.test(queryLanguage)) fail(`${gapId} 的 queryLanguage 不合法`);
    // 宽松模式（resourceLanguage 缺省）：只校验 queryLanguage 自身格式合法，不比对目标语言——
    // 没有唯一目标语言可比，硬判只会把合法 query 判死（见 SufficiencyGateInput 注释）。
    if (input.resourceLanguage) {
      if (queryLanguage !== input.resourceLanguage) fail(`${gapId} 的 queryLanguage 与 resourceLanguage 不一致`);
      if (isQueryLanguageMismatch(query, input.resourceLanguage)) fail(`${gapId} 的 query 文本语言不符`);
    }
    return { gapId, query, queryLanguage, rationale };
  });
  return { nextQueries, trimmedNextQueries: 0 };
}

export function parseSufficiencyGateResult(
  value: unknown,
  input: SufficiencyGateInput,
  currentQueriesByGap: Record<string, string> = {},
): SufficiencyGateResult {
  assertSufficiencyGateResultShape(value);
  const root = value as unknown as Record<string, unknown>;
  // 语义层错误（verdict/dimensions 自身不自洽）没有可保留的结论，原样抛出普通协议错误。
  const semantic = parseSemanticLayer(root, input);
  let routing: { nextQueries: SufficiencyGateNextQuery[]; trimmedNextQueries: number };
  try {
    routing = parseRoutingLayer(root, input, semantic, currentQueriesByGap);
  } catch (error) {
    // 路由层错误不能抹除已经合法的语义判断：包装成携带 `.semantic` 的专用错误，
    // judge() 的原地修正据此只要求模型重写 nextQueries。
    if (error instanceof ProtocolValidationError) {
      throw new SufficiencyGateRoutingError(semantic.semantic, error.detail);
    }
    throw error;
  }
  if (routing.trimmedNextQueries > 0) {
    console.warn(
      `[agentV2] Evidence Sufficiency Gate: sufficient 判定携带 ${routing.trimmedNextQueries} 条杂质 `
      + 'nextQueries，已裁剪（不视为协议错误）。',
    );
  }
  return { ...semantic.semantic, nextQueries: routing.nextQueries };
}

/**
 * P2-5：Gate 承担多摘录综合、合理推断、checklist 对齐、缺口识别与下一条 query 改写，是
 * Agent V2 语义密度最高的判断环节，开 thinking 有利于稳定遵守 query 约束（方案见
 * docs/agent-v2-十题验收回答校验失败分析-20260810.md §P2-5）。DeepSeek 适配器把 thinking
 * 的推理内容放在响应的独立字段 `message.reasoning_content`（providers/deepseek.ts
 * parseResponse），业务只读 `message.content`——正文与思考文本走不同通道，不会混进
 * 交给 parseJsonLoose 的 JSON 正文，也不会污染 decisionReason/analysis/transcript/最终答案。
 *
 * maxTokens 从 2000 提到 4000：deepseek-v4-flash 这里的 `thinking:{type:'enabled'}` 是统一
 * 模型的思考开关（非独立的 deepseek-reasoner 模型），本仓库拿不到该档位「推理 token 是否单独
 * 计费、是否计入 max_tokens」的服务商文档确认；`ChatOptions.maxTokens` 只有一个旋钮，没有
 * 区分「推理预算」与「正文预算」的参数。按最坏假设——推理 token 计入同一个 max_tokens 预算，
 * 2000 tokens 在思考文本较长时会把 JSON 正文挤到被截断（finishReason='length'）——保守上调
 * 到 4000，宁可多留余量也不放宽 JSON 校验或关闭 thinking。
 */
function defaultCompletion(messages: LlmMessage[], signal: AbortSignal): Promise<ChatResult> {
  return withLlmTrace('证据充分性判定', messages, () => chatComplete('evidenceSufficiencyJudge', messages, {
    thinking: true,
    responseFormat: 'json',
    temperature: 0,
    maxTokens: 4000,
    signal,
  }));
}

/**
 * P2-3/P2-4：原地修正的重试提示。分两种：
 * - 路由层错误（SufficiencyGateRoutingError）：语义层本身合法，把 verdict/decisionReason/
 *   dimensions 逐字回灌给模型（不是空口让它「保留不变」——上一次输出不会自动出现在下一轮上下文
 *   里，见 judge() 头注释同款重试模式），只要求重写 nextQueries；
 * - 其余（语义层本身不合法，或 JSON 解析失败）：语义层没有可保留的结论，要求整份重新输出。
 */
function gateRetryMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  if (error instanceof SufficiencyGateRoutingError) {
    return {
      role: 'user',
      content: [
        `上一次输出的 nextQueries 不符合约定：${detail}`,
        '你上一次的语义判断本身是合法的，请原样保留（逐字复制）下面这部分 verdict、decisionReason、dimensions：',
        JSON.stringify(error.semantic, null, 2),
        '只重新生成 nextQueries——每条新 query 必须与 currentQuery 及此前用过的 query 都实质不同。',
        '输出仍是一个完整、合法的 JSON 对象（含 verdict/decisionReason/dimensions/nextQueries），',
        '不要输出 Markdown 代码块，不要解释。',
      ].join('\n'),
    };
  }
  return {
    role: 'user',
    content: [
      `上一次输出不符合约定：${detail}`,
      '请重新输出一个完整、合法的 JSON 对象。',
      '不要输出 Markdown 代码块，不要解释。',
    ].join('\n'),
  };
}

export function createSufficiencyGateService(
  complete: SufficiencyGateCompletion = defaultCompletion,
): SufficiencyGateService {
  return {
    async judge(input, signal) {
      // 候选在这里、也只在这里被渲染成文本：模型看到的仍是阶段 1 的候选行，判定协议不变；
      // 幂等键（evidenceRevisionId/taskContractHash）不进 prompt——那是 Runtime 的记账，
      // 喂给判官只会稀释上下文。
      // currentDate 与 Probe 侧同源（probe/payload.ts taskBlock）：判官没有日期锚就只能拿
      // 训练知识猜"最新"是哪一天，于是把三个月前的收盘价当当天数据放过（方案 3 的 trace 实证）。
      const { evidenceRevisionId: _revision, taskContractHash: _contract, ...judged } = input;
      const payload = {
        ...judged,
        currentDate: formatCurrentDateLine(),
        candidates: renderCandidates(input.candidates),
      };
      const messages: LlmMessage[] = [
        { role: 'system', content: EVIDENCE_SUFFICIENCY_GATE_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload, null, 2) },
      ];

      const attempt = async () => {
        const result = await complete(messages, signal);
        return parseSufficiencyGateResult(parseJsonLoose<unknown>(result.content), input);
      };

      try {
        return await attempt();
      } catch (error) {
        rethrowIfAborted(error, signal);
        console.warn('[agentV2] Evidence Sufficiency Gate 输出非法，触发一次原地修正：', error);
        messages.push(gateRetryMessage(error));
        try {
          return await attempt();
        } catch (retryError) {
          rethrowIfAborted(retryError, signal);
          if (retryError instanceof ProtocolValidationError) throw retryError;
          throw new ProtocolValidationError(
            'SufficiencyGateResult',
            retryError instanceof Error ? retryError.message : String(retryError),
          );
        }
      }
    },
  };
}
