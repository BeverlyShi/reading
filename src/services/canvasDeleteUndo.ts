/**
 * canvasDeleteUndo.ts — F9 撤销恢复函数拆分（从 canvasDeleteService 拆出）
 *
 * 撤销策略集中：undoDeleteNodeOrphanSink、undoDisbandIsland、undoHardDeleteIsland
 * 均为硬删后的恢复操作，deleteCluster 是硬删，需删前快照完整行数据，undo 用 insert/update 函数重建。
 */

import { isTauri } from './env';
import type { CanvasIsland } from './canvasService';
import {
  insertCluster, insertIsland, assignClusterToIsland,
  updateClusterParent, updateClusterSortKey, deleteIsland,
} from './canvasService';
import type { ClusterSnapshot } from './canvasDeleteService';

/**
 * 撤销删节点：重建被删 cluster + nodes + edges，恢复孤儿 parent/sortKey（F2 修复）
 * F3：单簇岛被删除后，若岛已消失则先复活岛再重建簇
 */
export async function undoDeleteNodeOrphanSink(snapshot: ClusterSnapshot, islands?: CanvasIsland[]): Promise<void> {
  if (!isTauri()) return;

  // F3：检查所属岛是否还存在，不存在则先复活岛（避免孤儿簇）
  if (snapshot.island && snapshot.cluster.islandId) {
    const islandExists = islands?.some(i => i.id === snapshot.cluster.islandId);
    if (!islandExists) {
      await insertIsland(snapshot.island);
    }
  }

  // 1. 重建 cluster + nodes + edges（insertCluster 一次性搞定）
  await insertCluster(snapshot.cluster, snapshot.nodes, snapshot.edges);

  // F2 修复：恢复被删簇的 sortKey（insertCluster 不含此列）
  if (snapshot.cluster.sortKey !== null && snapshot.cluster.sortKey !== undefined) {
    await updateClusterSortKey(snapshot.cluster.id, snapshot.cluster.sortKey);
  }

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
  clusterIslandIdBackup: Array<{ id: string; islandId: string | null; parentClusterId: string | null; sortKey: number | null | undefined }>,
  newIslandIds: string[] = [],
): Promise<void> {
  if (!isTauri()) return;

  // 1. 恢复原岛（先于复原归属，保证原岛存在）
  await insertIsland(origIsland);

  // 2. 逐项复原所有簇的 islandId、parentClusterId、sortKey
  for (const backup of clusterIslandIdBackup) {
    if (backup.islandId) {
      await assignClusterToIsland(backup.id, backup.islandId);
    }
    if (backup.parentClusterId) {
      await updateClusterParent(backup.id, backup.parentClusterId);
    }
    if (backup.sortKey !== undefined && backup.sortKey !== null) {
      await updateClusterSortKey(backup.id, backup.sortKey);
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
 * 撤销彻底删除岛：重建所有 cluster + nodes + edges，恢复岛（F2 修复）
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
    // F2 修复：恢复被删簇的 sortKey（insertCluster 不含此列）
    if (snapshot.cluster.sortKey !== null && snapshot.cluster.sortKey !== undefined) {
      await updateClusterSortKey(snapshot.cluster.id, snapshot.cluster.sortKey);
    }
  }

  // 3. 刷新（调用方负责）
}
