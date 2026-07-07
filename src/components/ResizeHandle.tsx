/**
 * ResizeHandle.tsx — 面板拖拽改宽手柄
 *
 * 作为 flex 子项插在「面板」与「阅读区」之间。按住左右拖动改变面板宽度，双击复位。
 * panel='left'：手柄在左栏右侧，向右拖变宽。
 * panel='right'：手柄在右栏左侧，向左拖变宽。
 *
 * 拖拽期间用 body.style.cursor 统一光标；跨 epub iframe 的捕获由父级在 resizing 时
 * 给内容区加 pointer-events:none 解决（不铺全屏 overlay——它会卡死、挡住点击）。
 *
 * ⚠️ 关键：真正挂到 window 的 mousemove/mouseup 必须是「身份恒定」的稳定函数。
 * 父级（工作台）传的 onResize 是内联箭头、每帧换新引用，若让监听函数随它重建，
 * 清理逻辑会把刚挂上的监听器移除 → 拖一下就断、松手不收尾。故用 ref 持有最新 props，
 * 监听器本身永不换身份。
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
  /** 附加到手柄根节点（cn 带 twMerge 可覆盖基础类）。画布工作台 Agent 侧传 'w-0'：
      手柄零占位、两栏直接相贴不留色带，拖拽靠 ±8px 隐形命中区（见下）承接 */
  className?: string;
}

export function ResizeHandle({ panel, width, onResize, onCommit, onReset, onActiveChange, clamp, className }: ResizeHandleProps) {
  const [active, setActive] = useState(false);
  const startX = useRef(0);
  const startW = useRef(0);

  // 把最新 props 收进 ref，供「稳定身份」的监听器在拖拽中读取当前值。
  const latest = useRef({ panel, width, onResize, onCommit, onActiveChange, clamp });
  latest.current = { panel, width, onResize, onCommit, onActiveChange, clamp };

  // 真正挂到 window 的两个函数：用 useRef 初始化一次，身份永不变 → 增删监听始终配对。
  const onMove = useRef((e: MouseEvent) => {
    const { panel, onResize, clamp } = latest.current;
    const dx = e.clientX - startX.current;
    // left 面板：手柄在右侧，向右(+dx)变宽；right 面板：手柄在左侧，向左(-dx)变宽
    const delta = panel === 'left' ? dx : -dx;
    onResize((clamp ?? clampPanelWidth)(startW.current + delta));
  });

  const onUp = useRef(() => {
    setActive(false);
    latest.current.onActiveChange?.(false);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    window.removeEventListener('mousemove', onMove.current);
    window.removeEventListener('mouseup', onUp.current);
    latest.current.onCommit();
  });

  const handleDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    startX.current = e.clientX;
    startW.current = latest.current.width;
    setActive(true);
    latest.current.onActiveChange?.(true);
    document.body.style.userSelect = 'none';
    // 拖拽期间统一光标（替代原先那层会挡点击的全屏 overlay）
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove.current);
    window.addEventListener('mouseup', onUp.current);
  }, []);

  // 仅卸载时兜底：移除稳定监听器 + 复位 body 样式（自愈，绝不卡死界面）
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

  return (
    <div
      onMouseDown={handleDown}
      onDoubleClick={onReset}
      title="拖动调整宽度 · 双击复位"
      className={cn('relative shrink-0 w-1 cursor-col-resize group z-20', className)}
    >
      {/* 命中区加宽：视觉仍是中间那条 1px 线，左右各延伸 8px 让手柄更好抓（透明、不占布局） */}
      <div className="absolute inset-y-0 -left-2 -right-2" />
      <div
        className={cn(
          'absolute inset-y-0 left-1/2 -translate-x-1/2 w-px transition-colors',
          // BEV-226：默认透明（不做常驻灰分隔线），仅拖拽中/悬停时显形，保留拖宽可发现性
          active ? 'bg-primary' : 'bg-transparent group-hover:bg-primary/50',
        )}
      />
    </div>
  );
}
