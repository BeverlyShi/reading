/**
 * turnContext.ts — BEV-320 拆分：轮次上下文容器
 *
 * 定义 SendTurnContext（可变字段容器），吸收阶段①②：
 * - 历史清洗（sanitizeHistoryForLlm）
 * - messages 构建
 * - 工具状态初始化（newToolRunState）
 * - multiBook 判定
 * - API Key 获取
 */

import type { ChatResult, LlmMessage } from '../llm/types';
import type { ToolRunState } from '../aiChatTools';
import type { AIChatMessage, BookContext, SendMessageCallbacks } from '../aiChatService';
import type { LedgerState, Sufficiency } from '../aiChatLedger';
import { sanitizeHistoryForLlm } from '../aiChatHistory';
import { newToolRunState } from '../aiChatTools';
import { newLedger } from '../aiChatLedger';
import { loadPersistedLedger } from '../aiChatLedgerStore';
import { getApiKey } from '../translationService';
import { HISTORY_ROUNDS } from '../aiChatStore';

/**
 * 单轮对话的可变上下文容器。各阶段通过读写此对象交接状态。
 */
export interface SendTurnContext {
  // 输入（不变）
  ctx: BookContext;
  userMsg: string;
  cb: SendMessageCallbacks;
  apiKey: string;

  // 消息队列
  messages: LlmMessage[];       // 历史消息 + 当前用户消息（工作副本，不改）
  convo: LlmMessage[];          // 工作用 convo（会被追加 assistant / tool 消息）

  // 工具与决策状态
  toolState: ToolRunState;
  multiBook: boolean;

  // 计时与流程状态
  t0: number;                   // trace 计时基准
  round: ChatResult;            // 当前轮次结果（探测轮、打回轮、研究轮）

  // 研究环状态
  researchRounds: number;
  weakExit: boolean;            // BEV-313 D2：连续弱命中认怂出口标志

  // 账本与充分性（BEV-322 S5-④ 双调用节奏）
  ledger: LedgerState;          // 研究环维护的证据账本（per-query，S6 才升 session 级）
  sufficiency: Sufficiency | null; // 研究环出口写入；探测直答路径保持 null

  // token 用量累计（BEV-322 S5 研究环硬终止的判据）
  usedTokens: number;           // 跨相位累计 LLM 消耗，单位 tokens，初始 0
}

/**
 * 根据输入构建 SendTurnContext，吸收阶段①②的初始化逻辑。
 * 返回 context 及历史清洗统计（供 trace）。
 */
export async function buildTurnContext(
  ctx: BookContext,
  history: AIChatMessage[],
  userMsg: string,
  cb: SendMessageCallbacks,
): Promise<{ context: SendTurnContext; sanitizeStats: { strippedMarkers: number; truncatedMessages: number } }> {
  const apiKey = await getApiKey();
  if (!apiKey) {
    cb.onError(new Error('未配置 DeepSeek API Key，请在设置中填写。'));
    throw new Error('API Key not configured');
  }

  // 历史清洗：剥离引用标记、截长
  const recentHistory = history.slice(-(HISTORY_ROUNDS * 2));
  const { messages: historyMessages, stats: sanitizeStats } = sanitizeHistoryForLlm(recentHistory);
  const messages: LlmMessage[] = [
    ...historyMessages,
    { role: 'user' as const, content: userMsg },
  ];

  // 工具状态初始化（段落全局编号、chunk 去重、summarize 只执行一次）
  const toolState = newToolRunState();

  // 二期：多书主题判定
  const multiBook = !!ctx.scope && ctx.scope.books.length > 1;

  // BEV-324 S6-①：加载 session 级持久账本（evidence/conflicts/nextEvidenceId 跨提问累积）
  const persistedLedger = await loadPersistedLedger(ctx.bookId);
  const ledger = {
    ...newLedger(),
    evidence: persistedLedger.evidence,
    conflicts: persistedLedger.conflicts,
    nextEvidenceId: persistedLedger.nextEvidenceId,
    // questions per-query 重建，不从持久层恢复
  };

  const context: SendTurnContext = {
    ctx,
    userMsg,
    cb,
    apiKey,
    messages,
    convo: [...messages],
    toolState,
    multiBook,
    t0: performance.now(),
    round: {} as ChatResult,  // 探测轮会填入
    researchRounds: 0,
    weakExit: false,
    ledger,                   // BEV-324 S6-①：session 级持久账本
    sufficiency: null,        // 研究环出口写入
    usedTokens: 0,            // BEV-322：跨相位累计 token 消耗
  };

  return { context, sanitizeStats };
}
