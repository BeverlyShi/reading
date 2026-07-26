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
import type { ConversationTurn, RollingSummary, SummaryPatch } from '../protocol';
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

/** ref 真值校验器：ref 必须是本会话已知消息 id */
export function refValidatorFromTurns(turns: ConversationTurn[]): (ref: string) => boolean {
  const ids = new Set(turns.map(t => t.messageId));
  return ref => ids.has(ref);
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
    '不要输出证据原文、工具结果、思考过程。所有 ref 必须来自给定消息的真实 messageId，禁止编造 ID。',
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
 */
export async function updateRollingSummary(params: {
  conversationId: string;
  prev: RollingSummary | null;
  evictedTurns: ConversationTurn[];
  coveredTurns: ConversationTurn[];
  generate: SummaryPatchGenerator;
}): Promise<ApplyPatchResult> {
  const raw = await params.generate({ prev: params.prev, evictedTurns: params.evictedTurns });
  assertSummaryPatch(raw);
  const patch: SummaryPatch = raw;
  const sourceHash = computeSourceHash(params.coveredTurns);
  return applySummaryPatch(
    params.prev,
    patch,
    params.conversationId,
    sourceHash,
    refValidatorFromTurns(params.coveredTurns),
  );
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
