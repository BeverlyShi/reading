/**
 * canvasDragApplyPlan.ts — 卡片拖动落子计划生成（纯逻辑、可单测）
 *
 * 输入：落点判定结果（DropTarget）+ 簇数据
 * 输出：执行计划（reparent、reassign island、sortKey 调整等），由 store action 执行
 *
 * 全部变换逻辑在此，无副作用、无数据库写入。
 */

import type { CanvasCluster } from '@/services/canvasService';
import type { DropTarget } from './canvasDragResolve';

/**
 * 拖动落子执行计划。
 */
export interface DropPlan {
  /** 重新指定父簇 */
  reparent: Array<{ clusterId: string; parentClusterId: string | null }>;
  /** 跨岛时重新指定岛 */
  reassignIsland: Array<{ clusterId: string; islandId: string | null }>;
  /** 调整排序键 */
  sortKeys: Array<{ clusterId: string; sortKey: number }>;
  /** 源是单簇岛且落进别的簇时删源岛 */
  deleteSourceIslandId: string | null;
  /** 游离卡落空白时的移动目标位置 */
  moveIslandTo: { islandId: string; x: number; y: number } | null;
  /** 岛内普通簇拖出岛盒子 → 弹出成独立岛（落点坐标）。执行侧据此建新岛并把源簇挂过去；
   *  子树自动跟随（后代 parentClusterId 不变）。撤销/源岛清空重建等落在 store action。 */
  ejectToNewIsland?: { clusterId: string; x: number; y: number } | null;
  /** 落为子级且目标簇处于折叠态时自动展开（原型行为：卡不许「消失」进折叠子树） */
  expandClusterId?: string | null;
}

/**
 * orderKey = sortKey ?? createdAt（与 canvasTree.ts:69 同口径）。
 */
function orderKeyOf(c: CanvasCluster): number {
  return c.sortKey != null ? c.sortKey : c.createdAt;
}

/**
 * 计算两个 orderKey 的中值。
 * 若兄弟是按 orderKey 升序排列的，插在 prevKey 和 nextKey 之间。
 *
 * 特殊情况：
 * - 插最前（无前驱）：前驱 key = 0（或负数）
 * - 插最后（无后继）：后继 key = prevKey + 1
 */
function midpointKey(prevKey: number, nextKey: number): number {
  if (!Number.isFinite(prevKey) || !Number.isFinite(nextKey)) {
    return prevKey + 1;
  }
  return (prevKey + nextKey) / 2;
}

/**
 * 递归收集子树中的全部簇 id（包括自身）。
 */
function collectSubtreeIds(clusterId: string, clusters: CanvasCluster[]): Set<string> {
  const result = new Set<string>();
  const queue = [clusterId];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    result.add(id);

    const children = clusters.filter(c => c.parentClusterId === id);
    queue.push(...children.map(c => c.id));
  }

  return result;
}

/**
 * 生成落子计划。
 *
 * @param target 落点判定结果
 * @param clusters 全部簇数组（用于计算 orderKey、求邻居等）
 * @param srcClusterId 拖动源簇 id
 * @param srcIslandId 拖动源所属岛 id（游离卡用）
 * @param srcIsSoloIsland 是否游离卡
 * @param dropPos 游离卡落空白时的目标坐标（仅 kind='blank' 时使用）
 * @returns 执行计划，或 null 表示无法执行（输入非法）
 */
export function buildDropPlan(
  target: DropTarget,
  clusters: CanvasCluster[],
  srcClusterId: string,
  srcIslandId?: string,
  srcIsSoloIsland?: boolean,
  dropPos?: { x: number; y: number },
): DropPlan | null {
  const plan: DropPlan = {
    reparent: [],
    reassignIsland: [],
    sortKeys: [],
    deleteSourceIslandId: null,
    moveIslandTo: null,
  };

  // 防御性检查
  if (!srcClusterId || typeof srcClusterId !== 'string') {
    return null;
  }

  const srcCluster = clusters.find(c => c.id === srcClusterId);
  if (!srcCluster) {
    return null;
  }

  // 收集拖动源子树
  const subtreeIds = collectSubtreeIds(srcClusterId, clusters);

  switch (target.kind) {
    case 'child': {
      const targetCluster = clusters.find(c => c.id === target.targetClusterId);
      if (!targetCluster) return null;

      // 仅源簇重设父簇为目标簇（后代不变，树挂在根上自动跟随）
      plan.reparent.push({ clusterId: srcClusterId, parentClusterId: target.targetClusterId });

      // 目标折叠时自动展开，否则落进去的卡直接不可见
      if (targetCluster.collapsed) {
        plan.expandClusterId = target.targetClusterId;
      }

      // 岛归属铁律：island_id 只有顶层簇持有——成为子级后源簇 island_id 一律清空（同岛/跨岛皆然），
      // 后代残留 island_id（历史双重身份）顺手治愈。原实现同岛跳过+跨岛盖目标岛，两条路都会制造
      // 「既是子簇又是某岛顶层」的双重身份 → 幽灵跨岛树枝边（存量由 v49 迁移洗净）。
      if (srcCluster.islandId != null) {
        plan.reassignIsland.push({ clusterId: srcClusterId, islandId: null });
      }
      for (const id of subtreeIds) {
        if (id === srcClusterId) continue;
        const desc = clusters.find(c => c.id === id);
        if (desc?.islandId != null) plan.reassignIsland.push({ clusterId: id, islandId: null });
      }
      // 源是单簇岛且落进别的簇 → 删源岛
      if (srcIsSoloIsland && srcIslandId) {
        plan.deleteSourceIslandId = srcIslandId;
      }

      // 新 sortKey：目标现有子级最大 orderKey + 1（排除源簇自己）
      const targetChildren = clusters.filter(c => c.parentClusterId === target.targetClusterId && c.id !== srcClusterId);
      let maxChildKey = 0;
      for (const child of targetChildren) {
        const key = orderKeyOf(child);
        if (Number.isFinite(key)) maxChildKey = Math.max(maxChildKey, key);
      }
      const newSortKey = maxChildKey + 1;
      if (Number.isFinite(newSortKey)) {
        plan.sortKeys.push({ clusterId: srcClusterId, sortKey: newSortKey });
      }

      break;
    }

    case 'insert': {
      const targetCluster = clusters.find(c => c.id === target.targetClusterId);
      if (!targetCluster) return null;

      // 仅源簇重设父簇为目标的父簇（与目标兄弟）
      plan.reparent.push({ clusterId: srcClusterId, parentClusterId: targetCluster.parentClusterId });

      // 岛归属铁律（同 child 分支注释）：与目标同父——父为 null（顶层兄弟）时才随目标岛，否则清空
      const newIslandId = targetCluster.parentClusterId == null ? (targetCluster.islandId ?? null) : null;
      if ((srcCluster.islandId ?? null) !== newIslandId) {
        plan.reassignIsland.push({ clusterId: srcClusterId, islandId: newIslandId });
      }
      for (const id of subtreeIds) {
        if (id === srcClusterId) continue;
        const desc = clusters.find(c => c.id === id);
        if (desc?.islandId != null) plan.reassignIsland.push({ clusterId: id, islandId: null });
      }
      if (srcIsSoloIsland && srcIslandId && srcIslandId !== newIslandId) {
        plan.deleteSourceIslandId = srcIslandId;
      }

      // 计算新 sortKey（中值法）
      const targetParentId = targetCluster.parentClusterId;
      const siblings = clusters.filter(c => c.parentClusterId === targetParentId && c.id !== srcClusterId);
      const sortedSiblings = [...siblings].sort((a, b) => orderKeyOf(a) - orderKeyOf(b));
      const targetIdx = sortedSiblings.findIndex(c => c.id === target.targetClusterId);

      let newSortKey: number;
      if (target.position === 'before') {
        if (targetIdx === 0) {
          // 插最前：取首个兄弟 orderKey - 1（避免与 0 撞键）
          const firstKey = orderKeyOf(sortedSiblings[0]);
          newSortKey = firstKey - 1;
        } else {
          // 插在前驱和目标之间
          const prevKey = orderKeyOf(sortedSiblings[targetIdx - 1]);
          const currKey = orderKeyOf(sortedSiblings[targetIdx]);
          newSortKey = midpointKey(prevKey, currKey);
        }
      } else {
        // after
        if (targetIdx === sortedSiblings.length - 1) {
          // 插最后：末位 orderKey + 1
          const maxKey = orderKeyOf(sortedSiblings[sortedSiblings.length - 1]);
          newSortKey = maxKey + 1;
        } else {
          // 插在目标和后继之间
          const currKey = orderKeyOf(sortedSiblings[targetIdx]);
          const nextKey = orderKeyOf(sortedSiblings[targetIdx + 1]);
          newSortKey = midpointKey(currKey, nextKey);
        }
      }

      if (Number.isFinite(newSortKey)) {
        plan.sortKeys.push({ clusterId: srcClusterId, sortKey: newSortKey });
      }

      break;
    }

    case 'promote': {
      const targetIsland = target.targetIslandId;

      // 仅源簇重设父簇为 null（顶层）
      plan.reparent.push({ clusterId: srcClusterId, parentClusterId: null });

      // 岛归属铁律（同 child 分支注释）：提为顶层——源簇挂目标岛，后代恒不持岛（残留顺手治愈）
      if ((srcCluster.islandId ?? null) !== targetIsland) {
        plan.reassignIsland.push({ clusterId: srcClusterId, islandId: targetIsland });
      }
      for (const id of subtreeIds) {
        if (id === srcClusterId) continue;
        const desc = clusters.find(c => c.id === id);
        if (desc?.islandId != null) plan.reassignIsland.push({ clusterId: id, islandId: null });
      }
      if (srcIsSoloIsland && srcIslandId && srcIslandId !== targetIsland) {
        plan.deleteSourceIslandId = srcIslandId;
      }

      // 新 sortKey：岛内顶层（parentClusterId=null）最大 orderKey + 1（排除源簇自己）
      const topLevel = clusters.filter(c => c.parentClusterId === null && c.islandId === targetIsland && c.id !== srcClusterId);
      let maxTopKey = 0;
      for (const c of topLevel) {
        const key = orderKeyOf(c);
        if (Number.isFinite(key)) maxTopKey = Math.max(maxTopKey, key);
      }
      const newSortKey = maxTopKey + 1;
      if (Number.isFinite(newSortKey)) {
        plan.sortKeys.push({ clusterId: srcClusterId, sortKey: newSortKey });
      }

      break;
    }

    case 'blank': {
      // 游离卡移动
      if (dropPos && Number.isFinite(dropPos.x) && Number.isFinite(dropPos.y)) {
        plan.moveIslandTo = { islandId: srcIslandId || '', x: dropPos.x, y: dropPos.y };
      }
      break;
    }

    case 'eject': {
      // 岛内普通簇拖出岛盒子 → 弹出成独立岛。仅带落点坐标，建岛/挂簇/快照撤销全在 store action。
      // 落点非法则放弃（返回 null，调用方 isPlanValid 之外的兜底）。
      if (!dropPos || !Number.isFinite(dropPos.x) || !Number.isFinite(dropPos.y)) {
        return null;
      }
      plan.ejectToNewIsland = { clusterId: srcClusterId, x: dropPos.x, y: dropPos.y };
      break;
    }

    case 'forbidden':
    case 'none':
      // 无操作
      return plan;
  }

  return plan;
}

/**
 * 验证计划合法性（防御性检查）。
 * 返回 true = 可执行，false = 合法性错误。
 */
export function isPlanValid(plan: DropPlan): boolean {
  // 简单验证：所有数值字段都是 finite，字符串字段非空
  for (const item of plan.reparent) {
    if (!item.clusterId || typeof item.clusterId !== 'string') return false;
  }
  for (const item of plan.reassignIsland) {
    if (!item.clusterId || typeof item.clusterId !== 'string') return false;
  }
  for (const item of plan.sortKeys) {
    if (!Number.isFinite(item.sortKey)) return false;
  }
  if (plan.moveIslandTo) {
    if (!plan.moveIslandTo.islandId || typeof plan.moveIslandTo.islandId !== 'string') return false;
    if (!Number.isFinite(plan.moveIslandTo.x) || !Number.isFinite(plan.moveIslandTo.y)) {
      return false;
    }
  }
  if (plan.ejectToNewIsland) {
    if (!plan.ejectToNewIsland.clusterId || typeof plan.ejectToNewIsland.clusterId !== 'string') return false;
    if (!Number.isFinite(plan.ejectToNewIsland.x) || !Number.isFinite(plan.ejectToNewIsland.y)) {
      return false;
    }
  }
  return true;
}
