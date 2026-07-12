/**
 * canvasDragLogic.ts — 拖动的纯逻辑函数（无 React 依赖）
 *
 * 职责：
 * - 防循环检测、三区判定、坐标计算、后代收集
 */

import type { CanvasCluster } from '@/services/canvasService';

/**
 * Y3：三区阈值常量（卡片相对 Y 位置）
 * - 0~0.28：insert-before（上边缘）
 * - 0.28~0.72：become-child（中段）
 * - 0.72~1.0：insert-after（下边缘）
 */
export const ZONE_TOP = 0.28;
export const ZONE_CHILD = 0.72;
export const ZONE_BOTTOM = 1.0;

/**
 * 获取簇的所有后代 id（递归）
 */
export function getDescendantIds(
  clusterId: string,
  clusterById: Map<string, CanvasCluster>,
): string[] {
  const descendants: string[] = [];
  const children = Array.from(clusterById.values()).filter(
    c => c.parentClusterId === clusterId,
  );
  for (const child of children) {
    descendants.push(child.id);
    descendants.push(...getDescendantIds(child.id, clusterById));
  }
  return descendants;
}

/**
 * 根据 DOM 元素找到最近的带 data-cluster-id 的祖先
 */
export function findClusterIdFromElement(el: HTMLElement | null): string | null {
  let curr = el;
  while (curr && curr !== document.body) {
    const clusterId = curr.getAttribute('data-cluster-id');
    if (clusterId) return clusterId;
    curr = curr.parentElement;
  }
  return null;
}

/**
 * 根据 DOM 元素找到最近的带 data-island-id 的祖先（岛区域）
 */
export function findIslandIdFromElement(el: HTMLElement | null): string | null {
  let curr = el;
  while (curr && curr !== document.body) {
    const islandId = curr.getAttribute('data-island-id');
    if (islandId) return islandId;
    curr = curr.parentElement;
  }
  return null;
}

/**
 * 计算鼠标在元素上的相对位置（0~1）
 */
export function getRelativeYInElement(el: HTMLElement, screenY: number): number {
  const rect = el.getBoundingClientRect();
  return (screenY - rect.top) / rect.height;
}

/**
 * 插入线坐标类型
 */
export interface InsertLineCoords {
  x1: number; y1: number; x2: number; y2: number;
}

/**
 * 计算插入线坐标
 */
export function calculateInsertLineCoords(
  targetElement: HTMLElement | null,
  position: 'insert-before' | 'insert-after',
): InsertLineCoords | null {
  if (!targetElement) return null;

  const rect = targetElement.getBoundingClientRect();
  const y = position === 'insert-before' ? rect.top : rect.bottom;

  return {
    x1: rect.left,
    y1: y,
    x2: rect.right,
    y2: y,
  };
}

/**
 * Y4：拖动落点转换为新值计算
 * 从 useCanvasDrag 的 handleNodeDragStop 抽取的纯 async 函数
 * 根据放置位置、目标簇、岛信息，计算新的 parent/sortKey/island
 *
 * @param position 落点位置类型
 * @param targetClusterId 目标簇 ID（null 表示空白/顶层）
 * @param targetIslandId 目标岛 ID（仅在 promote-to-top 时有效）
 * @param draggedCluster 被拖动的簇
 * @param clusterById 簇映射表
 * @param clusters 全部簇列表（用于 calculateSortKeyForInsertion）
 * @returns { newParentId, newSortKey, newIslandId }
 */
export async function calculateDropValues(
  position: 'become-child' | 'insert-before' | 'insert-after' | 'promote-to-top' | null,
  targetClusterId: string | null,
  targetIslandId: string | null,
  draggedCluster: CanvasCluster,
  clusterById: Map<string, CanvasCluster>,
  clusters: CanvasCluster[],
  calculateSortKeyForInsertion: (parentId: string | null, position: 'before' | 'after', targetId: string, allClusters: CanvasCluster[]) => Promise<number>,
): Promise<{ newParentId: string | null; newSortKey: number | null; newIslandId: string | null }> {
  if (!position) {
    return { newParentId: null, newSortKey: null, newIslandId: null };
  }

  let newParentId: string | null = null;
  let newSortKey: number | null = null;
  let newIslandId: string | null = null;

  if (position === 'promote-to-top') {
    // 提为顶层：parent = null，可能跨岛
    newParentId = null;
    newIslandId = targetIslandId ?? draggedCluster.islandId ?? null;
    // 提为顶层时，sortKey 应取目标岛顶层末尾
    newSortKey = await calculateSortKeyForInsertion(
      null,
      'after',
      draggedCluster.id,
      clusters,
    );
  } else if (position === 'become-child') {
    // 成为子级：parent = targetId
    newParentId = targetClusterId!;
    newSortKey = await calculateSortKeyForInsertion(
      newParentId,
      'after',
      targetClusterId!,
      clusters,
    );
    newIslandId = clusterById.get(targetClusterId!)?.islandId ?? null;
  } else if (position === 'insert-before' || position === 'insert-after') {
    // 插入：parent 不变，sort_key 插值
    newParentId = clusterById.get(targetClusterId!)?.parentClusterId ?? null;
    newSortKey = await calculateSortKeyForInsertion(
      newParentId,
      position === 'insert-before' ? 'before' : 'after',
      targetClusterId!,
      clusters,
    );
    newIslandId = clusterById.get(targetClusterId!)?.islandId ?? null;
  }

  return { newParentId, newSortKey, newIslandId };
}
