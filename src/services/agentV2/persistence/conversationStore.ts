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

import type { ConversationTurn, MemoryScope } from '../protocol';
import { agentDb, requireAgentDb, batchExecutor, isoToMs, msToIso } from './agentDb';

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
 * 覆盖改内容时那两条写同成败（走原子批）：半途失败留下的「消息已改、摘要没失效」正是
 * 上文警告的旧摘要注入源。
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
  const upsert = {
    sql: `INSERT INTO agent_messages (id, conversation_id, role, content, created_at, env)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET content = excluded.content,
                                   env = COALESCE(excluded.env, agent_messages.env)`,
    params: [id, conversationId, role, content, isoToMs(createdAt), env ?? null] as unknown[],
  };
  const contentChanged = existing.length > 0 && existing[0].content !== content;
  if (contentChanged) {
    await batchExecutor(db)([
      upsert,
      {
        sql: `UPDATE agent_rolling_summaries SET status = 'stale', updated_at = ?
        WHERE conversation_id = ?`,
        params: [Date.now(), conversationId],
      },
    ]);
  } else {
    await db.execute(upsert.sql, upsert.params);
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

export interface MessagePage {
  /** 本页消息，按时间倒序（最新在前） */
  turns: ConversationTurn[];
  /** 本页之外还有更早的消息 */
  hasMore: boolean;
  /** 下一页游标（本页最后一条、也就是最早那条的 id）；hasMore 为 false 时缺省 */
  nextCursor?: string;
}

/**
 * 按游标往回翻原始消息（倒序返回，供 read_conversation 回查历史）。
 *
 * 游标是「某条消息的 id」，取的是它**之前**的更早消息；排序键与 loadRecentTurns 一致
 * （created_at DESC, rowid DESC），游标比较也必须带 rowid——同毫秒写入的多条消息只按
 * created_at 比大小时，翻页会在边界上重复或丢消息。
 * before 指向的消息不存在时返回空页而不是从头翻：模型抄错游标就该看到「没有」，
 * 而不是拿到一页看起来正常、实则是最新消息的结果。
 */
export async function loadMessagePage(
  conversationId: string,
  opts: { before?: string; limit?: number } = {},
): Promise<MessagePage> {
  const db = await agentDb();
  if (!db) return { turns: [], hasMore: false };
  const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? 20), 50));
  try {
    let anchor: { created_at: number; rowid: number } | undefined;
    if (opts.before) {
      const rows = await db.select<Array<{ created_at: number; rowid: number }>>(
        'SELECT created_at, rowid FROM agent_messages WHERE conversation_id = ? AND id = ?',
        [conversationId, opts.before],
      );
      anchor = rows[0];
      if (!anchor) return { turns: [], hasMore: false };
    }
    // 多取一条只为判断「还有没有更早的」，不进结果
    const rows = await db.select<MessageRow[]>(
      `SELECT id, role, content, created_at, env FROM agent_messages
        WHERE conversation_id = ? AND role IN ('user', 'assistant')
        ${anchor ? 'AND (created_at < ? OR (created_at = ? AND rowid < ?))' : ''}
        ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      anchor
        ? [conversationId, anchor.created_at, anchor.created_at, anchor.rowid, limit + 1]
        : [conversationId, limit + 1],
    );
    const hasMore = rows.length > limit;
    const turns = rows.slice(0, limit).map(toTurn);
    const nextCursor = turns[turns.length - 1]?.messageId;
    return {
      turns,
      hasMore,
      ...(hasMore && nextCursor ? { nextCursor } : {}),
    };
  } catch (e) {
    console.warn('[agentV2] loadMessagePage 失败:', e);
    return { turns: [], hasMore: false };
  }
}

/**
 * 本会话的消息 id 全集（变更计划的 sourceMessageIds 验真取值域，大纲 2.0）。
 *
 * 与 read_conversation 同一张表、同一条筛选（user / assistant 两种角色）：模型圈定的范围
 * 只能来自它读得到的那些消息，两处口径不一致会让「明明抄自回查结果」的 id 被判成不属于本会话。
 * 只取 id，不取正文——验真只需要一个集合。读失败返回空数组，校验器会整批驳回并说清原因，
 * 好过在这里放行一份来路不明的范围。
 */
export async function loadMessageIds(conversationId: string): Promise<string[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<Array<{ id: string }>>(
      `SELECT id FROM agent_messages
        WHERE conversation_id = ? AND role IN ('user', 'assistant')`,
      [conversationId],
    );
    return rows.map(row => row.id);
  } catch (e) {
    console.warn('[agentV2] loadMessageIds 失败:', e);
    return [];
  }
}

/**
 * 按 id 取本会话的若干条消息（升序返回，供点击入口拿来源消息正文，大纲 2.0）。
 *
 * 限定 conversation_id 是权限边界而不只是筛选：id 由调用方给出，不带会话约束就等于允许
 * 跨会话取正文。查不到的 id 直接不出现在结果里，调用方自己决定怎么降级；读失败返回空数组
 * （调用点是召回等辅助能力，缺席好过让一轮提问失败）。
 */
export async function loadMessagesByIds(
  conversationId: string,
  ids: readonly string[],
): Promise<ConversationTurn[]> {
  const db = await agentDb();
  if (!db || ids.length === 0) return [];
  try {
    const rows = await db.select<MessageRow[]>(
      `SELECT id, role, content, created_at, env FROM agent_messages
        WHERE conversation_id = ? AND id IN (${ids.map(() => '?').join(',')})
        ORDER BY created_at ASC, rowid ASC`,
      [conversationId, ...ids],
    );
    return rows.map(toTurn);
  } catch (e) {
    console.warn('[agentV2] loadMessagesByIds 失败:', e);
    return [];
  }
}

/**
 * 取摘要覆盖边界当时的环境留痕。新消息的 user / assistant 都写 env；旧数据的
 * assistant.env 为 NULL 时，只继承严格相邻的前一条 user 消息；中间只要夹着任意旧消息、
 * 或相邻 user 本身没有 env，就返回未知。不能跨过未知旧数据去捞更早主题。
 */
export async function loadMessageEnv(
  conversationId: string,
  messageId: string,
): Promise<string | undefined> {
  const db = await agentDb();
  if (!db || !messageId) return undefined;
  try {
    const rows = await db.select<Array<{ env: string | null; created_at: number; rowid: number }>>(
      'SELECT env, created_at, rowid FROM agent_messages WHERE conversation_id = ? AND id = ?',
      [conversationId, messageId],
    );
    const target = rows[0];
    if (!target) return undefined;
    if (target.env) return target.env;
    const fallback = await db.select<Array<{ role: 'user' | 'assistant'; env: string | null }>>(
      `SELECT role, env FROM agent_messages
        WHERE conversation_id = ?
          AND (created_at < ? OR (created_at = ? AND rowid < ?))
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      [conversationId, target.created_at, target.created_at, target.rowid],
    );
    const previous = fallback[0];
    return previous?.role === 'user' && previous.env ? previous.env : undefined;
  } catch (e) {
    console.warn('[agentV2] loadMessageEnv 失败:', e);
    return undefined;
  }
}

/**
 * 记下这条消息发出时解析到的范围（v71，§4.2）。写路径同 saveMessage 的纪律：失败抛错，
 * 由调用方决定怎么降级——但调用方（agentAnswerActor）必须 catch，范围留痕失败绝不能拖累提问。
 */
export async function setMessageScope(
  conversationId: string,
  messageId: string,
  scope: MemoryScope,
): Promise<void> {
  const db = await requireAgentDb('setMessageScope');
  await db.execute(
    'UPDATE agent_messages SET scope = ? WHERE conversation_id = ? AND id = ?',
    [JSON.stringify(scope), conversationId, messageId],
  );
}

/**
 * 批量回查消息范围，供摘要合并时按 sourceMessageId 给新条目盖章。
 *
 * 查不到 / JSON 损坏的一律**跳过而不抛**：拿不到范围的条目就是不盖章，落进会话全局桶
 * 每轮必注入（兜底规则一）。为一条坏 JSON 让整轮摘要维护失败，才是真损失。
 */
export async function loadMessageScopes(
  conversationId: string,
  messageIds: string[],
): Promise<Map<string, MemoryScope>> {
  const out = new Map<string, MemoryScope>();
  const ids = [...new Set(messageIds.filter(Boolean))];
  const db = await agentDb();
  if (!db || ids.length === 0) return out;
  try {
    const rows = await db.select<Array<{ id: string; scope: string | null }>>(
      `SELECT id, scope FROM agent_messages
        WHERE conversation_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
      [conversationId, ...ids],
    );
    for (const row of rows) {
      if (!row.scope) continue;
      try {
        const parsed = JSON.parse(row.scope) as Partial<MemoryScope>;
        if (!Array.isArray(parsed?.topicIds) || !Array.isArray(parsed?.bookIds)) continue;
        out.set(row.id, { topicIds: parsed.topicIds, bookIds: parsed.bookIds });
      } catch {
        // 单条坏 JSON 只跳过这一条，其余照常返回
      }
    }
  } catch (e) {
    console.warn('[agentV2] loadMessageScopes 失败:', e);
  }
  return out;
}

/**
 * 删会话及其全部派生数据。显式按「子 → 父」删除，不依赖 FK 级联。
 * 含 task 侧数据（operations / pending_decisions / terminal_states 只有 task_id，
 * 无 conversation 外键，靠子查询定位），否则删会话后它们会永久成为孤儿。
 * 已提炼到画布的产物（canvas_*）不在本表、天然保留，来源标记降级由画布层负责。
 * 全部删除在一个 Rust 单连接真事务里跑（db.executeBatchAtomic），任一条失败整体回滚，
 * 「删一半留孤儿」不再可能；顺序仍须子 → 父，因为事务内后续语句的子查询依赖父行还在。
 */
export async function deleteConversation(conversationId: string): Promise<void> {
  const db = await requireAgentDb('deleteConversation');
  const taskFilter = '(SELECT task_id FROM agent_tasks WHERE conversation_id = ?)';
  const sessionFilter =
    '(SELECT research_session_id FROM agent_research_sessions WHERE conversation_id = ?)';
  const statements = [
    `DELETE FROM agent_terminal_states   WHERE task_id IN ${taskFilter}`,
    `DELETE FROM agent_pending_decisions WHERE task_id IN ${taskFilter}`,
    `DELETE FROM agent_operations        WHERE task_id IN ${taskFilter}`,
    `DELETE FROM agent_research_state WHERE research_session_id IN ${sessionFilter}`,
    // Tool Trace 缓存（v72）：按 research_session_id 存、刻意没建外键，级联删不到它。
    // 不在这里删，用户点完「清空对话」之后，这轮 agent 读过的每一页网页与书内片段的全文
    // 还躺在磁盘上，要等 24 小时或 2000 行上限才被清掉——同一条「删了就是删了」的口径不能这里破。
    // 必须排在 agent_research_sessions 之前：父行一删，上面那个子查询就查不到会话了。
    `DELETE FROM agent_tool_traces WHERE research_session_id IN ${sessionFilter}`,
    'DELETE FROM agent_evidence            WHERE conversation_id = ?',
    'DELETE FROM agent_research_sessions   WHERE conversation_id = ?',
    'DELETE FROM agent_rolling_summaries   WHERE conversation_id = ?',
    'DELETE FROM agent_messages            WHERE conversation_id = ?',
    'DELETE FROM agent_tasks               WHERE conversation_id = ?',
    'DELETE FROM agent_conversations       WHERE id = ?',
  ].map(sql => ({ sql, params: [conversationId] as unknown[] }));
  await batchExecutor(db)(statements);
}
