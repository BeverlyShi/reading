/**
 * persistence/decisionStore.ts — 挂起决策（clarify / restricted）持久化（BEV-362）
 * 整条 PendingDecision 存 JSON payload；created_at/resolved_at 冗余成列供排序与「取最新」。
 */

import type { DecisionResolution, PendingDecision } from '../protocol';
import type { ResolveDecisionResult } from '../services';
import { agentDb, requireAgentDb, isoToMs, safeParse } from './agentDb';

interface DecisionRow {
  id: string;
  payload: string;
  resolved_at: number | null;
}

export async function loadPendingDecision(taskId: string): Promise<PendingDecision | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<DecisionRow[]>(
      `SELECT id, payload, resolved_at FROM agent_pending_decisions
        WHERE task_id = ? ORDER BY created_at DESC LIMIT 1`,
      [taskId],
    );
    return rows[0] ? safeParse<PendingDecision | null>(rows[0].payload, null) : null;
  } catch (e) {
    console.warn('[agentV2] loadPendingDecision 失败:', e);
    return null;
  }
}

export async function savePendingDecision(decision: PendingDecision): Promise<void> {
  const db = await requireAgentDb('savePendingDecision');
  // 幂等：撞 id 不覆盖（与 InMemory 版「已存在则不改」一致）
  await db.execute(
    `INSERT INTO agent_pending_decisions (id, task_id, payload, resolved_at, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [
      decision.id,
      decision.taskId,
      JSON.stringify(decision),
      decision.resolvedAt ? isoToMs(decision.resolvedAt) : null,
      isoToMs(decision.createdAt),
    ],
  );
}

export async function resolvePendingDecision(
  decisionId: string,
  resolution: DecisionResolution,
  idempotencyKey: string,
  resolvedAt: string,
): Promise<ResolveDecisionResult> {
  const db = await requireAgentDb('resolvePendingDecision');
  const rows = await db.select<DecisionRow[]>(
    'SELECT id, payload, resolved_at FROM agent_pending_decisions WHERE id = ?',
    [decisionId],
  );
  const row = rows[0];
  if (!row) throw new Error(`Pending decision not found: ${decisionId}`);
  const decision = safeParse<PendingDecision | null>(row.payload, null);
  if (!decision) throw new Error(`Pending decision payload corrupt: ${decisionId}`);
  if (decision.resolvedAt) return { applied: false, decision };
  const resolved: PendingDecision = {
    ...decision,
    resolution,
    resolutionIdempotencyKey: idempotencyKey,
    resolvedAt,
  };
  await db.execute(
    'UPDATE agent_pending_decisions SET payload = ?, resolved_at = ? WHERE id = ?',
    [JSON.stringify(resolved), isoToMs(resolvedAt), decisionId],
  );
  return { applied: true, decision: resolved };
}
