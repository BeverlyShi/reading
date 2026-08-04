/**
 * persistence/summaryStore.ts — 滚动摘要持久化（BEV-362）
 *
 * 一会话一行，state（含 referents 指代索引）整体 JSON 原子写。摘要是模型派生数据，
 * 非权威事实；版本/引用校验/覆盖关系由 summary/ 生成器负责，本 store 只做纯 IO。
 */

import {
  SUMMARY_SCHEMA_VERSION,
  type RollingSummary,
  type RollingSummaryState,
  type RollingSummaryStatus,
} from '../protocol';
import { agentDb, requireAgentDb } from './agentDb';
// 空 state 的唯一定义在 summary/patch（纯逻辑层），此处复用，避免两份字面量各自演进
import { emptyState } from '../summary/patch';

interface SummaryRow {
  conversation_id: string;
  version: number;
  summary_schema_version: number;
  summarizer_version: string;
  status: RollingSummaryStatus;
  covered_through_message_id: string;
  source_hash: string;
  state: string;
}

/**
 * 解析并**规范化** state：只挡 JSON 语法错误是不够的——列默认值 '{}' 能解析成功，
 * 却让各数组为 undefined，注入后会在 applySummaryPatch 处炸成 "not iterable"。
 * 这里逐字段回填，保证返回的 state 结构永远完整。
 */
function parseState(raw: string): RollingSummaryState {
  let parsed: Partial<RollingSummaryState>;
  try {
    parsed = JSON.parse(raw) as Partial<RollingSummaryState>;
  } catch {
    return emptyState();
  }
  if (!parsed || typeof parsed !== 'object') return emptyState();
  const base = emptyState();
  const arr = <K extends keyof RollingSummaryState>(k: K): RollingSummaryState[K] =>
    (Array.isArray(parsed[k]) ? parsed[k] : base[k]) as RollingSummaryState[K];
  return {
    activeGoal: parsed.activeGoal,
    pendingDecisionRef: parsed.pendingDecisionRef,
    userProvidedContext: arr('userProvidedContext'),
    constraints: arr('constraints'),
    decisions: arr('decisions'),
    referents: arr('referents'),
    priorAnswers: arr('priorAnswers'),
    openThreads: arr('openThreads'),
    corrections: arr('corrections'),
  };
}

export async function loadRollingSummary(
  conversationId: string,
): Promise<RollingSummary | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<SummaryRow[]>(
      `SELECT conversation_id, version, summary_schema_version, summarizer_version,
              status, covered_through_message_id, source_hash, state
         FROM agent_rolling_summaries WHERE conversation_id = ?`,
      [conversationId],
    );
    const r = rows[0];
    if (!r) return null;
    // 旧 schema 的行一律降级为 stale：结构语义可能已变，直接注入等于把过时状态当权威。
    const status: RollingSummaryStatus =
      r.summary_schema_version === SUMMARY_SCHEMA_VERSION ? r.status : 'stale';
    return {
      conversationId: r.conversation_id,
      version: r.version,
      schemaVersion: r.summary_schema_version,
      summarizerVersion: r.summarizer_version,
      status,
      coveredThroughMessageId: r.covered_through_message_id,
      sourceHash: r.source_hash,
      state: parseState(r.state),
    };
  } catch (e) {
    console.warn('[agentV2] loadRollingSummary 失败:', e);
    return null;
  }
}

/** 原子写入/覆盖整份摘要（一会话一行 upsert）。失败抛错，不静默丢弃。 */
export async function saveRollingSummary(summary: RollingSummary): Promise<void> {
  const db = await requireAgentDb('saveRollingSummary');
  await db.execute(
  `INSERT INTO agent_rolling_summaries
     (conversation_id, version, summary_schema_version, summarizer_version,
      status, covered_through_message_id, source_hash, state, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(conversation_id) DO UPDATE SET
     version = excluded.version,
     summary_schema_version = excluded.summary_schema_version,
     summarizer_version = excluded.summarizer_version,
     status = excluded.status,
     covered_through_message_id = excluded.covered_through_message_id,
     source_hash = excluded.source_hash,
     state = excluded.state,
     updated_at = excluded.updated_at`,
  [
    summary.conversationId,
    summary.version,
    summary.schemaVersion,
    summary.summarizerVersion,
    summary.status,
    summary.coveredThroughMessageId,
    summary.sourceHash,
    JSON.stringify(summary.state),
    Date.now(),
  ],
  );
}

/**
 * 摘要维护失败时置 failed（A3-c）：**UPSERT**，无行则建一行 version=0 / 空 state 的
 * failed 行。
 *
 * 为什么不能沿用 markRollingSummaryStatus：那是一条 UPDATE，新会话第一次维护就失败时
 * （压根还没有摘要行）是彻底的空操作——失败信号丢失，UI 的降级提示（useSummaryHealth）
 * 永远看不到 failed，最需要它的场景恰恰是这个。
 *
 * version=0 + 空 state 的 failed 行不会污染后续维护：loadRollingSummary 读到它时
 * status='failed' ≠ 'stale'，走增量路径，prev.version=0 → 新版本为 1，与「从未有过
 * 摘要」的结果一致。
 */
export async function markSummaryFailed(conversationId: string): Promise<void> {
  const db = await requireAgentDb('markSummaryFailed');
  await db.execute(
    `INSERT INTO agent_rolling_summaries
       (conversation_id, version, summary_schema_version, summarizer_version,
        status, covered_through_message_id, source_hash, state, updated_at)
     VALUES (?, 0, ?, '', 'failed', '', '', ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       status = 'failed',
       updated_at = excluded.updated_at`,
    [conversationId, SUMMARY_SCHEMA_VERSION, JSON.stringify(emptyState()), Date.now()],
  );
}

/** 只更新状态（如标 stale），不重写 state */
export async function markRollingSummaryStatus(
  conversationId: string,
  status: RollingSummaryStatus,
): Promise<void> {
  const db = await requireAgentDb('markRollingSummaryStatus');
  await db.execute(
    'UPDATE agent_rolling_summaries SET status = ?, updated_at = ? WHERE conversation_id = ?',
    [status, Date.now(), conversationId],
  );
}
