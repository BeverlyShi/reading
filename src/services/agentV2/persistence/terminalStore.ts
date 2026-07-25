/**
 * persistence/terminalStore.ts — 任务冻结终态持久化（BEV-362）
 * 一任务一行，首次写入后不覆盖（与 InMemory 版「已存在则不改」一致）。
 */

import type { AgentTerminalState } from '../protocol';
import { agentDb, requireAgentDb, isoToMs, safeParse } from './agentDb';

export async function loadTerminalState(taskId: string): Promise<AgentTerminalState | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<Array<{ payload: string }>>(
      'SELECT payload FROM agent_terminal_states WHERE task_id = ?',
      [taskId],
    );
    return rows[0] ? safeParse<AgentTerminalState | null>(rows[0].payload, null) : null;
  } catch (e) {
    console.warn('[agentV2] loadTerminalState 失败:', e);
    return null;
  }
}

export async function saveTerminalState(terminal: AgentTerminalState): Promise<void> {
  const db = await requireAgentDb('saveTerminalState');
  await db.execute(
    `INSERT INTO agent_terminal_states (task_id, payload, completed_at)
     VALUES (?, ?, ?)
     ON CONFLICT(task_id) DO NOTHING`,
    [terminal.taskId, JSON.stringify(terminal), isoToMs(terminal.completedAt)],
  );
}
