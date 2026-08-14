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
import type { SummarySaveOutcome, SummaryVersionExpectation } from '../summary/casSave';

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
  // 分桶（§4.2）：整段原样带回，没有这一位的旧行照旧只有全局桶。桶里的数组同样要挡住
  // 「字段丢了」的行——桶结构残缺会在写入侧炸成 "not iterable"，与上面各数组同一个理由。
  const buckets = Array.isArray(parsed.scopedMemories)
    ? parsed.scopedMemories.filter(b => b && typeof b === 'object' && typeof b.scope === 'object').map(b => ({
      ...b,
      userProvidedContext: Array.isArray(b.userProvidedContext) ? b.userProvidedContext : [],
      decisions: Array.isArray(b.decisions) ? b.decisions : [],
      referents: Array.isArray(b.referents) ? b.referents : [],
      priorAnswers: Array.isArray(b.priorAnswers) ? b.priorAnswers : [],
      openThreads: Array.isArray(b.openThreads) ? b.openThreads : [],
    }))
    : [];
  return {
    activeGoal: parsed.activeGoal,
    userProvidedContext: arr('userProvidedContext'),
    constraints: arr('constraints'),
    decisions: arr('decisions'),
    referents: arr('referents'),
    priorAnswers: arr('priorAnswers'),
    openThreads: arr('openThreads'),
    corrections: arr('corrections'),
    ...(buckets.length > 0 ? { scopedMemories: buckets } : {}),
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

/**
 * 原子写入整份摘要（一会话一行），CAS 语义：`expected` 给出的版本/状态必须仍是库中现状
 * 才写，否则一行不动并返回 'conflict'。`expected = null` 表示「写入方读到的是没有这一行」，
 * 撞上并发首写同样算冲突。
 *
 * 为什么不再无条件 upsert：并发写入方有三类（摘要维护、trusted prior answer、状态标记），
 * 交错时后写者会拿旧快照把前写者整行冲掉——刚落库的可信答案被摘要维护抹掉、编辑产生的
 * stale 被覆盖回 current，都是静默的数据损坏。
 *
 * 冲突用返回值表达而不是抛错：DB 不可用 / SQL 失败仍旧抛错，那是基础设施失败，与「有人
 * 先写了一版」不是一回事，调用方的处置也不同（重载重放 vs 降级）。
 *
 * status 的比对口径与 loadRollingSummary 一致（旧 schema 的行读出即为 stale），否则
 * 旧 schema 行永远 CAS 不中，再也重建不了。
 */
export async function saveRollingSummary(
  summary: RollingSummary,
  expected: SummaryVersionExpectation | null,
): Promise<SummarySaveOutcome> {
  const db = await requireAgentDb('saveRollingSummary');
  const state = JSON.stringify(summary.state);
  const now = Date.now();
  if (!expected) {
    const inserted = await db.execute(
      `INSERT INTO agent_rolling_summaries
         (conversation_id, version, summary_schema_version, summarizer_version,
          status, covered_through_message_id, source_hash, state, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO NOTHING`,
      [
        summary.conversationId,
        summary.version,
        summary.schemaVersion,
        summary.summarizerVersion,
        summary.status,
        summary.coveredThroughMessageId,
        summary.sourceHash,
        state,
        now,
      ],
    );
    return inserted.rowsAffected > 0 ? 'saved' : 'conflict';
  }
  const updated = await db.execute(
    `UPDATE agent_rolling_summaries
        SET version = ?,
            summary_schema_version = ?,
            summarizer_version = ?,
            status = ?,
            covered_through_message_id = ?,
            source_hash = ?,
            state = ?,
            updated_at = ?
      WHERE conversation_id = ?
        AND version = ?
        AND (CASE WHEN summary_schema_version = ? THEN status ELSE 'stale' END) = ?`,
    [
      summary.version,
      summary.schemaVersion,
      summary.summarizerVersion,
      summary.status,
      summary.coveredThroughMessageId,
      summary.sourceHash,
      state,
      now,
      summary.conversationId,
      expected.version,
      SUMMARY_SCHEMA_VERSION,
      expected.status,
    ],
  );
  return updated.rowsAffected > 0 ? 'saved' : 'conflict';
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
 *
 * 不做 version CAS，但**不覆盖 stale**：本函数只改 status、不动 version/state，拿旧
 * version 当条件只会让「维护期间别人写了一版」的失败标记丢失，而失败标记本身没有版本
 * 归属，无条件标记是对的。唯一不能覆盖的是 stale——那是更强的失效信号（已覆盖内容变了，
 * 必须走重建路径），而 failed 走增量路径：一旦把 stale 抹成 failed，重建入口就永远丢了。
 * 少标一次 failed 无损：UI 的降级提示走内存计数（summary/summaryHealth），不读这一列。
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
       updated_at = excluded.updated_at
     WHERE agent_rolling_summaries.status <> 'stale'`,
    [conversationId, SUMMARY_SCHEMA_VERSION, JSON.stringify(emptyState()), Date.now()],
  );
}

/**
 * 只更新状态（如标 stale），不重写 state。
 *
 * 无条件 UPDATE 是有意保留的：本函数的用途只有「降级」方向（stale/failed），不动
 * version/state，覆盖不了任何人的写入内容；而降级信号恰恰必须无视版本落地——编辑消息
 * 的那一刻摘要就失效了，不该因为同时有一次维护在推进版本而丢失。真正危险的方向是拿它
 * 把状态标回 current（那会抹掉别人刚标的 stale），现在没有这样的调用方，也不应该有。
 */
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
