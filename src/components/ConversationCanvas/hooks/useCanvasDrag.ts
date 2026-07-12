/**
 * useCanvasDrag.ts — BEV-336 编排层：RF 事件 + 命中检测 + 撤销栈
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { type OnNodeDrag } from '@xyflow/react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import {
  calculateSortKeyForInsertion,
  moveClusterToNewParent,
} from '@/services/canvasService';
import { useDragState, type DragPosition } from './useDragState';
import { useDragInsert, type InsertLineCoords } from './useDragInsert';
import {
  getDescendantIds,
  findClusterIdFromElement,
  findIslandIdFromElement,
  getRelativeYInElement,
  calculateInsertLineCoords,
} from '../canvasDragLogic';

const DRAG_THRESHOLD = 8; // 8px 阈值

interface DragSnapshot {
  draggedClusterId: string;
  oldParentId: string | null;
  oldSortKey: number | null;
  oldIslandId: string | null;
  oldPosition: { x: number; y: number };
}

/**
 * 拖动编排 hook
 */
export function useCanvasDrag() {
  const clusters = useCanvasStore(s => s.clusters);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const clusterById = useMemo(
    () => new Map(clusters.map(c => [c.id, c])),
    [clusters],
  );

  const {
    dragState,
    startDrag,
    updateDropZone,
    endDrag,
    isDragging: isDraggingForUI,
  } = useDragState(clusterById);

  const { highlightedClusterId, ghostBadgeData, shouldShowInsertLine } = useDragInsert(
    dragState.draggedClusterId,
    dragState.targetClusterId,
    dragState.position,
    clusterById,
  );

  const [insertLineCoords, setInsertLineCoords] = useState<InsertLineCoords | null>(null);
  const dragStartDataRef = useRef<{
    draggedNodeId: string;
    startX: number;
    startY: number;
    snapshot: DragSnapshot | null;
    movedBeyondThreshold: boolean;
    insertLineCoords: InsertLineCoords | null;
    // X3 修复：实时同步落点信息，避免 useState 滞后
    targetClusterId: string | null;
    targetIslandId: string | null;
    position: DragPosition | null;
  } | null>(null);
  const handleNodeDragStart = useCallback<OnNodeDrag>((_e, node) => {
    if (node.type !== 'clusterTitleNode') return;
    const cluster = clusterById.get(node.id);
    if (!cluster) return;
    const e = _e as MouseEvent;
    dragStartDataRef.current = {
      draggedNodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      snapshot: {
        draggedClusterId: node.id,
        oldParentId: cluster.parentClusterId ?? null,
        oldSortKey: cluster.sortKey ?? null,
        oldIslandId: cluster.islandId ?? null,
        oldPosition: { ...node.position },
      },
      movedBeyondThreshold: false,
      insertLineCoords: null,
      targetClusterId: null,
      targetIslandId: null,
      position: null,
    };
  }, [clusterById]);

  /**
   * RF onNodeDrag：进度条判定 + 落点检测 + UI 更新
   */
  const handleNodeDrag = useCallback<OnNodeDrag>((_e, node) => {
    if (node.type !== 'clusterTitleNode' || !dragStartDataRef.current) return;
    const e = _e as MouseEvent;
    const { startX, startY, draggedNodeId } = dragStartDataRef.current;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const distance = Math.sqrt(dx * dx + dy * dy);

    // 若还未越过阈值，不进入拖动态
    if (!dragStartDataRef.current.movedBeyondThreshold && distance < DRAG_THRESHOLD) {
      return;
    }

    // 第一次越过阈值
    if (!dragStartDataRef.current.movedBeyondThreshold) {
      dragStartDataRef.current.movedBeyondThreshold = true;
      startDrag(draggedNodeId);
    }

    const hitElement = document.elementFromPoint(
      e.clientX,
      e.clientY,
    ) as HTMLElement | null;
    const targetClusterId = findClusterIdFromElement(hitElement);
    const targetIslandId = !targetClusterId ? findIslandIdFromElement(hitElement) : null;

    let relativeY = 0.5;
    let isSpaceClick = !targetClusterId;
    let position: DragPosition = null;
    if (targetClusterId && hitElement) {
      relativeY = getRelativeYInElement(hitElement, e.clientY);
    }

    // X3 修复：同步写 ref（即时更新，避免 useState 滞后）
    if (dragStartDataRef.current) {
      dragStartDataRef.current.targetClusterId = targetClusterId;
      dragStartDataRef.current.targetIslandId = targetIslandId;
      if (targetClusterId) {
        position = relativeY < 0.28 ? 'insert-before'
          : relativeY < 0.72 ? 'become-child'
            : 'insert-after';
      } else if (isSpaceClick) {
        position = 'promote-to-top';
      }
      dragStartDataRef.current.position = position;

      if (position === 'insert-before' || position === 'insert-after') {
        dragStartDataRef.current.insertLineCoords = calculateInsertLineCoords(
          hitElement,
          position as 'insert-before' | 'insert-after',
        );
        setInsertLineCoords(dragStartDataRef.current.insertLineCoords);
      } else {
        dragStartDataRef.current.insertLineCoords = null;
        setInsertLineCoords(null);
      }
    }

    updateDropZone(targetClusterId, relativeY, isSpaceClick);
  }, [startDrag, updateDropZone]);

  /**
   * RF onNodeDragStop：落库 + 撤销栈
   */
  const handleNodeDragStop = useCallback<OnNodeDrag>(async (_e, node) => {
    if (node.type !== 'clusterTitleNode' || !dragStartDataRef.current) {
      dragStartDataRef.current = null;
      setInsertLineCoords(null);
      return;
    }

    const { snapshot, movedBeyondThreshold, targetClusterId, targetIslandId, position, draggedNodeId } = dragStartDataRef.current;
    dragStartDataRef.current = null;
    setInsertLineCoords(null);

    if (!movedBeyondThreshold) {
      endDrag();
      return;
    }

    const draggedClusterId = draggedNodeId;

    // 禁区或无效落点
    if (!draggedClusterId || !position || position === 'promote-to-top' && targetClusterId) {
      endDrag();
      return;
    }

    if (!scope) {
      endDrag();
      return;
    }

    try {
      const draggedCluster = clusterById.get(draggedClusterId);
      if (!draggedCluster) {
        endDrag();
        return;
      }

      // 根据落点类型执行不同操作
      const descendants = getDescendantIds(draggedClusterId, clusterById);

      let newParentId: string | null = null;
      let newSortKey: number | null = null;
      let newIslandId: string | null = null;

      if (position === 'promote-to-top') {
        // 提为顶层：parent = null，可能跨岛（X2 修复）
        newParentId = null;
        newIslandId = targetIslandId ?? draggedCluster.islandId ?? null;
        // 提为顶层时，sortKey 应取目标岛顶层末尾
        newSortKey = await calculateSortKeyForInsertion(
          null,
          'after',
          draggedClusterId,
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

      // 执行落库
      await moveClusterToNewParent(
        draggedClusterId,
        newParentId,
        newSortKey,
        newIslandId,
        descendants,
      );

      // 重新加载画布状态
      await useCanvasStore.getState().loadScope(scope);

      // 撤销栈：快照已捕获，现在重载后注册 undo/redo
      if (snapshot) {
        const entry = createUndoEntry(
          `移动节点「${draggedCluster.title}」`,
          async () => {
            // undo：恢复旧值（X5 修复：精确恢复 null sortKey）
            await moveClusterToNewParent(
              snapshot.draggedClusterId,
              snapshot.oldParentId,
              snapshot.oldSortKey,
              snapshot.oldIslandId,
              descendants,
            );
            await useCanvasStore.getState().loadScope(scope);
          },
          async () => {
            // redo：重放新值
            await moveClusterToNewParent(
              draggedClusterId,
              newParentId,
              newSortKey,
              newIslandId,
              descendants,
            );
            await useCanvasStore.getState().loadScope(scope);
          },
        );
        pushUndo(entry);

        // 反馈用户
        toast.success(`已移动「${draggedCluster.title}」`);
      }

      endDrag();
      setInsertLineCoords(null);
    } catch (err) {
      console.error('[canvas] 拖动节点失败:', err);
      toast.error(err instanceof Error ? err.message : '拖动失败，请重试');
      endDrag();
      setInsertLineCoords(null);
    }
  }, [endDrag, scope, clusterById, clusters, pushUndo]);

  return {
    // 事件处理器（挂 RF）
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,

    // UI 状态派生
    isDragging: isDraggingForUI,
    draggedClusterId: dragState.draggedClusterId,
    highlightedClusterId,
    ghostBadgeData,
    shouldShowInsertLine,
    insertLineCoords,
  };
}
