/**
 * canvas/edges.ts — 连线（canvas_edges）读写：增 / 改关系 / 改锚定边 / 删。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry, assertExactlyOneAnchor, type DbLike } from './dbUtil';
import type { CanvasEdge, RelationshipType } from './types';

/** 删除单条边（BEV-154：点选连线 → 删除 / 删节点连带删边共用） */
export async function deleteEdge(edgeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `DELETE FROM canvas_edges WHERE id = ?`, [edgeId]);
}

/** 更新一条边的关系类型 / 标签（BEV-154：点选连线 → 改关系；簇朴素线只改 label，type 传 null） */
export async function updateEdge(
  edgeId: string,
  relationshipType: RelationshipType | null,
  relationshipLabel: string | null,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_edges SET relationship_type = ?, relationship_label = ? WHERE id = ?`,
    [relationshipType, relationshipLabel, edgeId],
  );
}

// ── C3（BEV-120）：跨簇手动边落库 ─────────────────────────────────────────────

/**
 * 写入一条边（C3 跨簇手动连线 / 簇连线 / 提取簇内边共用）。单条 execute + 忙重试。
 * 端点 kind 决定 source_node_id/target_node_id 存的是节点 id 还是簇 id（BEV-152）。
 * 可传入已打开的 db 复用连接（insertCluster 批量写入时用），省去重复 getDb。
 */
export async function insertEdge(edge: CanvasEdge, sharedDb?: DbLike): Promise<void> {
  if (!isTauri()) return;
  const db = sharedDb ?? await getDb();
  assertExactlyOneAnchor(edge.bookId, edge.projectId, '边');
  await execWithRetry(
    db,
    `INSERT INTO canvas_edges
       (id, book_id, project_id, source_node_id, target_node_id, source_kind, target_kind, source_handle, target_handle, relationship_label, relationship_type, evidence_quote, edge_source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [edge.id, edge.bookId, edge.projectId, edge.sourceNodeId, edge.targetNodeId, edge.sourceKind, edge.targetKind,
     edge.sourceHandle, edge.targetHandle,
     edge.relationshipLabel, edge.relationshipType, edge.evidenceQuote, edge.edgeSource, edge.createdAt],
  );
}

/** 翻边写回（BEV-213）：节点移动后把连线两端锚点改到朝向对方的那条边。 */
export async function updateEdgeHandles(
  edgeId: string,
  sourceHandle: string | null,
  targetHandle: string | null,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_edges SET source_handle = ?, target_handle = ? WHERE id = ?`,
    [sourceHandle, targetHandle, edgeId],
  );
}
