/**
 * persistence/operationStore.ts — 幂等 operation log（BEV-362）
 *
 * recovery.ts 靠已完成 operation 的 result 重放。claim 语义与 InMemoryAgentRepository 一致：
 *  - 已 completed → 直接返回结果（幂等命中）；
 *  - running 且非 recover → 报「进行中」；
 *  - 否则 upsert 成 running → 认领。
 * 桌面端单用户、单连接池，read-then-write 足够；不追求跨进程强原子。
 */

import type { PersistedOperation } from '../protocol';
import type { OperationClaim } from '../services';
import { agentDb, requireAgentDb, isoToMs, safeParse } from './agentDb';

interface OperationRow {
  operation_id: string;
  idempotency_key: string;
  task_id: string;
  run_id: string;
  phase: PersistedOperation['phase'];
  status: 'running' | 'completed';
  attempt: number;
  result: string | null;
  updated_at: number;
}

function toOperation(r: OperationRow): PersistedOperation {
  return {
    schemaVersion: 1,
    operationId: r.operation_id,
    idempotencyKey: r.idempotency_key,
    taskId: r.task_id,
    runId: r.run_id,
    phase: r.phase,
    status: r.status,
    attempt: r.attempt,
    result: r.result === null ? undefined : safeParse<unknown>(r.result, undefined),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function selectOne(
  db: NonNullable<Awaited<ReturnType<typeof agentDb>>>,
  operationId: string,
): Promise<OperationRow | undefined> {
  const rows = await db.select<OperationRow[]>(
    `SELECT operation_id, idempotency_key, task_id, run_id, phase, status, attempt, result, updated_at
       FROM agent_operations WHERE operation_id = ?`,
    [operationId],
  );
  return rows[0];
}

export async function loadOperation(operationId: string): Promise<PersistedOperation | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const row = await selectOne(db, operationId);
    return row ? toOperation(row) : null;
  } catch (e) {
    console.warn('[agentV2] loadOperation 失败:', e);
    return null;
  }
}

export async function claimOperation(
  operation: PersistedOperation,
  recover: boolean,
): Promise<OperationClaim> {
  // 认领是幂等层的核心：无 DB 时必须明确失败，不能返回 claimed 假装成功——
  // 那会让重复任务、重复付费模型调用、恢复失效全部变得无声无息。
  const db = await requireAgentDb('claimOperation');
  const current = await selectOne(db, operation.operationId);
  if (current?.status === 'completed') {
    // 结果列损坏时按「未完成」处理并重新认领，而非抛错卡死恢复循环。
    const parsed = current.result === null
      ? undefined
      : safeParse<unknown>(current.result, undefined);
    if (parsed !== undefined) return { status: 'completed', result: parsed };
  }
  if (current?.status === 'running' && !recover) {
    return { status: 'running' };
  }
  await db.execute(
    `INSERT INTO agent_operations
       (operation_id, idempotency_key, task_id, run_id, phase, status, attempt, result, updated_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?, NULL, ?)
     ON CONFLICT(operation_id) DO UPDATE SET
       status = 'running', attempt = excluded.attempt, updated_at = excluded.updated_at`,
    [
      operation.operationId,
      operation.idempotencyKey,
      operation.taskId,
      operation.runId,
      operation.phase,
      operation.attempt,
      isoToMs(operation.updatedAt),
    ],
  );
  return { status: 'claimed' };
}

export async function completeOperation(
  operationId: string,
  result: unknown,
  completedAt: string,
): Promise<void> {
  const db = await requireAgentDb('completeOperation');
  await db.execute(
    `UPDATE agent_operations SET status = 'completed', result = ?, updated_at = ?
      WHERE operation_id = ?`,
    [JSON.stringify(result ?? null), isoToMs(completedAt), operationId],
  );
}
