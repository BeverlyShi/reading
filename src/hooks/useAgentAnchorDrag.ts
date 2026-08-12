/**
 * useAgentAnchorDrag.ts — 拖动全局 Agent 的锚点（悬浮球与面板标题栏共用一份手势）
 *
 * 拖的从来不是某个 DOM，而是 agentShellStore 里那份锚点：位移直接写回 `setAnchor`，球和面板
 * 一起跟手。停靠态被按下时不立刻转 float——越过阈值后第一次写锚点自然就完成了 dock → float
 * 的转换，所以「在侧栏标题栏上点一下」不会把面板弹成浮窗。
 *
 * 两条硬约束（与 ResizeHandle 同一批坑）：
 * - 位移不足 DRAG_THRESHOLD 不算拖动（wasDragged() 仍为 false），点击语义不被误吞——
 *   悬浮球那种「既能点又能拖」的按钮全靠这一条区分；
 * - 挂到 window 的 mousemove/mouseup 必须身份恒定，否则监听器随 props 重建、清理时移掉的不是
 *   刚挂上的那个 → 拖一下就断。故用 ref 持有。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgentShellStore } from '@/stores/agentShellStore';
import {
  clampBall, snapSide, DRAG_THRESHOLD, type BallPoint, type DockSide,
} from '@/components/ChatPanel/anchorGeometry';

interface AnchorDragOptions {
  /**
   * 本次拖动的起点球心。float 态就是当前锚点；dock 态由调用方按自己的落点算
   * （球用停靠侧的停泊位，面板用当前 rect）。返回 null = 这次不拖。
   */
  resolveOrigin: () => BallPoint | null;
}

export function useAgentAnchorDrag({ resolveOrigin }: AnchorDragOptions) {
  const [dragging, setDragging] = useState(false);
  /** 拖动中命中的吸附侧：非空即渲染幽灵栏，预告「松手会变成侧栏」 */
  const [snap, setSnap] = useState<DockSide | null>(null);
  /** 本次指针交互是否已越过阈值——click 在 mouseup 之后才触发，故保留到下一次按下才清 */
  const draggedRef = useRef(false);
  const snapRef = useRef<DockSide | null>(null);
  const start = useRef({ x: 0, y: 0, ox: 0, oy: 0 });
  const latest = useRef({ resolveOrigin });
  latest.current = { resolveOrigin };

  const onMove = useRef((e: MouseEvent) => {
    const s = start.current;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!draggedRef.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      draggedRef.current = true;
      setDragging(true);
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
    }
    const p = clampBall(s.ox + dx, s.oy + dy, window.innerWidth, window.innerHeight);
    useAgentShellStore.getState().setAnchor({ mode: 'float', ...p });
    const side = snapSide(e.clientX, window.innerWidth);
    snapRef.current = side;
    setSnap(side);
  });

  const onUp = useRef(() => {
    window.removeEventListener('mousemove', onMove.current);
    window.removeEventListener('mouseup', onUp.current);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    setDragging(false);
    const side = snapRef.current;
    snapRef.current = null;
    setSnap(null);
    if (!draggedRef.current) return;
    // 真拖过且松手在吸附带里 → 停靠并展开（原型 onUp）；否则把拖到的浮动位落盘。
    // 过程中的每一发 setAnchor 都不写盘，落盘只在这里发生一次。
    if (side) useAgentShellStore.getState().dockTo(side);
    else useAgentShellStore.getState().commitAnchor();
  });

  const onDragMouseDown = useCallback((e: React.MouseEvent) => {
    // 只接左键；右键/中键交给默认行为
    if (e.button !== 0) return;
    const origin = latest.current.resolveOrigin();
    if (!origin) return;
    draggedRef.current = false;
    start.current = { x: e.clientX, y: e.clientY, ox: origin.x, oy: origin.y };
    window.addEventListener('mousemove', onMove.current);
    window.addEventListener('mouseup', onUp.current);
  }, []);

  /** 本次点击是否由拖动产生（onClick 里据此跳过点击语义） */
  const wasDragged = useCallback(() => draggedRef.current, []);

  // 卸载兜底：摘掉稳定监听器 + 复位 body 样式（自愈，绝不卡死界面）
  useEffect(() => {
    const move = onMove.current;
    const up = onUp.current;
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, []);

  return { dragging, snap, wasDragged, onDragMouseDown };
}
