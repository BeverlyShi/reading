/**
 * useDragState.ts — BEV-336 拖动体系：状态管理 + 禁区检测 + 落点计算
 *
 * 职责：
 * 1. 记录当前拖动的簇（draggedId）、目标簇（targetId）、落点位置（position）
 * 2. 禁区判定：防拖入自己的子树
 * 3. 三区判定：卡面中段→成为子级 / 上/下边缘→插入 / 空白→提为顶层
 * 4. 派生渲 state：isDragging/isDropTarget/后果文案
 */

import { useCallback, useState } from 'react';
import type { CanvasCluster } from '@/services/canvasService';
import { ZONE_TOP, ZONE_CHILD } from '../canvasDragLogic';

export type DragPosition = 'become-child' | 'insert-before' | 'insert-after' | 'promote-to-top' | null;

export interface DragState {
  draggedClusterId: string | null;
  draggedClusterTitle: string | null;
  targetClusterId: string | null;
  targetClusterTitle: string | null;
  position: DragPosition;
}

/**
 * 判定目标簇是否为拖动簇的后代（防循环）
 */
function isDescendant(
  targetId: string | null,
  draggedId: string | null,
  clusterById: Map<string, CanvasCluster>,
): boolean {
  if (!targetId || !draggedId || targetId === draggedId) return false;
  let curr = clusterById.get(targetId)?.parentClusterId ?? null;
  while (curr) {
    if (curr === draggedId) return true;
    curr = clusterById.get(curr)?.parentClusterId ?? null;
  }
  return false;
}

/**
 * 根据鼠标在卡片上的相对位置判定落点
 * @param relativeY 鼠标 Y 相对卡片顶部的比例（0~1）
 * @returns 落点位置
 */
function determineDropPosition(relativeY: number): DragPosition {
  // 上边缘：0~ZONE_TOP
  if (relativeY < ZONE_TOP) return 'insert-before';
  // 中段：ZONE_TOP~ZONE_CHILD
  if (relativeY < ZONE_CHILD) return 'become-child';
  // 下边缘：ZONE_CHILD~100%
  return 'insert-after';
}

/**
 * 后果文案生成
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

/**
 * 拖动状态管理 hook
 */
export function useDragState(clusterById: Map<string, CanvasCluster>) {
  const [dragState, setDragState] = useState<DragState>({
    draggedClusterId: null,
    draggedClusterTitle: null,
    targetClusterId: null,
    targetClusterTitle: null,
    position: null,
  });

  /**
   * 拖动开始：记录被拖动的簇
   */
  const startDrag = useCallback((clusterId: string) => {
    const cluster = clusterById.get(clusterId);
    setDragState({
      draggedClusterId: clusterId,
      draggedClusterTitle: cluster?.title ?? 'Untitled',
      targetClusterId: null,
      targetClusterTitle: null,
      position: null,
    });
  }, [clusterById]);

  /**
   * 拖动中：判定落点簇和位置
   * @param targetClusterId 命中的目标簇（via elementFromPoint）
   * @param relativeY 鼠标相对卡片顶部的比例（0~1）
   * @param isSpaceClick 是否点击在簇底板空白（无他卡）
   */
  const updateDropZone = useCallback(
    (targetClusterId: string | null, relativeY: number, isSpaceClick: boolean) => {
      const { draggedClusterId } = dragState;

      // 禁区判定：目标是拖动簇的后代，清空目标
      if (isDescendant(targetClusterId, draggedClusterId, clusterById)) {
        setDragState(prev => ({
          ...prev,
          targetClusterId: null,
          targetClusterTitle: null,
          position: null,
        }));
        return;
      }

      // 空白区：提为顶层
      if (isSpaceClick) {
        setDragState(prev => ({
          ...prev,
          targetClusterId: null,
          targetClusterTitle: null,
          position: 'promote-to-top',
        }));
        return;
      }

      // 普通卡片：按相对位置判定
      if (targetClusterId) {
        const position = determineDropPosition(relativeY);
        const cluster = clusterById.get(targetClusterId);
        setDragState(prev => ({
          ...prev,
          targetClusterId,
          targetClusterTitle: cluster?.title ?? 'Untitled',
          position,
        }));
      } else {
        setDragState(prev => ({
          ...prev,
          targetClusterId: null,
          targetClusterTitle: null,
          position: null,
        }));
      }
    },
    [dragState, clusterById],
  );

  /**
   * 拖动结束：清空状态
   */
  const endDrag = useCallback(() => {
    setDragState({
      draggedClusterId: null,
      draggedClusterTitle: null,
      targetClusterId: null,
      targetClusterTitle: null,
      position: null,
    });
  }, []);

  /**
   * 派生 props：后果文案 + 禁区标记
   */
  const isDragging = dragState.draggedClusterId !== null;
  const isDropActive =
    dragState.targetClusterId !== null && dragState.position !== null;
  const isForbiddenZone =
    isDragging &&
    isDescendant(dragState.targetClusterId, dragState.draggedClusterId, clusterById);
  const outcomeText = getOutcomeText(dragState.position);

  return {
    dragState,
    startDrag,
    updateDropZone,
    endDrag,
    isDragging,
    isDropActive,
    isForbiddenZone,
    outcomeText,
  };
}
