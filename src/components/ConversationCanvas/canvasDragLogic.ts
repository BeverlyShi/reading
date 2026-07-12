/**
 * canvasDragLogic.ts — 拖动的纯逻辑函数（无 React 依赖）
 *
 * 职责：
 * - 防循环检测、三区判定、坐标计算、后代收集
 */

import type { CanvasCluster } from '@/services/canvasService';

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
