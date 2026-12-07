/**
 * usePanelResize — 侧栏一类「贴边面板」的分界线：能拖宽窄、拖到够窄吸附收起、点一下开合、双击回默认宽。
 * 全局侧栏（AppSidebar 的 SidebarRail）和主题文件树（WikiPageShell 树右边那条缝）共用，手感一致。
 *
 * 规则（照已验收原型「侧边栏拖拽原型」）：
 * - 按下后动了 3px 以上才算拖；没动就松手算点击。点击延后 250ms 生效，250ms 内第二下算双击 = 回默认宽并展开。
 * - 拖动时宽度直接跟手（不走 React 状态，直接写 DOM，免得整棵 App 每帧重渲染），松手才把宽度交给调用方存。
 * - 到 min / max 后只跟 18%（橡皮筋阻力），松手弹回边界。
 * - 越过 min 与收起宽度的中点就收起（交给调用方的 onOpenChange，收起样子由面板自己的 CSS 决定）；
 *   同一次拖拽往回越过中点会重新展开，宽度从 min 起跟手。
 * - 跟手期间给 target 挂 `data-resizing`，调用方据此关掉宽度过渡；吸附那一下摘掉 200ms，让开合照常有动画。
 */
import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useLatest } from '@/hooks/useLatest';

const DRAG_THRESHOLD = 3;
const RUBBER = 0.18;
const SNAP_MS = 200;
const DOUBLE_CLICK_MS = 250;

export type PanelBounds = { min: number; max: number; collapsedWidth: number };

/** 拖到 raw（未收起时的「手指」宽度）对应的结果：开没开、要存的宽度、眼下画多宽 */
export function resolvePanelDrag(raw: number, { min, max, collapsedWidth }: PanelBounds): { open: boolean; width: number | null; visual: number } {
  const top = Math.max(min, max);
  if (raw < (min + collapsedWidth) / 2) return { open: false, width: null, visual: collapsedWidth };
  if (raw < min) return { open: true, width: min, visual: min - (min - raw) * RUBBER };
  if (raw > top) return { open: true, width: top, visual: top + (raw - top) * RUBBER };
  return { open: true, width: Math.round(raw), visual: raw };
}

export function clampPanelWidth(width: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(width, min), Math.max(min, max)));
}

export type PanelResizeOptions = {
  open: boolean;
  width: number;
  min: number;
  /** 最大宽；给函数时每次按下才算（随窗口变） */
  max: number | (() => number);
  defaultWidth: number;
  collapsedWidth: number;
  onOpenChange: (open: boolean) => void;
  /** 松手 / 双击时交出要存的宽度 */
  onWidthChange: (width: number) => void;
  /** 宽度写在哪个元素上（也在它身上挂 data-resizing） */
  target: (handle: HTMLElement) => HTMLElement | null;
  /** 把宽度直接写进 DOM */
  apply: (target: HTMLElement, width: number) => void;
};

type Drag = { x0: number; w0: number; moved: boolean; open: boolean; width: number; max: number; target: HTMLElement | null };

export function usePanelResize(options: PanelResizeOptions) {
  const opts = useLatest(options);
  const drag = useRef<Drag | null>(null);
  const swallowClick = useRef(false);
  const clickTimer = useRef<number | null>(null);
  const snapTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current);
    if (snapTimer.current !== null) window.clearTimeout(snapTimer.current);
  }, []);

  const follow = (target: HTMLElement | null, on: boolean) => {
    if (target) target.toggleAttribute('data-resizing', on);
  };

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const o = opts.current;
    const handle = event.currentTarget;
    swallowClick.current = false;
    try { handle.setPointerCapture(event.pointerId); } catch { /* 合成事件里没有真指针 */ }
    drag.current = {
      x0: event.clientX,
      w0: o.open ? o.width : o.collapsedWidth,
      moved: false,
      open: o.open,
      width: o.width,
      max: typeof o.max === 'function' ? o.max() : o.max,
      target: o.target(handle),
    };
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x0;
    if (!d.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      d.moved = true;
      follow(d.target, true);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    }
    const o = opts.current;
    const next = resolvePanelDrag(d.w0 + dx, { min: o.min, max: d.max, collapsedWidth: o.collapsedWidth });
    if (next.open !== d.open) {
      d.open = next.open;
      // 吸附那一下照常走开合动画，200ms 后再回到跟手
      follow(d.target, false);
      if (snapTimer.current !== null) window.clearTimeout(snapTimer.current);
      snapTimer.current = window.setTimeout(() => {
        snapTimer.current = null;
        if (drag.current?.moved) follow(drag.current.target, true);
      }, SNAP_MS);
      o.onOpenChange(next.open);
    }
    if (next.width !== null) d.width = next.width;
    if (next.open && d.target) o.apply(d.target, next.visual);
  }, []);

  const finish = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    if (!d || !d.moved) return;
    swallowClick.current = true;
    if (snapTimer.current !== null) { window.clearTimeout(snapTimer.current); snapTimer.current = null; }
    follow(d.target, false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    // 橡皮筋弹回边界：存的值可能和上次一样，React 不会重写 DOM，这里自己写回
    if (d.target) opts.current.apply(d.target, d.width);
    opts.current.onWidthChange(d.width);
  }, []);

  const onClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (swallowClick.current) { swallowClick.current = false; return; }
    const o = opts.current;
    const handle = event.currentTarget;
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
      const target = o.target(handle);
      if (target) o.apply(target, o.defaultWidth);
      o.onWidthChange(o.defaultWidth);
      if (!o.open) o.onOpenChange(true);
      return;
    }
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      opts.current.onOpenChange(!opts.current.open);
    }, DOUBLE_CLICK_MS);
  }, []);

  return { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onClick };
}
