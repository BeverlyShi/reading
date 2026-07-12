/**
 * useMarqueeMouseHandler — 框选鼠标事件处理（BEV-338 拆分）
 *
 * 职责：onMouseDown/onMouseMove/onMouseUp 三个稳定回调 + 全局事件监听 cleanup。
 * 在框选模式下负责光标跟踪、框体更新、菜单弹出。
 */

import { useCallback, useEffect, useRef } from 'react';

export interface MouseHandlerProps {
  marqueeMode: boolean;
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  updateMarqueeBox: (box: { x: number; y: number; width: number; height: number }) => void;
  finishMarquee: (x: number, y: number) => void;
}

export function useMarqueeMouseHandler({
  marqueeMode,
  wrapperRef,
  updateMarqueeBox,
  finishMarquee,
}: MouseHandlerProps) {
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null);

  // 按下：记录框选起点（wrapper 相对坐标）
  // 兼容 React 合成事件和原生 MouseEvent
  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement> | MouseEvent) => {
    if (!marqueeMode || e.button !== 0) return; // 仅左键框选

    const clientRect = wrapperRef.current?.getBoundingClientRect();
    if (!clientRect) return;

    marqueeStartRef.current = {
      x: e.clientX - clientRect.left,
      y: e.clientY - clientRect.top,
    };
  }, [marqueeMode, wrapperRef]);

  // 移动：实时更新框体（wrapper 相对坐标）
  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!marqueeMode || !marqueeStartRef.current) return;

    const clientRect = wrapperRef.current?.getBoundingClientRect();
    if (!clientRect) return;

    const currentX = e.clientX - clientRect.left;
    const currentY = e.clientY - clientRect.top;
    const startX = marqueeStartRef.current.x;
    const startY = marqueeStartRef.current.y;

    const x = Math.min(startX, currentX);
    const y = Math.min(startY, currentY);
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);

    updateMarqueeBox({ x, y, width, height });
  }, [marqueeMode, wrapperRef, updateMarqueeBox]);

  // 松手：弹菜单，清起点
  const handleMouseUp = useCallback((e: MouseEvent) => {
    if (!marqueeMode || !marqueeStartRef.current) return;

    finishMarquee(e.clientX, e.clientY);
    marqueeStartRef.current = null;
  }, [marqueeMode, finishMarquee]);

  // 全局鼠标事件监听（框选模式下生效）
  useEffect(() => {
    if (!marqueeMode) return;

    document.addEventListener('mousemove', handleMouseMove, true);
    document.addEventListener('mouseup', handleMouseUp, true);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove, true);
      document.removeEventListener('mouseup', handleMouseUp, true);
    };
  }, [marqueeMode, handleMouseMove, handleMouseUp]);

  return {
    handleMouseDown,
    handleMouseMove: undefined, // 内部处理，外部不调用
    handleMouseUp: undefined,   // 内部处理，外部不调用
  };
}
