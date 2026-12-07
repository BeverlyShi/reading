/**
 * useTabDrag — 标签拖动排序与分屏投放的手势（浏览器式标签页）
 *
 * 不用 HTML5 DnD：它自带的半透明 ghost 关不掉，还会跟左侧资料树的 `useCardDrag` 抢同一次按下。
 * 一套 pointer 事件够用，口径与 `useCardDrag` 一致——位移不到 4px 不算拖（点击照常切标签）、
 * 监听器挂 window 且身份恒定、Esc 与 pointercancel 都算取消、卸载兜底复位 body 样式。
 *
 * 命中判定用的是**按下那一刻拍下来的几何快照**，不是实时 getBoundingClientRect：拖动中其它标签
 * 正带着 150ms 过渡滑开让位，拿飞行中的位置去算插入位会来回抖。快照里只存标签中点与两块矩形，
 * 一次拖动期间标签宽度不会变，够用。
 *
 * 投放目标两种：落在某条标签栏上 = 插到那一位（同栏就是排序，跨栏就是移过去）；落在内容区
 * 左/右缘 15% 宽的那一带 = 分屏。DOM 靠 `data-tab-strip` / `data-tab-id` / `data-tab-dropzone`
 * 三个标记找，不从 React 树往下传引用。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaneId, PaneSide } from './pageTabs';
import { useLatest } from '@/hooks/useLatest';

/** 松手时命中的投放目标 */
export type TabDropTarget =
  | { kind: 'strip'; paneId: PaneId; index: number }
  | { kind: 'edge'; side: PaneSide };

export interface TabDragState {
  tabId: string;
  paneId: PaneId;
  /** 钉住的标签只在钉住区里排：让位动画要按同一条界线算落点 */
  pinned: boolean;
  /** 被拖标签的宽度：其它标签让位就平移这么多 */
  width: number;
  /** 相对按下点的水平位移，被拖标签用它跟手 */
  dx: number;
  target: TabDropTarget | null;
}

interface StripGeometry {
  paneId: PaneId;
  rect: DOMRect;
  /** 每个标签的水平中点，按标签栏里的先后顺序 */
  mids: { id: string; mid: number }[];
}

interface Geometry {
  strips: StripGeometry[];
  zone: DOMRect | null;
}

/** 位移不到这么多像素不算拖动，点击语义不被吞 */
const THRESHOLD = 4;
/** 内容区左右各这么宽的一带是分屏投放区 */
const EDGE_RATIO = 0.15;

function snapshot(): Geometry {
  const strips = [...document.querySelectorAll<HTMLElement>('[data-tab-strip]')].map(strip => ({
    paneId: strip.dataset.tabStrip!,
    rect: strip.getBoundingClientRect(),
    mids: [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')].map(el => {
      const box = el.getBoundingClientRect();
      return { id: el.dataset.tabId!, mid: box.left + box.width / 2 };
    }),
  }));
  const zone = document.querySelector<HTMLElement>('[data-tab-dropzone]');
  return { strips, zone: zone ? zone.getBoundingClientRect() : null };
}

function inside(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function hitTest(geometry: Geometry, tabId: string, x: number, y: number): TabDropTarget | null {
  for (const strip of geometry.strips) {
    if (!inside(strip.rect, x, y)) continue;
    // 插入位按「拿掉被拖标签之后」的下标算，reducer 的 reorder / moveToPane 认的就是这一套
    const index = strip.mids.filter(item => item.id !== tabId && x > item.mid).length;
    return { kind: 'strip', paneId: strip.paneId, index };
  }
  if (geometry.zone && inside(geometry.zone, x, y)) {
    const edge = geometry.zone.width * EDGE_RATIO;
    if (x <= geometry.zone.left + edge) return { kind: 'edge', side: 'left' };
    if (x >= geometry.zone.right - edge) return { kind: 'edge', side: 'right' };
  }
  return null;
}

export function useTabDrag(onDrop: (tabId: string, target: TabDropTarget) => void) {
  const [drag, setDrag] = useState<TabDragState | null>(null);
  const start = useRef({ x: 0, tabId: '', paneId: '', pinned: false, width: 0 });
  const geometry = useRef<Geometry>({ strips: [], zone: null });
  /** 越过阈值之前不算拖动，只是普通一次点击 */
  const moved = useRef(false);
  const current = useRef<TabDragState | null>(null);
  const latest = useLatest(onDrop);

  const finish = useRef((commit: boolean) => {
    window.removeEventListener('pointermove', onMove.current);
    window.removeEventListener('pointerup', onUp.current);
    window.removeEventListener('pointercancel', onCancel.current);
    window.removeEventListener('keydown', onKey.current);
    document.body.style.userSelect = '';
    const dropped = current.current;
    current.current = null;
    moved.current = false;
    setDrag(null);
    if (commit && dropped?.target) latest.current(dropped.tabId, dropped.target);
  });

  const onMove = useRef((e: PointerEvent) => {
    const from = start.current;
    if (!moved.current) {
      if (Math.abs(e.clientX - from.x) < THRESHOLD) return;
      moved.current = true;
      document.body.style.userSelect = 'none';
    }
    const next: TabDragState = {
      tabId: from.tabId,
      paneId: from.paneId,
      pinned: from.pinned,
      width: from.width,
      dx: e.clientX - from.x,
      target: hitTest(geometry.current, from.tabId, e.clientX, e.clientY),
    };
    current.current = next;
    setDrag(next);
  });

  const onUp = useRef(() => finish.current(true));
  const onCancel = useRef(() => finish.current(false));
  const onKey = useRef((e: KeyboardEvent) => {
    if (e.key === 'Escape') finish.current(false);
  });

  /** 绑在标签的 onPointerDown：只记起点与几何快照，拖不拖交给阈值判定 */
  const startDrag = useCallback((e: React.PointerEvent, tabId: string, paneId: PaneId, pinned: boolean) => {
    if (e.button !== 0) return;
    const element = (e.currentTarget as HTMLElement).getBoundingClientRect();
    moved.current = false;
    start.current = { x: e.clientX, tabId, paneId, pinned, width: element.width };
    geometry.current = snapshot();
    window.addEventListener('pointermove', onMove.current);
    window.addEventListener('pointerup', onUp.current);
    window.addEventListener('pointercancel', onCancel.current);
    window.addEventListener('keydown', onKey.current);
  }, []);

  // 卸载兜底：摘监听器 + 复位 body 样式，绝不把界面卡在不能选中文字的状态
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
    };
  }, []);

  return { drag, startDrag };
}
