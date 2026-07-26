/**
 * canvas/merge.ts — 软合并建议生命周期（待确认评审 / 应用 / 忽略 / 撤销）与降级保留影响。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry, SCOPE_COL } from './dbUtil';
import { loadNodesByIds } from './read';
import { mergeNodes, unmergeNode } from './nodes';
import type { CanvasScope, CanvasNode } from './types';

/**
 * 载入某范围下「已应用合并」的副卡重复积木下标（BEV-204 融合渲染用）：
 * new_node_id（副卡）→ 与主重复的积木下标数组。来自 canvas_merge_suggestions 里 status='applied' 的行。
 */
export async function loadMergeDupBlocks(scope: CanvasScope): Promise<Record<string, number[]>> {
  if (!isTauri()) return {};
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  const rows = await db.select<Array<{ new_node_id: string; dup_blocks: string | null }>>(
    `SELECT new_node_id, dup_blocks FROM canvas_merge_suggestions WHERE status = 'applied' AND ${col} = ?`,
    [scope.id],
  );
  const out: Record<string, number[]> = {};
  for (const r of rows) {
    if (!r.dup_blocks) continue;
    try {
      const arr = JSON.parse(r.dup_blocks);
      if (Array.isArray(arr)) out[r.new_node_id] = arr.filter((x): x is number => Number.isInteger(x));
    } catch { /* 脏数据忽略 */ }
  }
  return out;
}
// ── 合并建议生命周期（BEV-204-B：待确认评审 / 撤销）────────────────────────────────
/** 待处理的合并建议（含两端节点，供评审面 / 侧面标记渲染） */
export interface MergeSuggestion {
  id: string;
  verdict: 'duplicate' | 'facet';
  action: 'confirm_merge' | 'mark';
  /** 主 / 已有 */
  existing: CanvasNode;
  /** 副 / 新 */
  candidate: CanvasNode;
  /** 副卡中与主重复的积木下标（合并后融合用） */
  dupBlocks: number[];
}

/** 载入某范围下 status='pending' 的合并建议（端点已删的陈旧建议跳过）。 */
export async function loadPendingSuggestions(scope: CanvasScope): Promise<MergeSuggestion[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  const rows = await db.select<Array<{ id: string; existing_node_id: string; new_node_id: string; verdict: string; action: string; dup_blocks: string | null }>>(
    `SELECT id, existing_node_id, new_node_id, verdict, action, dup_blocks
       FROM canvas_merge_suggestions WHERE status = 'pending' AND ${col} = ? ORDER BY created_at`,
    [scope.id],
  );
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.flatMap(r => [r.existing_node_id, r.new_node_id]))];
  const byId = new Map((await loadNodesByIds(ids)).map(n => [n.id, n]));
  const out: MergeSuggestion[] = [];
  for (const r of rows) {
    const existing = byId.get(r.existing_node_id);
    const candidate = byId.get(r.new_node_id);
    if (!existing || !candidate) continue; // 端点已删 → 陈旧建议，跳过
    let dupBlocks: number[] = [];
    try { const a = JSON.parse(r.dup_blocks ?? '[]'); if (Array.isArray(a)) dupBlocks = a.filter((x): x is number => Number.isInteger(x)); } catch { /* 忽略 */ }
    out.push({
      id: r.id,
      verdict: r.verdict === 'facet' ? 'facet' : 'duplicate',
      action: r.action === 'mark' ? 'mark' : 'confirm_merge',
      existing, candidate, dupBlocks,
    });
  }
  return out;
}

/** 应用一条「确认合并」建议：软合并两节点 + 把建议标为 applied（记落定的组）。 */
export async function applyMergeSuggestion(suggestionId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const [row] = await db.select<Array<{ existing_node_id: string; new_node_id: string }>>(
    `SELECT existing_node_id, new_node_id FROM canvas_merge_suggestions WHERE id = ?`, [suggestionId],
  );
  if (!row) return;
  const groupId = await mergeNodes(row.existing_node_id, [row.new_node_id]);
  await execWithRetry(db, `UPDATE canvas_merge_suggestions SET status = 'applied', merge_group_id = ? WHERE id = ?`, [groupId, suggestionId]);
}

/** 忽略一条建议（保持独立 / 侧面标记知道了）：标为 dismissed，不动节点。 */
export async function dismissSuggestion(suggestionId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_merge_suggestions SET status = 'dismissed' WHERE id = ?`, [suggestionId]);
}

/** 撤销一次静默合并：把副卡拆出其合并组 + 把该 auto_merged 建议标为 dismissed。 */
export async function undoAutoMerge(suggestionId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const [row] = await db.select<Array<{ new_node_id: string }>>(
    `SELECT new_node_id FROM canvas_merge_suggestions WHERE id = ?`, [suggestionId],
  );
  if (!row) return;
  await unmergeNode(row.new_node_id);
  await execWithRetry(db, `UPDATE canvas_merge_suggestions SET status = 'dismissed' WHERE id = ?`, [suggestionId]);
}

// ── 删批次的「降级保留」影响（BEV-205）────────────────────────────────────────────
export interface ClusterMergeImpact {
  /** 删本簇（批次）后会**降级保留**的合并卡标题：这些卡还来自别的批次，不会整张消失（只移除本批这份）。 */
  survivingLabels: string[];
}

/**
 * 删一个批次（簇）前算「降级保留」影响：本簇里挂在合并组、且该组**还有别批次 live 成员**的，
 * 删后那张合并卡会保留（×N 减一）。返回这些存活卡的代表标题，供删前提示 / 删后 toast。
 */
export async function getClusterMergeImpact(clusterId: string): Promise<ClusterMergeImpact> {
  if (!isTauri()) return { survivingLabels: [] };
  const db = await getDb();
  const groups = await db.select<Array<{ merge_group_id: string }>>(
    `SELECT DISTINCT merge_group_id FROM canvas_nodes
       WHERE cluster_id = ? AND merge_group_id IS NOT NULL AND is_deleted = 0`,
    [clusterId],
  );
  const survivingLabels: string[] = [];
  for (const g of groups) {
    // 该组里不属于本簇的 live 成员（删本簇后仍存活）→ 取代表（主优先、其次最早）标题
    const survivors = await db.select<Array<{ label: string }>>(
      `SELECT label FROM canvas_nodes
         WHERE merge_group_id = ? AND is_deleted = 0 AND (cluster_id IS NULL OR cluster_id <> ?)
         ORDER BY merge_is_primary DESC, created_at`,
      [g.merge_group_id, clusterId],
    );
    if (survivors.length > 0) survivingLabels.push(survivors[0].label);
  }
  return { survivingLabels };
}
