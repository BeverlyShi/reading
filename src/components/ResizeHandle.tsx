/**
 * ResizeHandle.tsx — 面板拖拽改宽手柄
 *
 * 作为 flex 子项插在「面板」与「阅读区」之间。按住左右拖动改变面板宽度，双击复位。
 * panel='left'：手柄在左栏右侧，向右拖变宽。
 * panel='right'：手柄在右栏左侧，向左拖变宽。
 *
 * 拖拽时渲染一层 fixed 全屏 overlay，越过 epub iframe 捕获鼠标，保证拖动不中断。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { clampPanelWidth } from '@/stores/panelWidthStore';

interface ResizeHandleProps {
  panel: 'left' | 'right';
  /** 当前宽度（拖拽起点） */
  width: number;
  /** 拖拽中实时回传新宽度（仅改内存） */
  onResize: (w: number) => void;
  /** 松手时回调（落库持久化） */
  onCommit: () => void;
  /** 双击复位 */
  onReset: () => void;
  /** 拖拽激活态变化（父级据此临时关闭宽度过渡动画） */
  onActiveChange?: (active: boolean) => void;
  /** 自定义夹取（BEV-212）：缺省用 clampPanelWidth（280~560）；单书工作台传页级 clamp 放开主角宽度上限 */
  clamp?: (w: number) => number;
}

export function ResizeHandle({ panel, width, onResize, onCommit, onReset, onActiveChange, clamp }: ResizeHandleProps) {
  const [active, setActive] = useState(false);
  const startX = useRef(0);
  const startW = useRef(0);

  const handleMove = useCallback((e: MouseEvent) => {
    const dx = e.clientX - startX.current;
    // left 面板：手柄在右侧，向右(+dx)变宽；right 面板：手柄在左侧，向左(-dx)变宽
    const delta = panel === 'left' ? dx : -dx;
    onResize((clamp ?? clampPanelWidth)(startW.current + delta));
  }, [panel, onResize, clamp]);

  const stop = useCallback(() => {
    setActive(false);
    onActiveChange?.(false);
    document.body.style.userSelect = '';
    window.removeEventListener('mousemove', handleMove);
    window.removeEventListener('mouseup', stop);
    onCommit();
  }, [handleMove, onCommit, onActiveChange]);

  const handleDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    startX.current = e.clientX;
    startW.current = width;
    setActive(true);
    onActiveChange?.(true);
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', stop);
  }, [width, handleMove, stop, onActiveChange]);

  // 卸载时兜底清理监听
  useEffect(() => () => {
    window.removeEventListener('mousemove', handleMove);
    window.removeEventListener('mouseup', stop);
  }, [handleMove, stop]);

  return (
    <div
      onMouseDown={handleDown}
      onDoubleClick={onReset}
      title="拖动调整宽度 · 双击复位"
      className="relative shrink-0 w-1 cursor-col-resize group z-20"
    >
      <div
        className={cn(
          'absolute inset-y-0 left-1/2 -translate-x-1/2 w-px transition-colors',
          active ? 'bg-primary' : 'bg-border/40 group-hover:bg-primary/50',
        )}
      />
      {/* 拖拽时的全屏遮罩：越过 iframe 捕获鼠标，保证 col-resize 光标与拖动连续 */}
      {active && <div className="fixed inset-0 z-[100] cursor-col-resize" />}
    </div>
  );
}
