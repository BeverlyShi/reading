/**
 * canvasEject.ts — 节点弹出成独立岛的纯逻辑（零 React 依赖，可单测）
 *
 * 处理「拖出岛盒子 → 弹出成独立岛」：只动被拖簇本身（后代 parentClusterId 不变 → 整棵子树自动跟随），
 * 被拖簇成为新岛顶层。快照记录被拖簇原 {islandId, parentClusterId, sortKey} 与源岛整行
 * （源岛可能因被拖簇是其唯一顶层而清空、随后被回收，撤销时需原样重建）。
 */

import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';

/**
 * 弹出撤销快照：被拖簇原挂载状态 + 源岛整行 + 新建岛 id。
 */
export interface EjectSnapshot {
  clusterId: string;
  /** 原 island_id（仅岛内顶层簇非空；嵌套子簇为 null） */
  prevIslandId: string | null;
  /** 原父簇（仅嵌套子簇非空；顶层簇为 null） */
  prevParentClusterId: string | null;
  prevSortKey: number | null;
  /** 源岛整行：撤销时若源岛已被空岛回收，据此原样重建（仅顶层簇场景需要） */
  sourceIsland: CanvasIsland | null;
  /** 弹出新建的岛 id：撤销时删除（其成员簇 island_id 随之解绑） */
  newIslandId: string;
}

/**
 * 递归收集子树中的全部簇 id（包括自身）。与 canvasDragApplyPlan.collectSubtreeIds 同口径。
 */
export function collectSubtreeIds(clusterId: string, clusters: CanvasCluster[]): Set<string> {
  const result = new Set<string>();
  const queue = [clusterId];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    result.add(id);
    for (const child of clusters.filter(c => c.parentClusterId === id)) {
      queue.push(child.id);
    }
  }

  return result;
}

/**
 * 构建弹出快照。从写库前的 cluster 快照读原挂载态，故必须在任何落库前用未改动的 cluster 调用。
 */
export function buildEjectSnapshot(
  cluster: CanvasCluster,
  islands: CanvasIsland[],
  newIslandId: string,
): EjectSnapshot {
  const prevIslandId = cluster.islandId ?? null;
  const sourceIsland = prevIslandId ? (islands.find(i => i.id === prevIslandId) ?? null) : null;
  return {
    clusterId: cluster.id,
    prevIslandId,
    prevParentClusterId: cluster.parentClusterId,
    prevSortKey: cluster.sortKey ?? null,
    sourceIsland: sourceIsland ? { ...sourceIsland } : null,
    newIslandId,
  };
}
