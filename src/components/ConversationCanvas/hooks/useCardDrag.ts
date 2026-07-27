/**
 * useCardDrag.ts — 卡片拖动状态机 + 幽灵徽章管理
 *
 * 职责：
 * - 管理拖动状态（idle → pressed → dragging）
 * - 位移阈值检测（≥8px 进入 dragging）
 * - rAF 节流的坐标转换与落点判定
 * - 调用 applyCardDrop 执行落子
 * - 坐标防御、click 拦截
 *
 * 外界传入 useReactFlow().getNode() 与 islandLayout，获取卡实测尺寸。
 */

import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { resolveDropTarget, type DropTarget, type DragContext, type DragGeometry } from '../canvasDragResolve';
import { buildDropPlan, isPlanValid, type DropPlan } from '../canvasDragApplyPlan';
import { cluNodeId } from '../canvasTree';
import { UNASSIGNED_ISLAND } from '../constants';
import type { buildIslandLayout } from '../canvasIslands';

const DRAG_THRESHOLD = 8; // px

interface DragState {
  status: 'idle' | 'pressed' | 'dragging';
  srcClusterId: string | null;
  srcIsSoloIsland: boolean;
  srcIslandId?: string;
  pressX: number;
  pressY: number;
  currentX: number;
  currentY: number;
  dropTarget: DropTarget | null;
  subtreeIds: Set<string>;
  rafId: number | null;
  /** 游离卡按压点相对岛原点的偏移（flow 坐标）——落空白时按此落位，不让卡左上角跳到指针处 */
  grabOffX: number;
  grabOffY: number;
}

export interface CardDragInfo {
  dragging: boolean;
  srcClusterId: string | null;
  dropTarget: DropTarget | null;
  ghostScreenPos: { x: number; y: number } | null;
  subtreeCount: number;
  dragSrcSubtreeIds: Set<string>;
  droptargetClusterId: string | null;
  droptargetIslandId: string | null;
  /** insert 落点的插入线（屏幕坐标，flow→screen 已按 viewport 换算；null=不画线） */
  insertLineScreen: { x: number; y: number; w: number } | null;
}

/**
 * 组装落点判定几何：**全画布**的簇卡矩形与子树块矩形（不是只有拖动源——
 * 落点目标是画布上任意其他卡，禁区判定由 resolve 层按 ctx.subtreeIds 处理）。
 */
function buildDragGeometry(
  clusters: Array<{ id: string; parentClusterId: string | null }>,
  islandLayout: ReturnType<typeof buildIslandLayout> | null,
  getNode: ReturnType<typeof useReactFlow>['getNode'],
): DragGeometry {
  const cardRects = new Map<string, { x: number; y: number; w: number; h: number }>();
  const subtreeRects = new Map<string, { x: number; y: number; w: number; h: number }>();

  if (!islandLayout) {
    return { islands: [], cardRects, subtreeRects };
  }

  // 单趟建 childrenOf 索引（每 rAF 一次，画布量级几十簇，可接受）
  const childrenOf = new Map<string, string[]>();
  for (const c of clusters) {
    if (c.parentClusterId) {
      const arr = childrenOf.get(c.parentClusterId) ?? [];
      arr.push(c.id);
      childrenOf.set(c.parentClusterId, arr);
    }
  }

  // 全部簇卡矩形（measured 优先、islandLayout 估算兜底）
  for (const c of clusters) {
    const nodeId = cluNodeId(c.id);
    const posBox = islandLayout.pos.get(nodeId);
    if (!posBox) continue; // 折叠隐藏/未摆放的簇不作落点
    const node = getNode(nodeId);
    const w = node?.measured?.width ?? posBox.w;
    const h = node?.measured?.height ?? posBox.h;
    if ([posBox.x, posBox.y, w, h].every(Number.isFinite)) {
      cardRects.set(c.id, { x: posBox.x, y: posBox.y, w, h });
    }
  }

  // 子树块矩形：自身+全部可见后代卡的包围盒（折叠后代无 rect，自动不计）
  for (const [clusterId, cardRect] of cardRects) {
    let minX = cardRect.x;
    let minY = cardRect.y;
    let maxX = cardRect.x + cardRect.w;
    let maxY = cardRect.y + cardRect.h;

    const walk = (cid: string) => {
      for (const childId of childrenOf.get(cid) ?? []) {
        const r = cardRects.get(childId);
        if (r) {
          minX = Math.min(minX, r.x);
          minY = Math.min(minY, r.y);
          maxX = Math.max(maxX, r.x + r.w);
          maxY = Math.max(maxY, r.y + r.h);
        }
        walk(childId);
      }
    };
    walk(clusterId);

    subtreeRects.set(clusterId, { x: minX, y: minY, w: maxX - minX, h: maxY - minY });
  }

  return {
    // 合成「未分组」区必须排除：它不是真实岛，promote 到它会把 '__unassigned__' 假 id 写进库
    islands: islandLayout.islands.filter(i => i.id !== UNASSIGNED_ISLAND),
    cardRects,
    subtreeRects,
  };
}

/**
 * 屏幕坐标 → flow 坐标转换。
 */
function screenToFlow(
  screenX: number,
  screenY: number,
  screenToFlowPosition: ReturnType<typeof useReactFlow>['screenToFlowPosition'],
): { x: number; y: number } {
  return screenToFlowPosition({ x: screenX, y: screenY });
}

export function useCardDrag(opts: {
  islandLayout: ReturnType<typeof buildIslandLayout> | null;
  onApplyDrop?: (plan: DropPlan, srcClusterId: string, dropTarget: DropTarget) => void;
  setDragInfo?: Dispatch<SetStateAction<CardDragInfo>>;
}) {
  const { islandLayout, onApplyDrop, setDragInfo } = opts;
  const { getNode, screenToFlowPosition, flowToScreenPosition, getViewport } = useReactFlow();
  const clusters = useCanvasStore(s => s.clusters);
  const clusterById = useMemo(() => {
    const m = new Map<string, (typeof clusters)[number]>();
    for (const c of clusters) m.set(c.id, c);
    return m;
  }, [clusters]);

  const dragStateRef = useRef<DragState>({
    status: 'idle',
    srcClusterId: null,
    srcIsSoloIsland: false,
    srcIslandId: undefined,
    pressX: 0,
    pressY: 0,
    currentX: 0,
    currentY: 0,
    dropTarget: null,
    subtreeIds: new Set(),
    rafId: null,
    grabOffX: 0,
    grabOffY: 0,
  });

  const cancelClickRef = useRef(false);
  const dragInfoRef = useRef<CardDragInfo>({
    dragging: false,
    srcClusterId: null,
    dropTarget: null,
    ghostScreenPos: null,
    subtreeCount: 0,
    dragSrcSubtreeIds: new Set(),
    droptargetClusterId: null,
    droptargetIslandId: null,
    insertLineScreen: null,
  });

  /**
   * 更新 dragInfo 并通知外界。
   */
  const updateDragInfo = useCallback((info: Partial<CardDragInfo>) => {
    Object.assign(dragInfoRef.current, info);
    if (setDragInfo) {
      setDragInfo({ ...dragInfoRef.current });
    }
  }, [setDragInfo]);

  /**
   * 开始按压（pointerdown 调用）。
   */
  const beginPress = useCallback(
    (clusterId: string, isSoloIsland: boolean, srcIslandId: string | undefined, e: React.PointerEvent | PointerEvent) => {
      // 新一轮按压：清掉上一轮拖动可能遗留的 click 拦截标记
      cancelClickRef.current = false;

      const state = dragStateRef.current;
      state.status = 'pressed';
      state.srcClusterId = clusterId;
      state.srcIsSoloIsland = isSoloIsland;
      state.srcIslandId = srcIslandId;
      state.pressX = e.clientX;
      state.pressY = e.clientY;
      state.currentX = e.clientX;
      state.currentY = e.clientY;
      state.subtreeIds = new Set([clusterId]);

      // 游离卡：记录按压点相对岛原点的偏移（flow 坐标），落空白时按抓取偏移落位（原型行为）
      state.grabOffX = 0;
      state.grabOffY = 0;
      if (isSoloIsland && srcIslandId && islandLayout) {
        const island = islandLayout.islands.find(i => i.id === srcIslandId);
        if (island) {
          const pressFlow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
          if (Number.isFinite(pressFlow.x) && Number.isFinite(pressFlow.y)) {
            state.grabOffX = pressFlow.x - island.x;
            state.grabOffY = pressFlow.y - island.y;
          }
        }
      }

      // 收集子树（若非游离卡）
      if (!isSoloIsland && clusterById.has(clusterId)) {
        const queue = [clusterId];
        const visited = new Set<string>();
        while (queue.length > 0) {
          const id = queue.shift()!;
          if (visited.has(id)) continue;
          visited.add(id);
          state.subtreeIds.add(id);

          const children = clusters.filter((c: any) => c.parentClusterId === id);
          queue.push(...children.map((c: any) => c.id));
        }
      }

      // 注意：此处不发布任何视觉状态——半透明/高亮只在真正进入 dragging（阈值达成）后发布，
      // 否则每次单击按下都会闪一下 drag-src 半透明。
    },
    [clusters, clusterById, islandLayout, screenToFlowPosition],
  );

  /**
   * 处理 pointermove，更新拖动位置与落点。
   */
  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      const state = dragStateRef.current;

      if (state.status === 'pressed') {
        const dx = e.clientX - state.pressX;
        const dy = e.clientY - state.pressY;
        const dist = Math.sqrt(dx * dx + dy * dy);

        if (dist >= DRAG_THRESHOLD) {
          state.status = 'dragging';
          // click 拦截交给常驻 capture 监听器（见下方 useEffect）：同步生效无竞态，
          // 消费一次即自清，不会误吞后续无关点击
          cancelClickRef.current = true;

          // 进入拖动态才发布视觉状态（源子树半透明 + 幽灵徽章「含 N 子级」计数）
          updateDragInfo({
            dragging: true,
            srcClusterId: state.srcClusterId,
            dragSrcSubtreeIds: new Set(state.subtreeIds),
            subtreeCount: state.subtreeIds.size - 1,
          });
        }
      }

      if (state.status === 'dragging') {
        // 自定义拖拽不走浏览器原生 drag API；必须在整个 pointermove 生命周期阻止默认文本选择。
        // 仅给抓取面 select-none 不够：指针离开卡片后，WebKit 仍可能继续扩展已开始的 DOM 选区。
        e.preventDefault();
        const selection = window.getSelection();
        if (selection?.rangeCount) selection.removeAllRanges();

        state.currentX = e.clientX;
        state.currentY = e.clientY;

        // 取消之前的 RAF
        if (state.rafId !== null) {
          cancelAnimationFrame(state.rafId);
        }

        // rAF 节流的落点判定与幽灵位置更新
        state.rafId = requestAnimationFrame(() => {
          const flowPos = screenToFlow(
            state.currentX,
            state.currentY,
            screenToFlowPosition,
          );

          if (!Number.isFinite(flowPos.x) || !Number.isFinite(flowPos.y)) {
            state.rafId = null;
            return;
          }

          const geom = buildDragGeometry(clusters, islandLayout, getNode);

          const ctx: DragContext = {
            srcClusterId: state.srcClusterId!,
            srcIsSoloIsland: state.srcIsSoloIsland,
            subtreeIds: state.subtreeIds,
            sourceIslandId: state.srcIslandId,
          };

          state.dropTarget = resolveDropTarget(flowPos, geom, ctx);

          // insert 落点：把 flow 坐标的插入线换算到屏幕坐标（含缩放），供 InsertLine 浮层直接渲染
          let insertLineScreen: { x: number; y: number; w: number } | null = null;
          if (state.dropTarget.kind === 'insert' && state.dropTarget.lineW > 0) {
            const p = flowToScreenPosition({ x: state.dropTarget.lineX, y: state.dropTarget.lineY });
            const w = state.dropTarget.lineW * (getViewport().zoom || 1);
            if ([p.x, p.y, w].every(Number.isFinite)) {
              insertLineScreen = { x: p.x, y: p.y, w };
            }
          }

          updateDragInfo({
            dragging: true,
            dropTarget: state.dropTarget,
            ghostScreenPos: { x: state.currentX, y: state.currentY },
            droptargetClusterId: state.dropTarget.kind === 'child' || state.dropTarget.kind === 'insert' ? state.dropTarget.targetClusterId : null,
            droptargetIslandId: state.dropTarget.kind === 'promote' ? state.dropTarget.targetIslandId : null,
            insertLineScreen,
          });

          state.rafId = null;
        });
      }
    },
    [clusters, islandLayout, getNode, screenToFlowPosition, flowToScreenPosition, getViewport, updateDragInfo],
  );

  /**
   * 处理 pointerup（结算）。
   */
  const handlePointerUp = useCallback(
    () => {
      const state = dragStateRef.current;
      if (state.status === 'idle') return; // 与拖动无关的 pointerup 不触发任何 setState
      const wasDragging = state.status === 'dragging';

      if (wasDragging) {
        const selection = window.getSelection();
        if (selection?.rangeCount) selection.removeAllRanges();
      }

      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }

      if (state.status === 'dragging' && state.dropTarget && onApplyDrop) {
        const { dropTarget } = state;

        // blank/eject 落位扣掉抓取偏移：卡按抓取时的手点相对位置落地，不让左上角跳到指针处
        let dropPos: { x: number; y: number } | undefined;
        if (dropTarget.kind === 'blank' || dropTarget.kind === 'eject') {
          const p = screenToFlow(state.currentX, state.currentY, screenToFlowPosition);
          dropPos = { x: p.x - state.grabOffX, y: p.y - state.grabOffY };
        }

        // 构建并验证计划
        const plan = buildDropPlan(
          dropTarget,
          clusters,
          state.srcClusterId!,
          state.srcIslandId,
          state.srcIsSoloIsland,
          dropPos,
        );

        if (plan && isPlanValid(plan)) {
          onApplyDrop(plan, state.srcClusterId!, dropTarget);
        }
      }

      // 重置状态
      state.status = 'idle';
      state.srcClusterId = null;
      state.srcIsSoloIsland = false;
      state.srcIslandId = undefined;
      state.dropTarget = null;
      state.subtreeIds.clear();
      // 注意：cancelClickRef 不在此清——pointerup 之后才轮到 click 事件，
      // 常驻 capture 监听器消费该标记吃掉这一次 click 后自清

      // pressed（未达阈值）阶段从未发布过视觉状态，只有真拖过才需要清
      if (wasDragging) {
        updateDragInfo({
          dragging: false,
          srcClusterId: null,
          dropTarget: null,
          ghostScreenPos: null,
          subtreeCount: 0,
          dragSrcSubtreeIds: new Set(),
          droptargetClusterId: null,
          droptargetIslandId: null,
          insertLineScreen: null,
        });
      }
    },
    [clusters, onApplyDrop, screenToFlowPosition, updateDragInfo],
  );

  /**
   * 处理 Esc（取消拖动）。
   */
  const handleEscapeKey = useCallback((e: KeyboardEvent) => {
    if (dragStateRef.current.status === 'dragging' && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();

      // 取消 RAF
      if (dragStateRef.current.rafId !== null) {
        cancelAnimationFrame(dragStateRef.current.rafId);
        dragStateRef.current.rafId = null;
      }

      // 重置状态
      dragStateRef.current.status = 'idle';
      dragStateRef.current.srcClusterId = null;
      dragStateRef.current.dropTarget = null;
      dragStateRef.current.subtreeIds.clear();

      updateDragInfo({
        dragging: false,
        srcClusterId: null,
        dropTarget: null,
        ghostScreenPos: null,
        subtreeCount: 0,
        dragSrcSubtreeIds: new Set(),
        droptargetClusterId: null,
        droptargetIslandId: null,
        insertLineScreen: null,
      });
    }
  }, [updateDragInfo]);

  // click 拦截常驻监听器：拖动结束后紧跟的那一次 click（卡头 220ms 开详情等）被吃掉，
  // 消费即自清，不影响后续无关点击。capture 阶段同步判定，无 setTimeout 竞态。
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (cancelClickRef.current) {
        e.stopPropagation();
        e.preventDefault();
        cancelClickRef.current = false;
      }
    };
    document.addEventListener('click', handleClick, { capture: true });
    return () => document.removeEventListener('click', handleClick, { capture: true });
  }, []);

  // 挂载事件监听器
  useEffect(() => {
    const doc = document;
    const dragState = dragStateRef.current;

    const handleMove = (e: PointerEvent) => handlePointerMove(e);
    const handleUp = () => handlePointerUp();
    const handleEsc = (e: KeyboardEvent) => handleEscapeKey(e);

    doc.addEventListener('pointermove', handleMove);
    doc.addEventListener('pointerup', handleUp);
    doc.addEventListener('keydown', handleEsc, { capture: true });

    return () => {
      doc.removeEventListener('pointermove', handleMove);
      doc.removeEventListener('pointerup', handleUp);
      doc.removeEventListener('keydown', handleEsc, { capture: true });

      if (dragState.rafId !== null) {
        cancelAnimationFrame(dragState.rafId);
      }
    };
  }, [handlePointerMove, handlePointerUp, handleEscapeKey]);

  return {
    beginPress,
    dragInfo: dragInfoRef.current,
  };
}
