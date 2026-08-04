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
import { parseRef, type ConversationTurn, type RollingSummary, type SummaryPatch } from '../protocol';
import { estimateConversationTokens, TOKEN_BUDGET } from '../tokens';
import { applySummaryPatch, assertSummaryPatch, type ApplyPatchResult } from './patch';

export const SUMMARIZER_VERSION = 'agentv2-summarizer-1';

/** 近期逐字上下文是否超过触发阈值 */
export function shouldTriggerSummary(recentTurns: ConversationTurn[]): boolean {
  return estimateConversationTokens(recentTurns) > TOKEN_BUDGET.summaryTrigger;
}

/** 确定性 sourceHash（FNV-1a over `id:content`），用于失效检测 */
export function computeSourceHash(coveredTurns: ConversationTurn[]): string {
  let h = 0x811c9dc5;
  for (const t of coveredTurns) {
    const s = `${t.messageId}:${t.content}\n`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16);
}

/** 已覆盖消息是否变化（编辑/删除）→ 摘要 stale */
export function isSummaryStale(summary: RollingSummary, coveredTurns: ConversationTurn[]): boolean {
  return summary.sourceHash !== computeSourceHash(coveredTurns);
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

/** 注入式模型调用：给定提示，返回解析后的 SummaryPatch 候选（未校验外形） */
export type SummaryPatchGenerator = (input: {
  prev: RollingSummary | null;
  evictedTurns: ConversationTurn[];
}) => Promise<unknown>;

function buildPrompt(prev: RollingSummary | null, evictedTurns: ConversationTurn[]): string {
  const prevJson = prev ? JSON.stringify(prev.state) : '{}';
  const msgs = evictedTurns
    .map(t => `[${t.messageId}] ${t.role}: ${t.content}`)
    .join('\n');
  return [
    '你是对话状态摘要器。基于「旧摘要状态」与「移出的已完成对话轮」，输出严格 JSON 的 SummaryPatch。',
    '只记录：当前目标、用户约束/确认决定/纠正、长距离指代、未完成问题、旧回答摘要及其 E/W ID。',
    '不要输出证据原文、工具结果、思考过程。所有 ref 必须来自给定消息的真实 messageId，禁止编造 ID；',
    '直接写消息 id 本身即可（如 upsertReferents[].targetRef 填给定消息前 [] 里的那串 id）。',
    `summarizerVersion 固定为 "${SUMMARIZER_VERSION}"，coveredThroughMessageId 取移出消息中最后一条的 id。`,
    '',
    `旧摘要状态：${prevJson}`,
    '移出的对话轮：',
    msgs,
  ].join('\n');
}

/** 默认生成器：走 flash（thinking=false, json）。apiKey 由调用方经 opts 传入或 keychain 解析 */
export function createDefaultGenerator(apiKey?: string): SummaryPatchGenerator {
  return async ({ prev, evictedTurns }) => {
    const messages: LlmMessage[] = [{ role: 'user', content: buildPrompt(prev, evictedTurns) }];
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

/**
 * 用移出的对话轮生成/更新摘要（不落库；持久化由调用方决定）。
 * coveredTurns = 本次摘要覆盖到的全部历史（用于 sourceHash 与 ref 校验）。
 * 失败（模型/解析/校验）时抛错，由调用方降级——绝不静默产出坏摘要。
 *
 * 覆盖游标以「本次挤出段末条」为权威值：这是代码能确定性推导的事实，模型输出只做打点。
 */
export async function updateRollingSummary(params: {
  conversationId: string;
  prev: RollingSummary | null;
  evictedTurns: ConversationTurn[];
  coveredTurns: ConversationTurn[];
  generate: SummaryPatchGenerator;
}): Promise<ApplyPatchResult> {
  // 空挤出段没有任何可派生的覆盖游标——调用方应在此之前就跳过，走到这里说明接线出错。
  // 用下标而非 Array.prototype.at：tsconfig 的 lib 目标尚未到 ES2022
  const last: ConversationTurn | undefined = params.evictedTurns[params.evictedTurns.length - 1];
  if (!last) {
    throw new Error('updateRollingSummary: evictedTurns 为空，无法派生 coveredThroughMessageId');
  }
  const raw = await params.generate({ prev: params.prev, evictedTurns: params.evictedTurns });
  assertSummaryPatch(raw);
  const patch: SummaryPatch = raw;
  const sourceHash = computeSourceHash(params.coveredTurns);
  return applySummaryPatch({
    prev: params.prev,
    patch,
    conversationId: params.conversationId,
    sourceHash,
    coveredThroughMessageId: last.messageId,
    summarizerVersion: SUMMARIZER_VERSION,
    refValidator: refValidatorFromTurns(params.coveredTurns),
  });
}

/** 从原始消息整体重建（prev=null）；用于 stale 后重建 */
export function rebuildRollingSummary(params: {
  conversationId: string;
  coveredTurns: ConversationTurn[];
  generate: SummaryPatchGenerator;
}): Promise<ApplyPatchResult> {
  return updateRollingSummary({
    conversationId: params.conversationId,
    prev: null,
    evictedTurns: params.coveredTurns,
    coveredTurns: params.coveredTurns,
    generate: params.generate,
  });
}
