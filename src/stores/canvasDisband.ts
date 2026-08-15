/**
 * canvasDisband.ts — 簇解散纯逻辑（零 React 依赖，可单测）
 *
 * 处理「解散岛」功能：全层级拍平簇→散落为单簇岛。
 * 包含：树序遍历、散落坐标生成、快照构建、恢复计划生成。
 */

import { clusterOrder } from '@/services/canvas/order';
import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';

/**
 * 树序遍历：对岛内所有簇进行深度优先遍历，返回拍平顺序（顶层按 sort_key，子级递归）。
 * 用于解散时保持层级的"流水序"（深度优先 pre-order）。
 * 排序用共享比较器（sortKey 缺失回退 createdAt），与画布渲染序同口径。
 */
export function orderIslandClusters(
  clusters: CanvasCluster[],
  islandId: string,
  parentId: string | null = null,
): CanvasCluster[] {
  const result: CanvasCluster[] = [];
  const matching = clusters.filter(c => c.islandId === islandId && c.parentClusterId === parentId)
    .sort(clusterOrder);

  for (const cluster of matching) {
    result.push(cluster);
    // 递归添加子簇
    const children = orderIslandClusters(clusters, islandId, cluster.id);
    result.push(...children);
  }

  return result;
}

/**
 * 生成散落位置（两列网格）。
 * baseX/baseY 先校验 isFinite，非法回退 0。
 * 两列并排，列宽 420px，行高 180px，先填左列再右列。
 * 产出的所有坐标再做二次校验确保 finite。
 */
export function buildScatterPositions(baseX: number, baseY: number, count: number): Array<{ x: number; y: number }> {
  const validBaseX = Number.isFinite(baseX) ? baseX : 0;
  const validBaseY = Number.isFinite(baseY) ? baseY : 0;

  const COL_WIDTH = 420;
  const ROW_HEIGHT = 180;
  const result: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < count; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = validBaseX + col * COL_WIDTH;
    const y = validBaseY + row * ROW_HEIGHT;

    // 二次校验确保坐标 finite
    result.push({
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
    });
  }

  return result;
}

/**
 * 简化的 CanvasCluster 状态快照（仅保留解散后需要恢复的字段）。
 */
export interface ClusterState {
  id: string;
  islandId: string | null;
  parentClusterId: string | null;
  sortKey?: number | null;
  collapsed: boolean;
}

/**
 * 简化的 CanvasIsland 快照。
 */
export interface IslandSnapshot {
  island: CanvasIsland;
  clusterStates: ClusterState[];
}

/**
 * 构建解散快照：捕获当前岛及其全部簇的状态（用于撤销）。
 */
export function buildDisbandSnapshot(island: CanvasIsland, clusters: CanvasCluster[]): IslandSnapshot {
  // 获取该岛的全部簇（含嵌套的子簇）
  const islandClusters = clusters.filter(c => c.islandId === island.id);

  const clusterStates: ClusterState[] = islandClusters.map(c => ({
    id: c.id,
    islandId: c.islandId,
    parentClusterId: c.parentClusterId,
    sortKey: c.sortKey,
    collapsed: c.collapsed ?? false,
  }));

  return {
    island: { ...island },
    clusterStates,
  };
}

/**
 * 恢复计划：检查快照中哪些簇在当前系统中仍然存在。
 * 返回 { restorable (可恢复的 cluster id), skippedIds (已消失的) }。
 * 用于撤销时部分恢复——丢失的簇不强制恢复，防止 data inconsistency。
 */
export interface RestorePlan {
  restorable: ClusterState[];
  skippedIds: Set<string>;
}

export function planRestore(snapshot: IslandSnapshot, currentClusters: CanvasCluster[]): RestorePlan {
  const currentIds = new Set(currentClusters.map(c => c.id));
  const restorable: ClusterState[] = [];
  const skippedIds = new Set<string>();

  for (const state of snapshot.clusterStates) {
    if (currentIds.has(state.id)) {
      restorable.push(state);
    } else {
      skippedIds.add(state.id);
    }
  }

  return { restorable, skippedIds };
}
