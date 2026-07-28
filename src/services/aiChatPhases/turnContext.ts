/**
 * turnContext.ts — BEV-320 拆分：轮次上下文容器
 *
 * 定义 SendTurnContext（可变字段容器），吸收阶段①②：
 * - 历史原样携带（BEV-324 S6-②：历史清洗已退役，指代消解需要完整旧回复）
 * - messages 构建
 * - 工具状态初始化（newToolRunState）
 * - multiBook 判定
 * - API Key 获取
 */

import type { ChatResult, LlmMessage } from '../llm/types';
import type { ToolRunState } from '../aiChatTools';
import type { AIChatMessage, BookContext, SendMessageCallbacks } from '../aiChatService';
import type { LedgerState, Sufficiency } from '../aiChatLedger';
import { newToolRunState } from '../aiChatTools';
import { newLedger } from '../aiChatLedger';
import { loadPersistedLedger } from '../aiChatLedgerStore';
import { getApiKey } from '../translationService';
import { HISTORY_ROUNDS } from '../aiChatStore';
import { conversationKeyFor } from '../conversationKey';

type PersistedLedger = Awaited<ReturnType<typeof loadPersistedLedger>>;

export async function loadTurnLedger(
  conversationKey: string,
  persistLedger: boolean,
  load: (id: string) => Promise<PersistedLedger> = loadPersistedLedger,
): Promise<PersistedLedger> {
  return persistLedger
    ? load(conversationKey)
    : { evidence: [], conflicts: [], nextEvidenceId: 1 };
}

/**
 * 单轮对话的可变上下文容器。各阶段通过读写此对象交接状态。
 */
export interface SendTurnContext {
  // 输入（不变）
  ctx: BookContext;
  userMsg: string;
  cb: SendMessageCallbacks;
  apiKey: string;
  turnType: 'first' | 'followup';  // BEV-326 S8：首轮 vs 追问分类
  signal: AbortSignal;          // BEV-343：中止信号（顶层创建，各相位透传）
  persistLedger: boolean;       // eval 可关闭，避免污染用户真实会话账本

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
 * BEV-324 S6-②：历史原样保留（指代消解需要完整历史与 E 标记）；复用纪律由 prompt 层接管。
 * BEV-343：signal 从上游 sendMessage 传入，各阶段透传。
 */
export async function buildTurnContext(
  ctx: BookContext,
  history: AIChatMessage[],
  userMsg: string,
  cb: SendMessageCallbacks,
  signal: AbortSignal,
  persistLedger = true,
): Promise<{ context: SendTurnContext }> {
  const apiKey = await getApiKey();
  if (!apiKey) {
    cb.onError(new Error('未配置 DeepSeek API Key，请在设置中填写。'));
    throw new Error('API Key not configured');
  }

  // 最近 HISTORY_ROUNDS*2 条历史原样进 messages（assistant 旧回复保留全文与 [E n]/[段落 N] 标记——指代消解的锚点）
  const recentHistory = history.slice(-(HISTORY_ROUNDS * 2));
  const messages: LlmMessage[] = [
    ...recentHistory.map(m => ({ role: m.role, content: m.content } as const)),
    { role: 'user', content: userMsg } as const,
  ];

  // 工具状态初始化（段落全局编号、chunk 去重、summarize 只执行一次）
  const toolState = newToolRunState();

  // 二期：多书主题判定
  const multiBook = !!ctx.scope && ctx.scope.books.length > 1;

  // BEV-324 S6-①：加载 session 级持久账本（evidence/conflicts/nextEvidenceId 跨提问累积）
  // BEV-368：账本 session 边界随会话键统一（book: 单书 / project: 项目研究会话）
  const persistedLedger = await loadTurnLedger(conversationKeyFor(ctx), persistLedger);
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
    signal,                   // BEV-343：中止信号
    persistLedger,
    turnType: history.length === 0 ? 'first' : 'followup',  // BEV-326 S8：首轮判定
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

  return { context };
}
