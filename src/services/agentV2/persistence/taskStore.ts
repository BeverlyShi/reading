/**
 * persistence/taskStore.ts — FrozenTask 持久化（BEV-362）
 * request/contract 存 JSON，created_at 冗余成排序列。
 */

import { AGENT_V2_SCHEMA_VERSION, type AgentRequest, type FrozenTask } from '../protocol';
import { agentDb, requireAgentDb, isoToMs, msToIso, safeParse } from './agentDb';

interface TaskRow {
  task_id: string;
  run_id: string;
  conversation_id: string;
  request: string;
  contract: string;
  created_at: number;
}

/** loadTask/listUnfinishedTasks 共用的行 → FrozenTask 解析（损坏/版本不匹配的行统一降级为 null） */
function rowToTask(r: TaskRow): FrozenTask | null {
  const request = safeParse<AgentRequest | null>(r.request, null);
  const contract = safeParse<FrozenTask['contract'] | null>(r.contract, null);
  if (!request || !contract) {
    console.warn('[agentV2] loadTask 载荷损坏，按不存在处理:', r.task_id);
    return null;
  }
  // 版本取自载荷本身（request/contract 自带 schemaVersion），不盖章当前常量——
  // 盖章会把旧协议行悄悄标成当前版本，让后续按新语义误读。
  if (request.schemaVersion !== AGENT_V2_SCHEMA_VERSION) {
    console.warn('[agentV2] loadTask 协议版本不匹配，按不存在处理:', r.task_id);
    return null;
  }
  return {
    schemaVersion: request.schemaVersion,
    taskId: r.task_id,
    runId: r.run_id,
    request,
    contract: { ...contract, evidenceGoal: contract.evidenceGoal ?? 'relevance' },
    createdAt: msToIso(r.created_at),
  };
}

export async function loadTask(taskId: string): Promise<FrozenTask | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<TaskRow[]>(
      `SELECT task_id, run_id, conversation_id, request, contract, created_at
         FROM agent_tasks WHERE task_id = ?`,
      [taskId],
    );
    const r = rows[0];
    return r ? rowToTask(r) : null;
  } catch (e) {
    console.warn('[agentV2] loadTask 失败:', e);
    return null;
  }
}

/**
 * P2-7：应用启动断点恢复编排（appResume.ts）用——取尚未落终态的任务，按 createdAt 升序
 * （先发生的先恢复）。LEFT JOIN agent_terminal_states 判定「未终结」：该表一任务一行，
 * 首次写入即代表任务已走到终点（见 terminalStore.ts 头注释）。
 */
export async function listUnfinishedTasks(opts?: { createdAfter?: string }): Promise<FrozenTask[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const params: unknown[] = [];
    let sql = `SELECT t.task_id, t.run_id, t.conversation_id, t.request, t.contract, t.created_at
                 FROM agent_tasks t
                 LEFT JOIN agent_terminal_states s ON s.task_id = t.task_id
                WHERE s.task_id IS NULL`;
    if (opts?.createdAfter) {
      sql += ' AND t.created_at >= ?';
      params.push(isoToMs(opts.createdAfter));
    }
    sql += ' ORDER BY t.created_at ASC';
    const rows = await db.select<TaskRow[]>(sql, params);
    return rows.map(rowToTask).filter((t): t is FrozenTask => t !== null);
  } catch (e) {
    console.warn('[agentV2] listUnfinishedTasks 失败:', e);
    return [];
  }
}

/**
 * BEV-361：把探测冻结的问题/范围/来源约束写回契约。
 * saveTask 是 `DO NOTHING`（创建幂等），更新只能走这里。
 * 需求 §6：用户在决策卡上选择后不得依赖模型重新猜测原任务——原任务必须在库里。
 */
export async function updateTaskContract(
  taskId: string,
  contract: FrozenTask['contract'],
): Promise<void> {
  const db = await requireAgentDb('updateTaskContract');
  await db.execute(
    'UPDATE agent_tasks SET contract = ? WHERE task_id = ?',
    [JSON.stringify(contract), taskId],
  );
}

export async function saveTask(task: FrozenTask): Promise<void> {
  const db = await requireAgentDb('saveTask');
  await db.execute(
    `INSERT INTO agent_tasks (task_id, run_id, conversation_id, request, contract, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id) DO NOTHING`,
    [
      task.taskId,
      task.runId,
      task.request.conversationId,
      JSON.stringify(task.request),
      JSON.stringify(task.contract),
      isoToMs(task.createdAt),
    ],
  );
}
