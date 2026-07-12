/**
 * canvasDeleteService.ts — BEV-335 删除体系服务层
 *
 * 三个删除行为：
 * 1. deleteNodeOrphanSink — 删节点，子级沉底到岛顶层
 * 2. disbandIsland — 解散簇（岛拆顶层簇各成新岛）
 * 3. hardDeleteIsland — 彻底删除岛+全内容
 *
 * 撤销恢复函数已拆出到 canvasDeleteUndo.ts（F9）
 * deleteCluster 是硬删，需删前快照完整行数据（cluster+nodes+edges+子级原属性），
 * undo 用 insert/update 函数重建，redo 重放删除，loadScope 收尾刷新。
 */

import { isTauri } from './env';
import type { CanvasCluster, CanvasEdge, CanvasIsland, CanvasNode, CanvasScope } from './canvasService';
import {
  deleteCluster, updateClusterParent, updateClusterSortKey,
  deleteIsland, insertIsland, assignClusterToIsland,
} from './canvasService';

/** 快照：单个簇及其全部内容 + 受影响子级的原属性 + 所属岛（F3 单簇岛撤销） */
export interface ClusterSnapshot {
  cluster: CanvasCluster;
  nodes: CanvasNode[];
  edges: CanvasEdge[]; // 该簇及其节点端点的全部边（含跨簇边）
  orphanMetadata: Array<{ id: string; parentClusterId: string | null; sortKey: number | null | undefined }>;
  island?: CanvasIsland; // F3：单簇岛删除撤销时需复活岛
}

/**
 * R2 删除单个节点（cluster 行）：
 * 1. 找该 cluster 的所有直接子级 cluster（parentClusterId == clusterId）
 * 2. 先捕获孤儿的原 parent/sortKey → UPDATE 改 parent=NULL、sortKey 排到岛顶层最后
 * 3. 再硬删该 cluster（级联清理）
 * F3：删前捕获所属岛，undo 时若岛已消失则复活岛
 *
 * @returns {snapshot, orphanIds} 撤销快照 + 孤儿 id 列表（高亮用）
 */
export async function deleteNodeOrphanSink(
  clusterId: string,
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  islands?: CanvasIsland[],
): Promise<{ snapshot: ClusterSnapshot; orphanIds: string[] }> {
  if (!isTauri()) return { snapshot: { cluster: null as any, nodes: [], edges: [], orphanMetadata: [] }, orphanIds: [] };

  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster) throw new Error(`Cluster ${clusterId} not found`);

  // 1. 捕获完整快照（用于 undo），包括所属岛（F3）；F7：复用 captureClusterSnapshot
  const { clusterNodes, clusterEdges } = captureClusterSnapshot(cluster, nodes, edges);
  const snapshot: ClusterSnapshot = {
    cluster: { ...cluster },
    nodes: clusterNodes.map(n => ({ ...n })),
    edges: clusterEdges.map(e => ({ ...e })),
    orphanMetadata: [],
    island: cluster.islandId && islands ? islands.find(i => i.id === cluster.islandId) : undefined,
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
 * 2. 硬删全部 cluster（子先父后，反向迭代缩小悬空父指针窗口）
 * 3. 删岛
 * F4：删除顺序改子先父后；任何 deleteCluster 失败直接抛给 hook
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

  // 1. 找该岛的全部 cluster + 快照；F7：复用 captureClusterSnapshot
  const allClusters = collectAllClustersRecursive(islandId, clusters);
  const clusterSnapshots: ClusterSnapshot[] = [];

  for (const cluster of allClusters) {
    const { clusterNodes, clusterEdges } = captureClusterSnapshot(cluster, nodes, edges);

    clusterSnapshots.push({
      cluster: { ...cluster },
      nodes: clusterNodes.map(n => ({ ...n })),
      edges: clusterEdges.map(e => ({ ...e })),
      orphanMetadata: [], // 不需要 orphan 数据
    });
  }

  // 2. F4：硬删全部 cluster（反向迭代，子先父后，缩小悬空父指针窗口；任何失败直接抛给 hook）
  for (const cluster of allClusters.reverse()) {
    await deleteCluster(cluster.id);
  }

  // 3. 删岛（此时应该已无成员了）
  await deleteIsland(islandId);

  return { island, clusterSnapshots };
}

// 撤销恢复函数已拆出至 canvasDeleteUndo.ts（F9）：
// export { undoDeleteNodeOrphanSink, undoDisbandIsland, undoHardDeleteIsland } from './canvasDeleteUndo';

// ── 内部辅助 ────────────────────────────────────────────────────────────

/**
 * F7：快照捕获去重 —— 提取单个簇的节点/边过滤逻辑，供 deleteNodeOrphanSink/hardDeleteIsland 复用
 * @returns 该簇对应的节点和边列表
 */
function captureClusterSnapshot(
  cluster: CanvasCluster,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): { clusterNodes: CanvasNode[]; clusterEdges: CanvasEdge[] } {
  const clusterNodes = nodes.filter(n => n.clusterId === cluster.id);
  const clusterEdges = edges.filter(e =>
    (e.sourceKind === 'node' && clusterNodes.some(n => n.id === e.sourceNodeId)) ||
    (e.targetKind === 'node' && clusterNodes.some(n => n.id === e.targetNodeId)) ||
    (e.sourceKind === 'cluster' && e.sourceNodeId === cluster.id) ||
    (e.targetKind === 'cluster' && e.targetNodeId === cluster.id),
  );
  return { clusterNodes, clusterEdges };
}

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
