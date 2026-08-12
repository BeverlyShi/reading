/**
 * persistence/toolTraceStore.ts — Tool Trace 缓存（上下文架构 阶段 5，方案 §4.5）
 *
 * 草稿纸，不是档案柜：这里存的是**全量**工具原始结果（按 toolCallId），只为一件事服务——
 * messages 里的旧工具结果被压成回执后，模型还能经 read_evidence 把原文捞回来。承诺只到
 * 任务结束为止，之后按期限 / 总量清掉。
 *
 * 与 agent_evidence（Evidence Ledger）划清界限：那张表只收被答案引用的内容，承诺永久可
 * 追溯、逐字验真、ev_N 稳定；本表收的多数条目最后根本没被引用，清掉不影响任何已发布答案。
 * 两者不合并，也不互相兜底。
 *
 * 纪律（沿用 sessionStore / conversationStore 口径）：
 *  - 写路径用 requireAgentDb，DB 不可用直接抛错；**但调用方必须 catch**——缓存写失败只该
 *    让那一轮不被压缩，不该打断任务（见 agentDriver 的 cached 集合）。
 *  - 读路径用 agentDb，不可用或查询失败一律降级为 null，不让一次读库故障变成模型侧的异常。
 */

import { agentDb, requireAgentDb, isoToMs, msToIso, safeParse } from './agentDb';

export interface ToolTraceEntry {
  toolCallId: string;
  researchSessionId: string;
  toolName: string;
  args: string;
  result: string;
  evidenceAliases: string[];
  createdAt: string;
}

/**
 * 缺省保留期限：24 小时。缓存的硬性生命周期只有一次任务（任务一结束回执连同 Working Memory
 * 一起丢弃，缓存条目就成了纯垃圾），24 小时纯粹是给"任务跑到一半 app 崩了、重放时还想读到"
 * 留的富余量，不是业务语义。
 */
const TOOL_TRACE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * 缺省总量上限：2000 行。量级依据（方案 §4.5）：单题硬限 12 次搜索 + 6 次读页 = 至多 18 条，
 * 每条数 KB，单题几十 KB；2000 行约等于一百多道题的原文，本地库毫无压力，只作失控兜底。
 */
const TOOL_TRACE_MAX_ROWS = 2000;

interface ToolTraceRow {
  tool_call_id: string;
  research_session_id: string;
  tool_name: string;
  args: string;
  result: string;
  evidence_aliases: string;
  created_at: number;
}

const SELECT_COLUMNS =
  'tool_call_id, research_session_id, tool_name, args, result, evidence_aliases, created_at';

function toEntry(row: ToolTraceRow): ToolTraceEntry {
  return {
    toolCallId: row.tool_call_id,
    researchSessionId: row.research_session_id,
    toolName: row.tool_name,
    args: row.args,
    result: row.result,
    evidenceAliases: safeParse<string[]>(row.evidence_aliases, []),
    createdAt: msToIso(row.created_at),
  };
}

/**
 * 落一条工具原文。按 toolCallId upsert：同一 tool_call_id 重放（崩溃恢复重跑同一轮）时覆盖，
 * 不堆第二份垃圾——tool_call_id 由供应商在那一次调用里派发，重放拿到同一个 id 就是同一次调用。
 */
export async function saveToolTrace(
  entry: Omit<ToolTraceEntry, 'createdAt'> & { createdAt?: string },
): Promise<void> {
  const db = await requireAgentDb('saveToolTrace');
  await db.execute(
    `INSERT INTO agent_tool_traces
       (tool_call_id, research_session_id, tool_name, args, result, evidence_aliases, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tool_call_id) DO UPDATE SET
       research_session_id = excluded.research_session_id,
       tool_name           = excluded.tool_name,
       args                = excluded.args,
       result              = excluded.result,
       evidence_aliases    = excluded.evidence_aliases,
       created_at          = excluded.created_at`,
    [
      entry.toolCallId,
      entry.researchSessionId,
      entry.toolName,
      entry.args,
      entry.result,
      JSON.stringify(entry.evidenceAliases),
      entry.createdAt ? isoToMs(entry.createdAt) : Date.now(),
    ],
  );
}

/** 按 toolCallId 回读原文；没有（已清理 / 从没落成）就 null，由调用方给模型一句明确说明 */
export async function loadToolTrace(toolCallId: string): Promise<ToolTraceEntry | null> {
  const db = await agentDb();
  if (!db || !toolCallId) return null;
  try {
    const rows = await db.select<ToolTraceRow[]>(
      `SELECT ${SELECT_COLUMNS} FROM agent_tool_traces WHERE tool_call_id = ?`,
      [toolCallId],
    );
    return rows[0] ? toEntry(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] loadToolTrace 失败:', e);
    return null;
  }
}

/**
 * 按证据别名回读：一条工具结果可能产出多个别名（一次检索登记好几段），命中任一即返回该条。
 *
 * 别名列存 JSON 数组，故在内存里比对而不写 SQL LIKE——单个研究会话的缓存至多十几行
 * （硬限 12 次搜索 + 6 次读页），全取回来筛比拼一个会误伤 src_1 / src_11 的 LIKE 模式安全。
 */
export async function loadToolTraceByAlias(
  researchSessionId: string,
  alias: string,
): Promise<ToolTraceEntry | null> {
  const db = await agentDb();
  if (!db || !researchSessionId || !alias) return null;
  try {
    const rows = await db.select<ToolTraceRow[]>(
      `SELECT ${SELECT_COLUMNS} FROM agent_tool_traces
        WHERE research_session_id = ? ORDER BY created_at DESC, rowid DESC`,
      [researchSessionId],
    );
    const hit = rows.map(toEntry).find(entry => entry.evidenceAliases.includes(alias));
    return hit ?? null;
  } catch (e) {
    console.warn('[agentV2] loadToolTraceByAlias 失败:', e);
    return null;
  }
}

/**
 * 清理双保险：先删超过 maxAgeMs 的，再在总量仍超 maxRows 时删最旧的那些。返回删除行数。
 *
 * 两条规则不可互相替代：只按期限，一天内连开几十题也会堆到上限之外；只按总量，长期不用的
 * 残留会一直躺在库里。被引用的内容在答案定稿时已晋升进 Evidence Ledger（永久），
 * 所以这里删掉什么都不会影响任何已发布答案的引用。
 */
export async function pruneToolTraces(
  opts: { maxAgeMs?: number; maxRows?: number } = {},
): Promise<number> {
  const maxAgeMs = opts.maxAgeMs ?? TOOL_TRACE_MAX_AGE_MS;
  const maxRows = opts.maxRows ?? TOOL_TRACE_MAX_ROWS;
  const db = await requireAgentDb('pruneToolTraces');
  const expired = await db.execute('DELETE FROM agent_tool_traces WHERE created_at < ?', [
    Date.now() - maxAgeMs,
  ]);
  // LIMIT -1 OFFSET n = 「跳过最新的 n 行，其余全删」，SQLite 的标准写法
  const overflow = await db.execute(
    `DELETE FROM agent_tool_traces WHERE tool_call_id IN (
       SELECT tool_call_id FROM agent_tool_traces
        ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
     )`,
    [Math.max(0, maxRows)],
  );
  return expired.rowsAffected + overflow.rowsAffected;
}
