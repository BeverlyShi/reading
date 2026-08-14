/**
 * persistence/sessionStore.ts — Session 元数据（上下文架构 阶段 3）
 *
 * Session 就是 conversation：sessionId 直接复用 agent_conversations.id，不引入第二个 id。
 * 因此本文件只管 Session 自己的元数据（标题、最近活跃），消息 / 摘要 / 任务照旧按
 * conversation_id 分表存放，天然按 Session 隔离，不需要额外的隔离逻辑。
 *
 * 纪律（沿用 conversationStore 口径）：
 *  - 写路径用 requireAgentDb，DB 不可用直接抛错；读路径用 agentDb，不可用降级为空。
 *  - 迁移 v70 的两列可空（存量行由 ensureDefaultSession 补齐），读取侧必须自带兜底：
 *    title 为 NULL → '未命名会话'（不返回空串，UI 会渲染出一条没有名字的会话）；
 *    last_active_at 为 NULL → 退回 updated_at（v70 之前唯一能代表「用过」的时间）。
 *  - 不在这里写删除：删 Session 等于删 conversation 及其全部派生数据，
 *    唯一实现在 conversationStore.deleteConversation，不要复制第二份。
 */

import { DEFAULT_SESSION_ID } from '../session/activeSession';
import { agentDb, requireAgentDb, isoToMs, msToIso } from './agentDb';

export interface AgentSessionMeta {
  id: string;
  title: string;
  /** ISO */
  createdAt: string;
  /** ISO */
  lastActiveAt: string;
}

/** 默认 Session（v68 收敛出来的那条全局会话）的标题 */
const DEFAULT_SESSION_TITLE = '默认会话';
/** 新建 Session 的标题：本期没有 UI 改名入口，先给一个可辨认的占位 */
const NEW_SESSION_TITLE = '新会话';
/** title 列为 NULL 时的读取兜底 */
const UNNAMED_SESSION_TITLE = '未命名会话';

interface SessionRow {
  id: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  last_active_at: number | null;
}

function toMeta(r: SessionRow): AgentSessionMeta {
  return {
    id: r.id,
    title: r.title || UNNAMED_SESSION_TITLE,
    createdAt: msToIso(r.created_at),
    lastActiveAt: msToIso(r.last_active_at ?? r.updated_at),
  };
}

const SELECT_COLUMNS = 'id, title, created_at, updated_at, last_active_at';

/**
 * 保证默认 Session 行存在且元数据齐备（幂等，可反复调）。
 * 两步走：建行用 DO NOTHING（撞 id 时绝不覆盖既有标题/时间），补齐用 COALESCE
 * （v70 之前就存在的行 title/last_active_at 是 NULL，只填空位，不动已有值）。
 */
export async function ensureDefaultSession(): Promise<void> {
  const db = await requireAgentDb('ensureDefaultSession');
  const now = Date.now();
  await db.execute(
    `INSERT INTO agent_conversations
       (id, scope_kind, scope_id, created_at, updated_at, title, last_active_at)
     VALUES (?, NULL, NULL, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [DEFAULT_SESSION_ID, now, now, DEFAULT_SESSION_TITLE, now],
  );
  await db.execute(
    `UPDATE agent_conversations
        SET title = COALESCE(title, ?),
            last_active_at = COALESCE(last_active_at, updated_at)
      WHERE id = ?`,
    [DEFAULT_SESSION_TITLE, DEFAULT_SESSION_ID],
  );
}

/** 全部 Session，按最近活跃倒序（最近聊过的排前面），供将来的会话列表直接渲染 */
export async function listSessions(): Promise<AgentSessionMeta[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<SessionRow[]>(
      `SELECT ${SELECT_COLUMNS} FROM agent_conversations
        ORDER BY COALESCE(last_active_at, updated_at) DESC, rowid DESC`,
    );
    return rows.map(toMeta);
  } catch (e) {
    console.warn('[agentV2] listSessions 失败:', e);
    return [];
  }
}

/** 生成 Session id：与默认 Session 的 'global:main' 区分开，一眼能看出是后来新建的 */
function newSessionId(): string {
  return `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 新建一个 Session，返回它的元数据。
 * 撞 id 时不覆盖既有行（DO NOTHING），返回值统一回读库里的真实行——调用方拿到的
 * 永远是「库里现在是什么样」，不是「我本来想写成什么样」。
 */
export async function createSession(
  input: { id?: string; title?: string } = {},
): Promise<AgentSessionMeta> {
  const db = await requireAgentDb('createSession');
  const id = input.id || newSessionId();
  const now = Date.now();
  await db.execute(
    `INSERT INTO agent_conversations
       (id, scope_kind, scope_id, created_at, updated_at, title, last_active_at)
     VALUES (?, NULL, NULL, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [id, now, now, input.title?.trim() || NEW_SESSION_TITLE, now],
  );
  const rows = await db.select<SessionRow[]>(
    `SELECT ${SELECT_COLUMNS} FROM agent_conversations WHERE id = ?`,
    [id],
  );
  const row = rows[0];
  return row
    ? toMeta(row)
    : { id, title: input.title?.trim() || NEW_SESSION_TITLE, createdAt: msToIso(now), lastActiveAt: msToIso(now) };
}

/** 改标题；Session 不存在（或标题为空）时静默不做 */
export async function renameSession(id: string, title: string): Promise<void> {
  const next = title.trim();
  if (!id || !next) return;
  const db = await requireAgentDb('renameSession');
  await db.execute('UPDATE agent_conversations SET title = ? WHERE id = ?', [next, id]);
}

/**
 * 打「刚用过」的时间戳（每次落消息时调）。只动 last_active_at：updated_at 是行本身的
 * 变更时间，由 createConversation 维护，两者混用会让「最近聊过」被无关写入顶上去。
 */
export async function touchSession(id: string, at?: string): Promise<void> {
  if (!id) return;
  const db = await requireAgentDb('touchSession');
  await db.execute('UPDATE agent_conversations SET last_active_at = ? WHERE id = ?', [
    at ? isoToMs(at) : Date.now(),
    id,
  ]);
}

/**
 * Session 行是否存在。
 *
 * 「查不到」和「查不了」必须分开：读降级一律返回 false 时，一次瞬时的锁冲突就会被调用方
 * 当成「这个会话已经没了」——断点恢复据此把一个会话行明明健在的任务永久跳过（见 appResume）。
 * DB 不可用 / SELECT 抛错一律 'unknown'，由调用方决定怎么保守处理；只有真的查了、真的没有
 * 这一行，才是 false。
 */
export async function sessionExists(id: string): Promise<boolean | 'unknown'> {
  if (!id) return false;
  const db = await agentDb();
  if (!db) return 'unknown';
  try {
    const rows = await db.select<Array<{ id: string }>>(
      'SELECT id FROM agent_conversations WHERE id = ?',
      [id],
    );
    return rows.length > 0;
  } catch (e) {
    console.warn('[agentV2] sessionExists 失败:', e);
    return 'unknown';
  }
}
