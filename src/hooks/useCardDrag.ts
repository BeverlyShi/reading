/**
 * useCardDrag.ts — 卡片拖到某个投放区的通用手势（问题三列改状态、书库归主题共用）
 *
 * 不引拖拽库：一套原生 pointer 事件够用，且与 useAgentAnchorDrag 同一套坑位口径——
 * - 位移不足 threshold 不算拖动，卡片本身的 onClick（点开页面）语义不被误吞；
 * - 越过阈值后要抑制紧随其后的那一发 click（松手落在卡片上时浏览器照常派发），
 *   故 wasDragged() 保留到下一次按下才清；
 * - 挂到 window 的监听器身份恒定（ref 持有），否则随 props 重建、清理时移掉的不是刚挂上的那个。
 *
 * 投放目标不靠 React 树传递，靠 DOM 上的 `data-drop-id`：拖动中用 elementFromPoint 命中
 * 光标底下最近的那个，松手在目标外（或按 Esc）就算取消。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

/** 拖动中的光标位置 + 被拖卡片的键，供调用方渲染跟手的 ghost */
export interface CardDragState {
  key: string;
  x: number;
  y: number;
}

const DEFAULT_THRESHOLD = 6;

export function useCardDrag({ onDrop, onDragStart, onCancel: onCancelDrag, threshold = DEFAULT_THRESHOLD }: {
  /** 松手时命中了投放目标才回调；同区/取消都不会进来 */
  onDrop: (dropId: string, dragKey: string) => void;
  /** 位移越过阈值、正式判定为拖动的那一刻（此时还没命中任何投放目标） */
  onDragStart?: (dragKey: string) => void;
  /** 真的拖起过、但最终没落在投放目标上（Esc / 目标外松手 / pointercancel） */
  onCancel?: (dragKey: string) => void;
  threshold?: number;
}) {
  const [dragging, setDragging] = useState<CardDragState | null>(null);
  const [hoverDropId, setHoverDropId] = useState<string | null>(null);
  /** 本次指针交互是否已越过阈值——click 在 pointerup 之后才来，故保留到下一次按下才清 */
  const draggedRef = useRef(false);
  const hoverRef = useRef<string | null>(null);
  const start = useRef({ x: 0, y: 0, key: '' });
  const latest = useRef({ onDrop, onDragStart, onCancelDrag, threshold });
  latest.current = { onDrop, onDragStart, onCancelDrag, threshold };

  const finish = useRef((commit: boolean) => {
    window.removeEventListener('pointermove', onMove.current);
    window.removeEventListener('pointerup', onUp.current);
    window.removeEventListener('pointercancel', onCancel.current);
    window.removeEventListener('keydown', onKey.current);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    const drop = hoverRef.current;
    const key = start.current.key;
    hoverRef.current = null;
    setHoverDropId(null);
    setDragging(null);
    if (commit && draggedRef.current && drop) latest.current.onDrop(drop, key);
    else if (draggedRef.current) latest.current.onCancelDrag?.(key);
  });

  const onMove = useRef((e: PointerEvent) => {
    const s = start.current;
    if (!draggedRef.current) {
      const { threshold: t } = latest.current;
      if (Math.abs(e.clientX - s.x) < t && Math.abs(e.clientY - s.y) < t) return;
      draggedRef.current = true;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
      latest.current.onDragStart?.(s.key);
    }
    setDragging({ key: s.key, x: e.clientX, y: e.clientY });
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-drop-id]');
    const id = hit instanceof HTMLElement ? hit.dataset.dropId ?? null : null;
    hoverRef.current = id;
    setHoverDropId(id);
  });

  const onUp = useRef(() => finish.current(true));
  const onCancel = useRef(() => finish.current(false));
  const onKey = useRef((e: KeyboardEvent) => {
    if (e.key === 'Escape') finish.current(false);
  });

  /** 绑在卡片 onPointerDown：只记起点，真拖不拖交给 onMove 的阈值判定 */
  const startDrag = useCallback((e: React.PointerEvent, key: string) => {
    if (e.button !== 0) return;
    draggedRef.current = false;
    start.current = { x: e.clientX, y: e.clientY, key };
    window.addEventListener('pointermove', onMove.current);
    window.addEventListener('pointerup', onUp.current);
    window.addEventListener('pointercancel', onCancel.current);
    window.addEventListener('keydown', onKey.current);
  }, []);

  /** 本次点击是否由拖动产生（onClickCapture 里据此吞掉） */
  const wasDragged = useCallback(() => draggedRef.current, []);

  // 卸载兜底：摘监听器 + 复位 body 样式（自愈，绝不把界面卡在 grabbing）
  useEffect(() => {
    const move = onMove.current;
    const up = onUp.current;
    const cancel = onCancel.current;
    const key = onKey.current;
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, []);

  return { dragging, hoverDropId, startDrag, wasDragged };
}
