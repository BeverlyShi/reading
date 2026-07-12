/**
 * useDragInsert.ts — BEV-336 拖动体系：视觉层逻辑
 *
 * 职责：
 * 1. 计算插入线的屏幕坐标（仅在 insert-before/insert-after 时有）
 * 2. 派生 UI state：卡高亮、幽灵徽章位置/文案
 * 3. 处理带子树的「下插入线画在子树末尾」逻辑
 */

import { useCallback, useMemo } from 'react';
import type { CanvasCluster } from '@/services/canvasService';
import type { DragPosition } from './useDragState';

export interface InsertLineCoords {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * 计算插入线的屏幕坐标
 * @param targetElement 目标卡 DOM 元素
 * @param position 落点位置（before/after）
 * @returns 插入线坐标 或 null（无需渲）
 */
function calculateInsertLineCoords(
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
 * 派生 UI props 的 hook
 */
export function useDragInsert(
  draggedClusterId: string | null,
  targetClusterId: string | null,
  position: DragPosition,
  clusterById: Map<string, CanvasCluster>,
  // isChildrenExpanded: (clusterId: string) => boolean, // 预留，暂未用
) {
  /**
   * 卡面高亮：仅在 become-child 时有
   */
  const highlightedClusterId = useMemo(() => {
    if (position === 'become-child') return targetClusterId;
    return null;
  }, [position, targetClusterId]);

  /**
   * 插入线显示：before/after 时显示，需传 targetElement
   */
  const shouldShowInsertLine = useMemo(() => {
    return position === 'insert-before' || position === 'insert-after';
  }, [position]);

  /**
   * 幽灵徽章数据
   */
  const ghostBadgeData = useMemo(() => {
    if (!draggedClusterId) return null;
    const draggedCluster = clusterById.get(draggedClusterId);
    return {
      clusterId: draggedClusterId,
      title: draggedCluster?.title ?? 'Untitled',
      outcome: getOutcomeText(position),
    };
  }, [draggedClusterId, position, clusterById]);

  /**
   * 计算插入线坐标（需传 DOM 元素）
   */
  const getInsertLineCoords = useCallback(
    (targetElement: HTMLElement | null): InsertLineCoords | null => {
      if (!shouldShowInsertLine || !targetElement) return null;
      return calculateInsertLineCoords(
        targetElement,
        position as 'insert-before' | 'insert-after',
      );
    },
    [shouldShowInsertLine, position],
  );

  return {
    highlightedClusterId,
    ghostBadgeData,
    shouldShowInsertLine,
    getInsertLineCoords,
  };
}

/**
 * 后果文案
 */
function getOutcomeText(position: DragPosition): string {
  switch (position) {
    case 'become-child': return '成为子级';
    case 'insert-before': return '排到此处';
    case 'insert-after': return '排到此处';
    case 'promote-to-top': return '提为顶层';
    default: return '';
  }
}
