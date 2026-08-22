/**
 * useReaderPlacement — 阅读栏摆放（贴边 / 浮窗）的状态、手势与持久化
 *
 * 几何全在 readerPlacement.ts（纯函数、可单测），这里只负责三件事：
 * ① 量容器（画布主体）并在它变尺寸时把浮窗夹回去；② 拖标题栏 = 拖浮窗，进左边缘带预告贴回；
 * ③ 形态与几何落库，跨会话记住。
 *
 * 两条硬约束照抄 ResizeHandle / useAgentAnchorDrag 那批坑：
 * - 位移不足阈值不算拖动，「在标题栏上点一下」不会把贴边栏弹成浮窗；
 * - 挂到 window 的 mousemove/mouseup 必须身份恒定，否则监听随 props 重建、清理时移掉的不是
 *   刚挂上的那个，拖一下就断。故用 ref 持有。
 *
 * 拖动期间由调用方把阅读区与画布设为 pointer-events:none（与拖宽同一套处理）——EPUB 正文是
 * iframe，指针飘上去就把 mousemove 吃了，window 上的监听会当场失聪。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { DRAG_THRESHOLD } from '@/components/ChatPanel/anchorGeometry';
import { getReaderPlacementRaw, saveReaderPlacementRaw } from '@/services/bookService';
import {
  canFloat, clampFloat, defaultPlacement, normalizePlacement, snapsToDock,
  type ReaderFloat, type ReaderPlacement,
} from './readerPlacement';

/** 从 docked 拖出去那一下，窗的标题栏中点落在指针上（不至于窗在左上角、手在半空） */
const GRAB_OFFSET_Y = 22;

export interface UseReaderPlacementResult {
  placement: ReaderPlacement;
  /** 当前是否按浮窗渲染（窄容器一律降级回贴边） */
  floating: boolean;
  /** 拖动中：调用方据此关掉过渡动画并禁掉阅读区/画布的指针事件 */
  dragging: boolean;
  /** 拖动中已进左边缘带：渲染吸附幽灵栏，预告「松手贴回左栏」 */
  snapping: boolean;
  /** 标题栏按下 = 开始拖窗（贴边态越过阈值即转浮窗） */
  onHeaderMouseDown: (e: React.MouseEvent) => void;
  /** 顶栏「贴回左栏」按钮 */
  dockBack: () => void;
  /** 浮窗尺寸拖拽：过程中只改内存，松手 commitFloat 落库 */
  setFloatSize: (patch: { w?: number; h?: number }) => void;
  commitFloat: () => void;
  /** 双击手柄复位：回到默认浮窗尺寸 */
  resetFloatSize: () => void;
}

export function useReaderPlacement(
  containerRef: React.RefObject<HTMLElement | null>,
): UseReaderPlacementResult {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [placement, setPlacement] = useState<ReaderPlacement>(() => defaultPlacement(0, 0));
  const [dragging, setDragging] = useState(false);
  const [snapping, setSnapping] = useState(false);

  const placementRef = useRef(placement);
  placementRef.current = placement;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  /** 本次拖动的起点：指针坐标 + 起手时那扇窗（贴边起拖时是「即将长出来的那扇」） */
  const start = useRef({ px: 0, py: 0, float: placement.float });
  /** 起拖前的浮窗几何：松手吸附回贴边时用它还原——吸附那一下的位置不该被记成浮窗位置 */
  const beforeDrag = useRef(placement.float);
  const draggedRef = useRef(false);
  const snapRef = useRef(false);

  const containerRect = useCallback(() => containerRef.current?.getBoundingClientRect() ?? null, [containerRef]);

  const persist = useCallback((p: ReaderPlacement) => { void saveReaderPlacementRaw(p); }, []);

  // 量容器 + 跟随容器尺寸变化把浮窗夹回去（收侧栏、缩窗口、换分辨率都走这条）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const next = { w: Math.round(r.width), h: Math.round(r.height) };
      setSize(prev => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  // 容器尺寸就位/变化 → 夹几何（同值不回写：这是高频事件，白写一次就多一次全树渲染）
  useEffect(() => {
    if (size.w === 0 || size.h === 0) return;
    setPlacement(prev => {
      const f = clampFloat(prev.float, size.w, size.h);
      return f.x === prev.float.x && f.y === prev.float.y && f.w === prev.float.w && f.h === prev.float.h
        ? prev
        : { ...prev, float: f };
    });
  }, [size]);

  // 载入上次的摆放（容器量出来之后才载：normalize 要按当前容器夹几何）
  const loadedRef = useRef(false);
  useEffect(() => {
    if (loadedRef.current || size.w === 0 || size.h === 0) return;
    loadedRef.current = true;
    let alive = true;
    void getReaderPlacementRaw()
      .then(raw => { if (alive && raw) setPlacement(normalizePlacement(raw, sizeRef.current.w, sizeRef.current.h)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [size]);

  const onMove = useRef((e: MouseEvent) => {
    const rect = containerRect();
    if (!rect) return;
    const s = start.current;
    const dx = e.clientX - s.px;
    const dy = e.clientY - s.py;
    if (!draggedRef.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      draggedRef.current = true;
      setDragging(true);
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
    }
    const { w, h } = sizeRef.current;
    const float = clampFloat({ ...s.float, x: s.float.x + dx, y: s.float.y + dy }, w, h);
    // 拖动中一律按浮窗渲染——从贴边拖出来那一下形态就得变，不然窗还钉在左栏里
    setPlacement({ mode: 'float', float });
    const side = snapsToDock(e.clientX - rect.left);
    snapRef.current = side;
    setSnapping(side);
  });

  const onUp = useRef(() => {
    window.removeEventListener('mousemove', onMove.current);
    window.removeEventListener('mouseup', onUp.current);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    setDragging(false);
    const snapped = snapRef.current;
    snapRef.current = false;
    setSnapping(false);
    if (!draggedRef.current) return;
    // 松手在吸附带里 → 贴回左栏，浮窗几何还原成起拖前那份（吸附那一下贴着边缘，
    // 记成浮窗位置的话下次拖出来就糊在最左边）；否则把拖到的位置落库。
    const next: ReaderPlacement = snapped
      ? { mode: 'docked', float: beforeDrag.current }
      : { mode: 'float', float: placementRef.current.float };
    setPlacement(next);
    void saveReaderPlacementRaw(next);
  });

  const onHeaderMouseDown = useCallback((e: React.MouseEvent) => {
    // 只接左键；顶栏上的按钮自己会 stopPropagation 之外还多一层守卫，免得点按钮顺手拖窗
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    const rect = containerRect();
    if (!rect || !canFloat(rect.width)) return;
    const p = placementRef.current;
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    // 贴边起拖：沿用上次那扇窗的尺寸，标题栏中点落到指针上，窗就在手里
    const origin: ReaderFloat = p.mode === 'float'
      ? p.float
      : clampFloat(
        { ...p.float, x: localX - p.float.w / 2, y: localY - GRAB_OFFSET_Y },
        rect.width, rect.height,
      );
    beforeDrag.current = p.float;
    draggedRef.current = false;
    start.current = { px: e.clientX, py: e.clientY, float: origin };
    window.addEventListener('mousemove', onMove.current);
    window.addEventListener('mouseup', onUp.current);
  }, [containerRect]);

  const dockBack = useCallback(() => {
    setPlacement(prev => {
      const next: ReaderPlacement = { ...prev, mode: 'docked' };
      persist(next);
      return next;
    });
  }, [persist]);

  const setFloatSize = useCallback((patch: { w?: number; h?: number }) => {
    setPlacement(prev => ({
      ...prev,
      float: clampFloat({ ...prev.float, ...patch }, sizeRef.current.w, sizeRef.current.h),
    }));
  }, []);

  const commitFloat = useCallback(() => { persist(placementRef.current); }, [persist]);

  const resetFloatSize = useCallback(() => {
    setPlacement(prev => {
      const d = defaultPlacement(sizeRef.current.w, sizeRef.current.h);
      const next: ReaderPlacement = { ...prev, float: { ...d.float, x: prev.float.x, y: prev.float.y } };
      const clamped: ReaderPlacement = {
        ...next,
        float: clampFloat(next.float, sizeRef.current.w, sizeRef.current.h),
      };
      persist(clamped);
      return clamped;
    });
  }, [persist]);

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

  return {
    placement,
    // 窄容器一律降级回贴边：浮窗还没画布宽，摆哪都是挡着自己
    floating: placement.mode === 'float' && canFloat(size.w),
    dragging,
    snapping,
    onHeaderMouseDown,
    dockBack,
    setFloatSize,
    commitFloat,
    resetFloatSize,
  };
}
