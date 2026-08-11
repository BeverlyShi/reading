/**
 * useDraggable.ts — 把一个 fixed 定位的元素拖到别处
 *
 * 用法：元素自己保持默认 CSS 定位，直到 pos 不为 null（= 用户真拖过一次），此后由内联
 * left/top 接管。**不用 transform** —— 浮层的开合动画本身就占着 transform，两者会打架。
 *
 * 阈值：位移不足 8px 不算拖动（wasDragged() 仍为 false），点击语义因此不被误吞——
 * 悬浮球那种「整个元素既能点又能拖」的按钮全靠这一条区分。
 *
 * ⚠️ 与 ResizeHandle 同一个坑：挂到 window 的 mousemove/mouseup 必须身份恒定，
 * 否则监听器随 props 重建、清理时移掉的不是刚挂上的那个 → 拖一下就断。故用 ref 持有。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** 超过此位移才算拖动（与画布卡片拖拽同口径） */
const DRAG_THRESHOLD = 8;
/** 拖到边缘时留给视口的最小边距 */
const VIEWPORT_MARGIN = 8;

export interface DragPos {
  left: number;
  top: number;
}

interface DragSize {
  width: number;
  height: number;
}

/** 夹取到视口内（留 VIEWPORT_MARGIN 边距）；元素比视口还大时至少保住左上角可见 */
function clampToViewport(left: number, top: number, size: DragSize): DragPos {
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - size.width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - size.height - VIEWPORT_MARGIN);
  return {
    left: Math.max(VIEWPORT_MARGIN, Math.min(left, maxLeft)),
    top: Math.max(VIEWPORT_MARGIN, Math.min(top, maxTop)),
  };
}

/**
 * @param targetRef 被拖动的元素（取它的实测 rect 作为拖拽起点与夹取尺寸）
 */
export function useDraggable(targetRef: RefObject<HTMLElement | null>) {
  const [pos, setPos] = useState<DragPos | null>(null);
  /** 拖动开始时的实测尺寸：拖走后元素失去 top/bottom 撑高，需要显式接住高度 */
  const [size, setSize] = useState<DragSize | null>(null);
  const [dragging, setDragging] = useState(false);
  /** 本次指针交互是否已越过阈值——click 在 mouseup 之后才触发，故保留到下一次按下才清 */
  const draggedRef = useRef(false);
  const start = useRef({ x: 0, y: 0, left: 0, top: 0, width: 0, height: 0 });

  const onMove = useRef((e: MouseEvent) => {
    const s = start.current;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!draggedRef.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      draggedRef.current = true;
      setDragging(true);
      setSize({ width: s.width, height: s.height });
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
    }
    setPos(clampToViewport(s.left + dx, s.top + dy, s));
  });

  const onUp = useRef(() => {
    setDragging(false);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    window.removeEventListener('mousemove', onMove.current);
    window.removeEventListener('mouseup', onUp.current);
  });

  const onDragMouseDown = useCallback((e: React.MouseEvent) => {
    // 只接左键；右键/中键交给默认行为
    if (e.button !== 0) return;
    const rect = targetRef.current?.getBoundingClientRect();
    if (!rect) return;
    draggedRef.current = false;
    start.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    window.addEventListener('mousemove', onMove.current);
    window.addEventListener('mouseup', onUp.current);
  }, [targetRef]);

  /** 回到默认 CSS 定位 */
  const resetPos = useCallback(() => {
    setPos(null);
    setSize(null);
  }, []);

  /** 本次点击是否由拖动产生（onClick 里据此跳过点击语义） */
  const wasDragged = useCallback(() => draggedRef.current, []);

  // 视口变小时把拖过的位置夹回来，别让面板/球留在屏幕外
  useEffect(() => {
    const onResize = () => {
      setPos(p => {
        if (!p) return p;
        const rect = targetRef.current?.getBoundingClientRect();
        return clampToViewport(p.left, p.top, {
          width: rect?.width ?? 0,
          height: rect?.height ?? 0,
        });
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [targetRef]);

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

  return { pos, size, dragging, wasDragged, onDragMouseDown, resetPos };
}
