/**
 * canvasDeleteService.ts — BEV-335 删除体系服务层
 *
 * 三个删除行为的纯逻辑实现（聚合、调用 canvasService）：
 * 1. deleteNodeOrphanSink — 删节点，子级沉底到岛顶层
 * 2. disbandIsland — 解散簇（岛拆顶层簇各成新岛）
 * 3. hardDeleteIsland — 彻底删除岛+全内容
 *
 * 注：真正的 DB 操作仍在 canvasService 由 deleteCluster/insertIsland 等承载；
 * 本文件做逻辑编排和事务性组合。
 */

import { isTauri } from './env';
import type { CanvasCluster, CanvasIsland, CanvasScope } from './canvasService';
import { deleteCluster, insertIsland, assignClusterToIsland } from './canvasService';

/**
 * 删除单个节点（cluster 行）：
 * 1. 找该 cluster 的所有直接子级 cluster（parentClusterId == clusterId）
 * 2. 把它们的 parentClusterId 置 null
 * 3. 把它们的 sort_key 排到岛内顶层最后
 * 4. 删该 cluster（级联清理）
 *
 * @returns 受影响的孤儿 cluster id 数组（用于高亮）
 */
export async function deleteNodeOrphanSink(
  clusterId: string,
  clusters: CanvasCluster[],
): Promise<string[]> {
  if (!isTauri()) return [];

  // 1. 找直接子级和该 cluster 所属岛
  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster) return [];

  // 注：已删簇不会出现在 clusters 数组里（DB 层 is_deleted=0 过滤），所以无需检查
  const children = clusters.filter(c => c.parentClusterId === clusterId);
  const orphanIds = children.map(c => c.id);

  // 2. 更新孤儿的 parent_cluster_id 和 sort_key（沉到岛顶层最后）
  // 这一步由调用方通过 store action 完成（DB 更新由 updateCluster 承载）
  // 这里仅返回孤儿 id 列表；具体 sort_key 重排由 hook 编排

  // 3. 删被删 cluster
  await deleteCluster(clusterId);

  return orphanIds;
}

/**
 * 解散簇（island）：
 * 1. 找该岛的所有顶层 cluster
 * 2. 每个顶层 cluster 各成一个新岛
 * 3. 原岛删除
 *
 * @returns 新建的岛 id 列表
 */
export async function disbandIsland(
  scope: CanvasScope,
  islandId: string,
  clusters: CanvasCluster[],
): Promise<string[]> {
  if (!isTauri()) return [];

  // 1. 找该岛的所有顶层 cluster
  const topClusters = clusters.filter(c => c.islandId === islandId && !c.parentClusterId);

  if (topClusters.length === 0) return [];

  // 2. 为每个顶层 cluster 建新岛
  const newIslandIds: string[] = [];
  const now = Date.now();
  for (let i = 0; i < topClusters.length; i++) {
    const topCluster = topClusters[i];
    const newIsland: CanvasIsland = {
      id: crypto.randomUUID(),
      bookId: scope.kind === 'book' ? scope.id : null,
      projectId: scope.kind === 'project' ? scope.id : null,
      title: (topCluster.title?.trim() || `簇 ${i + 1}`),
      titleLocked: false,
      positionX: 0,
      positionY: 0,
      positionLocked: false,
      createdAt: now + i,
    };
    await insertIsland(newIsland);
    // 该顶层 cluster 及其整个子树改 island_id
    await updateClusterAndChildrenIslandId(topCluster.id, newIsland.id, clusters);
    newIslandIds.push(newIsland.id);
  }

  // 3. 原岛删除（此时应该已无成员了）
  // 由 deleteCluster 的空岛回收逻辑处理

  return newIslandIds;
}

/**
 * 彻底删除岛及全部节点：
 * 1. 找该岛的所有 cluster
 * 2. 递归删除全部 cluster
 * 3. 岛随之删除
 *
 * @returns 被删 cluster 数量
 */
export async function hardDeleteIsland(
  islandId: string,
  clusters: CanvasCluster[],
): Promise<number> {
  if (!isTauri()) return 0;

  // 1. 找该岛的全部 cluster
  const allClusters = clusters.filter(c => c.islandId === islandId);

  // 2. 逐一删除
  for (const cluster of allClusters) {
    try {
      await deleteCluster(cluster.id);
    } catch (e) {
      console.warn(`[canvas] 删除簇 ${cluster.id} 失败，继续:`, e);
    }
  }

  return allClusters.length;
}

/**
 * 内部辅助：递归给 cluster 及其全部后代改 island_id
 */
async function updateClusterAndChildrenIslandId(
  clusterId: string,
  islandId: string,
  clusters: CanvasCluster[],
): Promise<void> {
  // 该 cluster
  await assignClusterToIsland(clusterId, islandId);

  // 直接子级递归
  const children = clusters.filter(c => c.parentClusterId === clusterId);
  for (const child of children) {
    await updateClusterAndChildrenIslandId(child.id, islandId, clusters);
  }
}
