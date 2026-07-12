/**
 * canvasDeleteService.ts — BEV-335 删除体系服务层
 *
 * 三个删除行为（含硬删数据恢复）：
 * 1. deleteNodeOrphanSink — 删节点，子级沉底到岛顶层
 * 2. disbandIsland — 解散簇（岛拆顶层簇各成新岛）
 * 3. hardDeleteIsland — 彻底删除岛+全内容
 *
 * 撤销策略（硬删前捕获）：deleteCluster 是硬删，需删前快照完整行数据（cluster+nodes+edges+子级原属性），
 * undo 用 insert/update 函数重建，redo 重放删除，loadScope 收尾刷新。
 */

import { isTauri } from './env';
import type { CanvasCluster, CanvasEdge, CanvasIsland, CanvasNode, CanvasScope } from './canvasService';
import {
  deleteCluster, insertCluster, updateClusterParent, updateClusterSortKey,
  deleteIsland, insertIsland, assignClusterToIsland,
} from './canvasService';

/** 快照：单个簇及其全部内容 + 受影响子级的原属性 */
export interface ClusterSnapshot {
  cluster: CanvasCluster;
  nodes: CanvasNode[];
  edges: CanvasEdge[]; // 该簇及其节点端点的全部边（含跨簇边）
  orphanMetadata: Array<{ id: string; parentClusterId: string | null; sortKey: number | null | undefined }>;
}

/**
 * R2 删除单个节点（cluster 行）：
 * 1. 找该 cluster 的所有直接子级 cluster（parentClusterId == clusterId）
 * 2. 先捕获孤儿的原 parent/sortKey → UPDATE 改 parent=NULL、sortKey 排到岛顶层最后
 * 3. 再硬删该 cluster（级联清理）
 *
 * @returns {snapshot, orphanIds} 撤销快照 + 孤儿 id 列表（高亮用）
 */
export async function deleteNodeOrphanSink(
  clusterId: string,
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): Promise<{ snapshot: ClusterSnapshot; orphanIds: string[] }> {
  if (!isTauri()) return { snapshot: { cluster: null as any, nodes: [], edges: [], orphanMetadata: [] }, orphanIds: [] };

  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster) throw new Error(`Cluster ${clusterId} not found`);

  // 1. 捕获完整快照（用于 undo）
  const clusterNodes = nodes.filter(n => n.clusterId === clusterId);
  const clusterEdges = edges.filter(e =>
    (e.sourceKind === 'node' && clusterNodes.some(n => n.id === e.sourceNodeId)) ||
    (e.targetKind === 'node' && clusterNodes.some(n => n.id === e.targetNodeId)) ||
    (e.sourceKind === 'cluster' && e.sourceNodeId === clusterId) ||
    (e.targetKind === 'cluster' && e.targetNodeId === clusterId),
  );
  const snapshot: ClusterSnapshot = {
    cluster: { ...cluster },
    nodes: clusterNodes.map(n => ({ ...n })),
    edges: clusterEdges.map(e => ({ ...e })),
    orphanMetadata: [],
  };

  // 2. 找直接子级，捕获原值并 UPDATE parent/sortKey
  const children = clusters.filter(c => c.parentClusterId === clusterId);
  const orphanIds = children.map(c => c.id);

  // 捕获孤儿原属性
  snapshot.orphanMetadata = children.map(c => ({
    id: c.id,
    parentClusterId: c.parentClusterId,
    sortKey: c.sortKey,
  }));

  // UPDATE 孤儿：parent=NULL、sortKey 排到岛顶层最后
  if (orphanIds.length > 0 && cluster.islandId) {
    const topLevelInIsland = clusters.filter(c => c.islandId === cluster.islandId && !c.parentClusterId);
    const maxSortKey = Math.max(...topLevelInIsland.map(c => (typeof c.sortKey === 'number' ? c.sortKey : 0)), 1000);

    for (let i = 0; i < orphanIds.length; i++) {
      const newSortKey = maxSortKey + (i + 1) * 100;
      await updateClusterParent(orphanIds[i], null);
      await updateClusterSortKey(orphanIds[i], newSortKey);
    }
  }

  // 3. 硬删该 cluster
  await deleteCluster(clusterId);

  return { snapshot, orphanIds };
}

/**
 * R3 解散簇（island）：
 * 1. 找该岛的所有顶层 cluster
 * 2. 每个顶层 cluster 及其子树各成一个新岛（位置暂 0,0，待 packIslands 落位）
 * 3. 原岛删除
 *
 * @returns {newIslands, origSnapshot, clusterIslandIdBackup} 新建岛列表 + 原岛撤销快照 + 簇 islandId 备份
 */
export async function disbandIsland(
  scope: CanvasScope,
  islandId: string,
  origIsland: CanvasIsland,
  clusters: CanvasCluster[],
): Promise<{ newIslands: CanvasIsland[]; origSnapshot: CanvasIsland; clusterIslandIdBackup: Array<{ id: string; islandId: string | null }> }> {
  if (!isTauri()) return { newIslands: [], origSnapshot: origIsland, clusterIslandIdBackup: [] };

  // 1. 找该岛的所有顶层 cluster
  const topClusters = clusters.filter(c => c.islandId === islandId && !c.parentClusterId);
  if (topClusters.length === 0) return { newIslands: [], origSnapshot: origIsland, clusterIslandIdBackup: [] };

  // 备份所有簇的 islandId（用于 undo）
  const allClustersInIsland = collectAllClustersRecursive(islandId, clusters);
  const clusterIslandIdBackup = allClustersInIsland.map(c => ({ id: c.id, islandId: c.islandId }));

  // 2. 为每个顶层 cluster 建新岛
  const newIslands: CanvasIsland[] = [];
  const now = Date.now();
  for (let i = 0; i < topClusters.length; i++) {
    const topCluster = topClusters[i];
    const newIsland: CanvasIsland = {
      id: crypto.randomUUID(),
      bookId: scope.kind === 'book' ? scope.id : null,
      projectId: scope.kind === 'project' ? scope.id : null,
      title: (topCluster.title?.trim() || `簇 ${i + 1}`),
      titleLocked: false,
      positionX: 0, // 待 packIslands 重排
      positionY: 0,
      positionLocked: false,
      createdAt: now + i,
    };
    await insertIsland(newIsland);

    // 该顶层 cluster 及其整个子树改 island_id
    await updateClusterAndChildrenIslandId(topCluster.id, newIsland.id, clusters);
    newIslands.push(newIsland);
  }

  // 3. 删原岛
  await deleteIsland(islandId);

  return {
    newIslands,
    origSnapshot: origIsland,
    clusterIslandIdBackup,
  };
}

/**
 * R4 彻底删除岛及全部节点：
 * 1. 快照该岛的全部 cluster + nodes + edges
 * 2. 硬删全部 cluster（级联删 nodes/edges）
 * 3. 删岛
 *
 * @returns 快照（用于 undo）
 */
export async function hardDeleteIsland(
  islandId: string,
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  island: CanvasIsland,
): Promise<{ island: CanvasIsland; clusterSnapshots: ClusterSnapshot[] }> {
  if (!isTauri()) return { island, clusterSnapshots: [] };

  // 1. 找该岛的全部 cluster + 快照
  const allClusters = collectAllClustersRecursive(islandId, clusters);
  const clusterSnapshots: ClusterSnapshot[] = [];

  for (const cluster of allClusters) {
    const clusterNodes = nodes.filter(n => n.clusterId === cluster.id);
    const clusterEdges = edges.filter(e =>
      (e.sourceKind === 'node' && clusterNodes.some(n => n.id === e.sourceNodeId)) ||
      (e.targetKind === 'node' && clusterNodes.some(n => n.id === e.targetNodeId)) ||
      (e.sourceKind === 'cluster' && e.sourceNodeId === cluster.id) ||
      (e.targetKind === 'cluster' && e.targetNodeId === cluster.id),
    );

    clusterSnapshots.push({
      cluster: { ...cluster },
      nodes: clusterNodes.map(n => ({ ...n })),
      edges: clusterEdges.map(e => ({ ...e })),
      orphanMetadata: [], // 不需要 orphan 数据
    });
  }

  // 2. 硬删全部 cluster（deleteCluster 级联删 nodes/edges）
  for (const cluster of allClusters) {
    try {
      await deleteCluster(cluster.id);
    } catch (e) {
      console.warn(`[canvas] 删除簇 ${cluster.id} 失败，继续:`, e);
    }
  }

  // 3. 删岛（此时应该已无成员了）
  await deleteIsland(islandId);

  return { island, clusterSnapshots };
}

// ── 撤销恢复函数 ────────────────────────────────────────────────────────

/**
 * 撤销删节点：重建被删 cluster + nodes + edges，恢复孤儿 parent/sortKey
 */
export async function undoDeleteNodeOrphanSink(snapshot: ClusterSnapshot): Promise<void> {
  if (!isTauri()) return;

  // 1. 重建 cluster + nodes + edges（insertCluster 一次性搞定）
  await insertCluster(snapshot.cluster, snapshot.nodes, snapshot.edges);

  // 2. 恢复孤儿的 parent_cluster_id 和 sort_key
  for (const orphan of snapshot.orphanMetadata) {
    await updateClusterParent(orphan.id, snapshot.cluster.id);
    if (orphan.sortKey !== null && orphan.sortKey !== undefined) {
      await updateClusterSortKey(orphan.id, orphan.sortKey);
    }
  }

  // 3. 刷新（调用方负责）
}

/**
 * 撤销解散岛：删新岛，恢复原岛，复原簇 islandId（BEV-335 T2 改造）
 * @param newIslandIds 解散时生成的新岛 id，需逐个删除
 */
export async function undoDisbandIsland(
  origIsland: CanvasIsland,
  clusterIslandIdBackup: Array<{ id: string; islandId: string | null }>,
  newIslandIds: string[] = [],
): Promise<void> {
  if (!isTauri()) return;

  // 1. 恢复原岛（先于复原归属，保证原岛存在）
  await insertIsland(origIsland);

  // 2. 复原所有簇的 islandId（恢复归属到原岛）
  for (const backup of clusterIslandIdBackup) {
    if (backup.islandId) {
      await assignClusterToIsland(backup.id, backup.islandId);
    }
  }

  // 3. 删除解散时生成的新岛（显式清理，避免幽灵岛）
  for (const newIslandId of newIslandIds) {
    try {
      await deleteIsland(newIslandId);
    } catch (e) {
      console.warn(`[canvas] 删新岛 ${newIslandId} 失败，继续:`, e);
    }
  }

  // 4. 刷新（调用方负责）
}

/**
 * 撤销彻底删除岛：重建所有 cluster + nodes + edges，恢复岛
 */
export async function undoHardDeleteIsland(
  island: CanvasIsland,
  clusterSnapshots: ClusterSnapshot[],
): Promise<void> {
  if (!isTauri()) return;

  // 1. 恢复岛
  await insertIsland(island);

  // 2. 按原顺序重建 clusters（保持树结构）
  for (const snapshot of clusterSnapshots) {
    await insertCluster(snapshot.cluster, snapshot.nodes, snapshot.edges);
  }

  // 3. 刷新（调用方负责）
}

// ── 内部辅助 ────────────────────────────────────────────────────────────

/** 递归收集岛内全部簇（包括子树） */
function collectAllClustersRecursive(islandId: string, clusters: CanvasCluster[]): CanvasCluster[] {
  const result: CanvasCluster[] = [];
  const topLevel = clusters.filter(c => c.islandId === islandId && !c.parentClusterId);

  for (const top of topLevel) {
    collectClusterAndChildren(top.id, clusters, result);
  }

  return result;
}

/** 递归收集单个簇及其全部子树 */
function collectClusterAndChildren(clusterId: string, clusters: CanvasCluster[], result: CanvasCluster[]): void {
  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster) return;

  result.push(cluster);

  const children = clusters.filter(c => c.parentClusterId === clusterId);
  for (const child of children) {
    collectClusterAndChildren(child.id, clusters, result);
  }
}

/** 递归给 cluster 及其全部后代改 island_id */
async function updateClusterAndChildrenIslandId(
  clusterId: string,
  islandId: string,
  clusters: CanvasCluster[],
): Promise<void> {
  await assignClusterToIsland(clusterId, islandId);

  const children = clusters.filter(c => c.parentClusterId === clusterId);
  for (const child of children) {
    await updateClusterAndChildrenIslandId(child.id, islandId, clusters);
  }
}
