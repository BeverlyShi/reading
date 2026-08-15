/**
 * canvas/outlineOps.ts — 大纲变更的落库原语（大纲 2.0 · 阶段 2b）
 *
 * ChangeSet 执行器只做编排（顺序、记账、快照、撤销），真正的写落在这里；一条操作对应
 * 一个原语，apply 与 undo 共用同一批原语（撤销 = 用快照里的旧值再调一次）。
 *
 * 跨表多步的三种（建节点 / 改写节点 / 删节点）下沉到 Rust 单事务命令
 * `apply_outline_change_op`（见 src-tauri/src/lib.rs）——本层只负责把参数递过去。
 * 其余操作一条 SQL 写完，直接复用既有 canvas/* 写入函数。
 */
import { invoke } from '@tauri-apps/api/core';
import { getDb } from '../db';
import { isTauri } from '../env';
import { insertCluster } from './clusters';
import { snapshotCluster, restoreClusterSnapshot, type ClusterSnapshot } from './clusterSnapshot';
import { execWithRetry } from './dbUtil';
import { insertMaterial } from './materials';
import { toCluster, toNode, toEdge, toMaterial, type ClusterRow, type NodeRow, type EdgeRow, type MaterialRow } from './mappers';
import type { CanvasMaterial, ClusterNodeKind } from './types';

/** Rust 命令 `apply_outline_change_op` 的三种形态（与 lib.rs 的 OutlineChangeOpInput 一一对应）。 */
export type OutlineChangeOpCommand =
  | {
    kind: 'create_node';
    topicId: string;
    clusterId: string;
    nodeId: string;
    /** 观点陈述 / 问题陈述：同时写簇标题与节点标签（PRD 决策 13） */
    text: string;
    nodeKind: ClusterNodeKind;
    islandId: string | null;
    parentClusterId: string | null;
    sortKey: number | null;
    sourceMessageId: string | null;
    extraSourceMessageIds: string[];
    createdAt: number;
  }
  | { kind: 'rewrite_node'; clusterId: string; title: string | null; label: string | null }
  | { kind: 'delete_node'; clusterId: string };

/** 跨表原子写：一次 invoke = 一个 Rust 事务。 */
export async function applyOutlineChangeOp(input: OutlineChangeOpCommand): Promise<void> {
  if (!isTauri()) return;
  await invoke('apply_outline_change_op', { input });
}

/** 改章节标题（撤销时连 title_locked 一起还原，故不复用只改 title 的既有两个函数）。 */
export async function setIslandTitle(islandId: string, title: string, titleLocked: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, `UPDATE canvas_islands SET title = ?, title_locked = ? WHERE id = ?`,
    [title, titleLocked ? 1 : 0, islandId],
  );
}

/** 改节点在大纲里的位置：父节点 / 所属章 / 同级顺序一次写完（移动与调序共用）。 */
export async function setClusterPlacement(
  clusterId: string,
  placement: { parentClusterId: string | null; islandId: string | null; sortKey: number | null },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET parent_cluster_id = ?, island_id = ?, sort_key = ? WHERE id = ?`,
    [placement.parentClusterId, placement.islandId, placement.sortKey, clusterId],
  );
}

/** 观点 ↔ 问题转换（只动形态标记，陈述与材料原样保留）。 */
export async function setClusterNodeKind(clusterId: string, nodeKind: ClusterNodeKind): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET node_kind = ? WHERE id = ?`, [nodeKind, clusterId]);
}

/**
 * 一个大纲节点的完整删前快照：簇 + 簇内节点 + 端点落在它身上的边 + 材料 + 来源转记。
 * 材料表没有软删列，撤销全靠这份快照——所以删除类操作必须先拍照再动手。
 * 簇 / 节点 / 边三者的取法复用 clusterSnapshot 的同一套算法（内存快照与库快照同口径）。
 */
export interface OutlineNodeSnapshot extends ClusterSnapshot {
  materials: CanvasMaterial[];
  mergedSourceMessageIds: string[];
}

export async function snapshotOutlineNode(clusterId: string): Promise<OutlineNodeSnapshot | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const [clusterRows, nodeRows, materialRows, mergedRows] = await Promise.all([
    db.select<ClusterRow[]>('SELECT * FROM canvas_clusters WHERE id = ?', [clusterId]),
    db.select<NodeRow[]>('SELECT * FROM canvas_nodes WHERE cluster_id = ? AND is_deleted = 0', [clusterId]),
    db.select<MaterialRow[]>('SELECT * FROM canvas_materials WHERE cluster_id = ?', [clusterId]),
    db.select<Array<{ message_id: string }>>(
      'SELECT message_id FROM cluster_merged_sources WHERE cluster_id = ?', [clusterId],
    ),
  ]);
  if (!clusterRows[0]) return null;
  const nodes = nodeRows.map(toNode);
  const nodeIds = nodes.map(n => n.id);
  const ph = nodeIds.map(() => '?').join(',');
  const edgeRows = await db.select<EdgeRow[]>(
    `SELECT * FROM canvas_edges WHERE is_deleted = 0
       AND ( (source_kind = 'cluster' AND source_node_id = ?)
          OR (target_kind = 'cluster' AND target_node_id = ?)
          ${nodeIds.length ? `OR (source_kind = 'node' AND source_node_id IN (${ph}))
             OR (target_kind = 'node' AND target_node_id IN (${ph}))` : ''} )`,
    nodeIds.length ? [clusterId, clusterId, ...nodeIds, ...nodeIds] : [clusterId, clusterId],
  );
  const base = snapshotCluster(
    { clusters: [toCluster(clusterRows[0])], nodes, edges: edgeRows.map(toEdge) },
    clusterId,
  );
  return {
    ...base,
    materials: materialRows.map(toMaterial),
    mergedSourceMessageIds: mergedRows.map(r => r.message_id),
  };
}

/**
 * 按快照还原一个大纲节点（撤销删除）。先删一遍同 id 的残留再写回，重跑安全：
 * 撤销自身崩在半途时，第二次跑不会撞主键。
 */
export async function restoreOutlineNode(snapshot: OutlineNodeSnapshot): Promise<void> {
  if (!isTauri()) return;
  await applyOutlineChangeOp({ kind: 'delete_node', clusterId: snapshot.cluster.id });
  await restoreClusterSnapshot(snapshot, {
    addCluster: (cluster, nodes, edges) => insertCluster(cluster, nodes, edges),
  });
  // insertCluster 建于 v74 之前，不写 node_kind / user_edited 两列 —— 补一笔，
  // 否则撤销会把问题卡还原成观点卡、把用户改过的痕迹抹掉。
  const db = await getDb();
  await execWithRetry(
    db, `UPDATE canvas_clusters SET node_kind = ?, user_edited = ? WHERE id = ?`,
    [snapshot.cluster.nodeKind ?? 'claim', snapshot.cluster.userEdited ? 1 : 0, snapshot.cluster.id],
  );
  for (const material of snapshot.materials) await insertMaterial(material);
  for (const messageId of snapshot.mergedSourceMessageIds) {
    await execWithRetry(
      db,
      `INSERT OR IGNORE INTO cluster_merged_sources (cluster_id, message_id, created_at) VALUES (?, ?, ?)`,
      [snapshot.cluster.id, messageId, snapshot.cluster.createdAt],
    );
  }
}
