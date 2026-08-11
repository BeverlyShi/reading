/**
 * persistence/conversationStore.ts — 会话与原始消息（BEV-362）
 *
 * 键 conversationId（非 bookId）。原始会话是权威事实来源之一。
 * V1（ai_conversations，bookId 界）与本表完全隔离，互不读写。
 *
 * 纪律（评审修正）：
 *  - 写路径失败必须抛错，不得吞掉后照常返回 id —— 否则消息丢失却被当成已落库，
 *    其 id 会被写进摘要 referents，造成永久且无声的记忆损坏。
 *  - 删除显式按「子 → 父」顺序执行，不依赖 FK 级联（tauri-plugin-sql 的池化连接
 *    未必开启 PRAGMA foreign_keys，见 canvasService 同款纪律）。
 *  - 覆盖已有消息（编辑）即让该会话摘要失效：摘要的 sourceHash 由此不再匹配。
 */

import type { ConversationTurn } from '../protocol';
import { agentDb, requireAgentDb, isoToMs, msToIso } from './agentDb';

export interface AgentConversationRow {
  id: string;
  scopeKind?: 'book' | 'topic' | 'project';
  scopeId?: string;
}

/** 建会话（幂等：撞 id 只更新 updated_at，不覆盖 scope/created_at） */
export async function createConversation(conv: AgentConversationRow): Promise<void> {
  const db = await requireAgentDb('createConversation');
  const now = Date.now();
  await db.execute(
    `INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
    [conv.id, conv.scopeKind ?? null, conv.scopeId ?? null, now, now],
  );
}

/**
 * 落库一条原始消息（按 id upsert：撞 id 覆盖内容）。失败抛错，调用方须处理。
 * 覆盖既有消息且内容确实变化时同步把该会话摘要标为 stale —— 编辑已被摘要覆盖的消息是
 * 设计内路径，若不失效，后续探测会一直注入描述已被推翻内容的摘要（发现7修正判据：
 * 只按「id 撞库」判定过宽——「重新回答」等路径会用同一 id 幂等重写完全相同的内容，
 * 这本质是空操作，不该连带触发全会话摘要失效）。
 */
export async function saveMessage(
  conversationId: string,
  role: 'user' | 'assistant',
  content: string,
  id: string = crypto.randomUUID(),
  createdAt: string = new Date().toISOString(),
  env?: string,
): Promise<string> {
  const db = await requireAgentDb('saveMessage');
  const existing = await db.select<Array<{ id: string; content: string }>>(
    'SELECT id, content FROM agent_messages WHERE id = ?',
    [id],
  );
  // env 撞 id 时用 COALESCE 保底：「重新回答」等幂等重写不带 env，直接覆盖会把已有留痕抹掉
  await db.execute(
    `INSERT INTO agent_messages (id, conversation_id, role, content, created_at, env)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET content = excluded.content,
                                   env = COALESCE(excluded.env, agent_messages.env)`,
    [id, conversationId, role, content, isoToMs(createdAt), env ?? null],
  );
  const contentChanged = existing.length > 0 && existing[0].content !== content;
  if (contentChanged) {
    await db.execute(
      `UPDATE agent_rolling_summaries SET status = 'stale', updated_at = ?
        WHERE conversation_id = ?`,
      [Date.now(), conversationId],
    );
  }
  return id;
}

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: number;
  env: string | null;
}

function toTurn(r: MessageRow): ConversationTurn {
  return {
    messageId: r.id,
    role: r.role,
    content: r.content,
    createdAt: msToIso(r.created_at),
    ...(r.env ? { env: r.env } : {}),
  };
}

/**
 * 取最近 N 条原始消息（升序返回，供逐字回灌）。limit 为条数，非 token。
 * 排序带 rowid 兜底：同毫秒写入的多条消息若只按 created_at 排，SQLite 顺序未定义，
 * 会出现「助手回答排在用户提问之前」，也会在 LIMIT 边界丢错消息。
 */
export async function loadRecentTurns(
  conversationId: string,
  limit = 20,
): Promise<ConversationTurn[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<MessageRow[]>(
      `SELECT id, role, content, created_at, env FROM agent_messages
        WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      [conversationId, limit],
    );
    return rows.reverse().map(toTurn);
  } catch (e) {
    console.warn('[agentV2] loadRecentTurns 失败:', e);
    return [];
  }
}

/** 按 message id 取原始片段（远距离指代召回用），保持传入顺序 */
export async function loadTurnsByIds(ids: string[]): Promise<ConversationTurn[]> {
  const db = await agentDb();
  if (!db || ids.length === 0) return [];
  try {
    const placeholders = ids.map(() => '?').join(',');
    const rows = await db.select<MessageRow[]>(
      `SELECT id, role, content, created_at, env FROM agent_messages WHERE id IN (${placeholders})`,
      ids,
    );
    const byId = new Map(rows.map(r => [r.id, toTurn(r)]));
    return ids.map(id => byId.get(id)).filter((t): t is ConversationTurn => t !== undefined);
  } catch (e) {
    console.warn('[agentV2] loadTurnsByIds 失败:', e);
    return [];
  }
}

/** 按 conversation + message id 双重约束读取，供可信 prior answer 验证落地同源链。 */
export async function loadTurnsByIdsForConversation(
  conversationId: string,
  ids: string[],
): Promise<ConversationTurn[]> {
  const db = await agentDb();
  if (!db || ids.length === 0) return [];
  try {
    const placeholders = ids.map(() => '?').join(',');
    const rows = await db.select<MessageRow[]>(
      `SELECT id, role, content, created_at, env FROM agent_messages
        WHERE conversation_id = ? AND id IN (${placeholders})`,
      [conversationId, ...ids],
    );
    const byId = new Map(rows.map(row => [row.id, toTurn(row)]));
    return ids.map(id => byId.get(id)).filter((turn): turn is ConversationTurn => turn !== undefined);
  } catch (e) {
    console.warn('[agentV2] loadTurnsByIdsForConversation 失败:', e);
    return [];
  }
}

/**
 * 取单条消息的环境留痕（迁移 v69 的 env 列）。用于判断滚动摘要是在哪个环境下生成的
 * （摘要只带 coveredThroughMessageId，环境挂在消息上）。旧数据 / 读不到一律 undefined，
 * 调用方按「不知道」保守处理。
 */
export async function loadMessageEnv(
  conversationId: string,
  messageId: string,
): Promise<string | undefined> {
  const db = await agentDb();
  if (!db || !messageId) return undefined;
  try {
    const rows = await db.select<Array<{ env: string | null }>>(
      'SELECT env FROM agent_messages WHERE conversation_id = ? AND id = ?',
      [conversationId, messageId],
    );
    return rows[0]?.env ?? undefined;
  } catch (e) {
    console.warn('[agentV2] loadMessageEnv 失败:', e);
    return undefined;
  }
}

/**
 * 删会话及其全部派生数据。显式按「子 → 父」删除，不依赖 FK 级联。
 * 含 task 侧数据（operations / pending_decisions / terminal_states 只有 task_id，
 * 无 conversation 外键，靠子查询定位），否则删会话后它们会永久成为孤儿。
 * 已提炼到画布的产物（canvas_*）不在本表、天然保留，来源标记降级由画布层负责。
 */
export async function deleteConversation(conversationId: string): Promise<void> {
  const db = await requireAgentDb('deleteConversation');
  const taskFilter = '(SELECT task_id FROM agent_tasks WHERE conversation_id = ?)';
  const byTask = [
    `DELETE FROM agent_terminal_states   WHERE task_id IN ${taskFilter}`,
    `DELETE FROM agent_pending_decisions WHERE task_id IN ${taskFilter}`,
    `DELETE FROM agent_operations        WHERE task_id IN ${taskFilter}`,
  ];
  for (const sql of byTask) await db.execute(sql, [conversationId]);

  const sessionFilter =
    '(SELECT research_session_id FROM agent_research_sessions WHERE conversation_id = ?)';
  await db.execute(
    `DELETE FROM agent_research_state WHERE research_session_id IN ${sessionFilter}`,
    [conversationId],
  );

  const byConversation = [
    'DELETE FROM agent_evidence            WHERE conversation_id = ?',
    'DELETE FROM agent_research_sessions   WHERE conversation_id = ?',
    'DELETE FROM agent_rolling_summaries   WHERE conversation_id = ?',
    'DELETE FROM agent_messages            WHERE conversation_id = ?',
    'DELETE FROM agent_tasks               WHERE conversation_id = ?',
    'DELETE FROM agent_conversations       WHERE id = ?',
  ];
  for (const sql of byConversation) await db.execute(sql, [conversationId]);
}
