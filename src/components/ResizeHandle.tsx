/**
 * ResizeHandle.tsx — 面板拖拽改尺寸手柄
 *
 * 作为 flex 子项插在「面板」与「阅读区」之间。按住拖动改变面板尺寸，双击复位。
 * 横向（axis='x'，缺省）：panel='left' 手柄在左栏右侧，向右拖变宽；panel='right' 手柄在右栏左侧，向左拖变宽。
 * 纵向（axis='y'）：edge 指自由的那条纵向边——edge='top' 时向上拖变高，edge='bottom' 时向下拖变高。
 * 双向（axis='both'，角手柄）：宽高各按上面两条规则同时改，光标按角的实际朝向取 nwse / nesw。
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
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { clampPanelWidth } from '@/stores/panelWidthStore';

type ResizeAxis = 'x' | 'y' | 'both';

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
  /** 拖拽轴：缺省 'x'（只改宽，横向手柄的现状） */
  axis?: ResizeAxis;
  /** 自由的那条纵向边（axis 含 y 时用来定方向）：'top' 向上拖变高，'bottom' 向下拖变高 */
  edge?: 'top' | 'bottom';
  /** 当前高度（纵向拖拽起点） */
  height?: number;
  /** 拖拽中实时回传新高度 */
  onResizeHeight?: (h: number) => void;
  /** 高度夹取 */
  clampHeight?: (h: number) => number;
  /** 附加到手柄根节点（cn 带 twMerge 可覆盖基础类）。画布工作台 Agent 侧传 'w-0'：
      手柄零占位、两栏直接相贴不留色带，拖拽靠 ±8px 隐形命中区（见下）承接 */
  className?: string;
}

/** 角手柄的光标：左上/右下角是 nwse，右上/左下角是 nesw */
function cornerCursor(panel: 'left' | 'right', edge: 'top' | 'bottom'): string {
  // panel='right' → 手柄在左沿；panel='left' → 手柄在右沿
  const atLeft = panel === 'right';
  return (atLeft && edge === 'top') || (!atLeft && edge === 'bottom') ? 'nwse-resize' : 'nesw-resize';
}

export function ResizeHandle({
  panel, width, onResize, onCommit, onReset, onActiveChange, clamp,
  axis = 'x', edge = 'top', height = 0, onResizeHeight, clampHeight, className,
}: ResizeHandleProps) {
  const { t } = useTranslation('app');
  const [active, setActive] = useState(false);
  const startX = useRef(0);
  const startY = useRef(0);
  const startW = useRef(0);
  const startH = useRef(0);

  // 把最新 props 收进 ref，供「稳定身份」的监听器在拖拽中读取当前值。
  const latest = useRef({ panel, width, onResize, onCommit, onActiveChange, clamp, axis, edge, height, onResizeHeight, clampHeight });
  latest.current = { panel, width, onResize, onCommit, onActiveChange, clamp, axis, edge, height, onResizeHeight, clampHeight };

  // 真正挂到 window 的两个函数：用 useRef 初始化一次，身份永不变 → 增删监听始终配对。
  const onMove = useRef((e: MouseEvent) => {
    const { panel, onResize, clamp, axis, edge, onResizeHeight, clampHeight } = latest.current;
    if (axis !== 'y') {
      const dx = e.clientX - startX.current;
      // left 面板：手柄在右侧，向右(+dx)变宽；right 面板：手柄在左侧，向左(-dx)变宽
      const delta = panel === 'left' ? dx : -dx;
      onResize((clamp ?? clampPanelWidth)(startW.current + delta));
    }
    if (axis !== 'x') {
      const dy = e.clientY - startY.current;
      // 自由边在上：向上(-dy)变高；在下：向下(+dy)变高
      const delta = edge === 'top' ? -dy : dy;
      const h = startH.current + delta;
      onResizeHeight?.(clampHeight ? clampHeight(h) : h);
    }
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
    startY.current = e.clientY;
    startW.current = latest.current.width;
    startH.current = latest.current.height ?? 0;
    setActive(true);
    latest.current.onActiveChange?.(true);
    document.body.style.userSelect = 'none';
    // 拖拽期间统一光标（替代原先那层会挡点击的全屏 overlay）
    const { axis, panel, edge } = latest.current;
    document.body.style.cursor =
      axis === 'y' ? 'ns-resize' : axis === 'both' ? cornerCursor(panel, edge) : 'col-resize';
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

  const title = axis === 'y' ? t('resize.height')
    : axis === 'both' ? t('resize.both')
      : t('resize.width');

  return (
    <div
      onMouseDown={handleDown}
      onDoubleClick={onReset}
      title={title}
      className={cn(
        'relative shrink-0 group',
        axis === 'x' && 'w-1 cursor-col-resize z-20',
        axis === 'y' && 'h-1 cursor-ns-resize z-20',
        // 角手柄压在两条边手柄之上：角上抓到的必须是双向拖拽而不是单向
        axis === 'both' && 'h-3.5 w-3.5 z-30',
        className,
      )}
      style={axis === 'both' ? { cursor: cornerCursor(panel, edge) } : undefined}
    >
      {/* 命中区加宽：视觉仍是中间那条 1px 线，两侧各延伸 8px 让手柄更好抓（透明、不占布局） */}
      {axis === 'x' && <div className="absolute inset-y-0 -left-2 -right-2" />}
      {axis === 'y' && <div className="absolute inset-x-0 -top-2 -bottom-2" />}
      {axis === 'x' && (
        <div
          className={cn(
            'absolute inset-y-0 left-1/2 -translate-x-1/2 w-px transition-colors',
            // BEV-226：默认透明（不做常驻灰分隔线），仅拖拽中/悬停时显形，保留拖宽可发现性
            active ? 'bg-primary' : 'bg-transparent group-hover:bg-primary/50',
          )}
        />
      )}
      {axis === 'y' && (
        <div
          className={cn(
            'absolute inset-x-0 top-1/2 -translate-y-1/2 h-px transition-colors',
            active ? 'bg-primary' : 'bg-transparent group-hover:bg-primary/50',
          )}
        />
      )}
    </div>
  );
}
