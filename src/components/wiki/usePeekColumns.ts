/**
 * usePeekColumns — wiki 多栏并置的栏状态（局部关系图 · 预览栏）
 *
 * 点关系图上的节点不再整页跳转，而是在主栏右侧追加一个只读预览栏；栏区横向滚动，
 * 这只钩子只管「开了哪几栏、哪几栏被固定、滚到哪一栏」，UI 全在 WikiPageShell / PeekColumn。
 *
 * 三条纪律：
 * ① 同一个 rel 只入栈一次——再点只是滚过去定位，不重复开栏；
 * ② 窄屏（<1024px）整套不启用，节点点击退回原来的整页跳转，已开的栏在切窄时清空；
 * ③ 栏宽不再定死：栏数越多每栏越窄（COL_MIN…COL_MAX 之间），右栏跟着降级让位，
 *    栏区能不横向滚就不横向滚。
 *
 * 另外记「聚焦栏」：右栏讲谁由它决定，不再永远讲主栏。null = 主栏。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { OpenPeek, PeekOpenOptions } from './peekContext';

/** 栏宽区间与栏间距：CSS 与滚动计算共用同一组常量，别各写各的 */
export const COL_MIN = 320;
export const COL_MAX = 640;
export const GAP = 16;
/** 栏区两侧的 px-6，算可用宽度时要扣掉 */
const STRIP_PAD = 48;

/** @deprecated 栏宽已改为按栏数自适应，用 PeekColumnsApi.colW；这里只留个下限别名免得旧引用炸掉 */
export const COL_W = COL_MIN;

/** 多栏并置只在宽屏成立，窄屏保持上下堆叠的老版面 */
export const WIDE_QUERY = '(min-width: 1024px)';

/** 开栏时要定位到的段落：seq 每次点角标都自增，同一段点两次也要重滚一趟 */
export interface PeekAnchor {
  rel: string;
  blockId: string;
  seq: number;
}

export interface PeekColumnsApi {
  /** 已打开的 rel，按打开顺序 */
  open: string[];
  readOnly: Set<string>;
  pinned: Set<string>;
  /** 聚焦栏（右栏讲谁）：null = 主栏 */
  focused: string | null;
  setFocused: (rel: string | null) => void;
  /** 当前每栏宽度（px）：按栏数与栏区可用宽度算出来的 */
  colW: number;
  /** 宽屏才为 true；false 时上层退回老版面 */
  enabled: boolean;
  openPeek: OpenPeek;
  /** 最近一次「打开来源」要定位的段落；没有就是 null */
  anchor: PeekAnchor | null;
  /** 定位完（或重试到底也没找着）就清掉，免得那一栏重建时又滚一次旧锚点 */
  clearAnchor: () => void;
  closePeek: (rel: string) => void;
  togglePin: (rel: string) => void;
  /** 只关未固定的栏 */
  closeAll: () => void;
  focusColumn: (index: number) => void;
  stripRef: RefObject<HTMLDivElement | null>;
}

/**
 * 第 index 个预览栏滚到左边时的 scrollLeft：等宽之后所有栏一个节拍，
 * 前面隔着的是主栏加 index 个预览栏，各占 colW + GAP。栏区左侧那份 px-6 不算进来，
 * 定位后正好留作左边距。
 */
export function peekScrollLeft(index: number, colW: number): number {
  return (index + 1) * (colW + GAP);
}

/**
 * 按栏区可用宽度均分出每栏的宽：放得下就铺满（封顶 COL_MAX，免得一栏时糊成一整屏），
 * 放不下就退到 COL_MIN 让栏区横向滚——那是第四栏起的天花板。
 * 量不到宽度（jsdom、还没挂载）时按下限走。
 */
export function columnWidth(stripWidth: number, count: number): number {
  if (!stripWidth || count < 1) return COL_MIN;
  const raw = Math.floor((stripWidth - STRIP_PAD - GAP * (count - 1)) / count);
  return Math.min(COL_MAX, Math.max(COL_MIN, raw));
}

function matchWide(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(WIDE_QUERY).matches;
}

export function usePeekColumns(): PeekColumnsApi {
  const [open, setOpen] = useState<string[]>([]);
  const [readOnly, setReadOnly] = useState<Set<string>>(() => new Set());
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  const [enabled, setEnabled] = useState(matchWide);
  const [anchor, setAnchor] = useState<PeekAnchor | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  // 栏区实测宽度：右栏降级也会改它，ResizeObserver 自然重算，不用另外通知
  const [stripWidth, setStripWidth] = useState(0);
  const seq = useRef(0);
  const stripRef = useRef<HTMLDivElement | null>(null);
  // 追加新栏后要等 DOM 有了那一栏再滚，所以滚动交给 effect，这里只记上一次的栏数
  const prevCount = useRef(0);

  const colW = columnWidth(stripWidth, open.length + 1);

  const focusColumn = useCallback((index: number) => {
    const strip = stripRef.current;
    // jsdom 没有 Element.scrollTo
    if (!strip || typeof strip.scrollTo !== 'function') return;
    strip.scrollTo({ left: peekScrollLeft(index, colW), behavior: 'smooth' });
  }, [colW]);

  const openPeek = useCallback((rel: string, opts?: PeekOpenOptions) => {
    if (opts?.readOnly) setReadOnly(prev => new Set(prev).add(rel));
    // 出处角标的「打开来源」带着块 id：栏开出来之后还要滚到那一段（见 WikiEditor 的 locate）
    if (opts?.blockId) {
      seq.current += 1;
      setAnchor({ rel, blockId: opts.blockId, seq: seq.current });
    }
    // 新开也好、已开着滚过去也好，用户接下来要看的就是这一栏：右栏跟着它走
    setFocused(rel);
    const existing = open.indexOf(rel);
    // 已经开着的：不重复入栈，直接滚过去
    if (existing !== -1) { focusColumn(existing); return; }
    setOpen(prev => (prev.includes(rel) ? prev : [...prev, rel]));
  }, [open, focusColumn]);

  const clearAnchor = useCallback(() => { setAnchor(null); }, []);

  const closePeek = useCallback((rel: string) => {
    setOpen(prev => prev.filter(r => r !== rel));
    setReadOnly(prev => {
      if (!prev.has(rel)) return prev;
      const next = new Set(prev);
      next.delete(rel);
      return next;
    });
    // 聚焦栏被关掉：右栏退回主栏，别继续讲一个已经不在的页
    setFocused(prev => (prev === rel ? null : prev));
    setPinned(prev => {
      if (!prev.has(rel)) return prev;
      const next = new Set(prev);
      next.delete(rel);
      return next;
    });
  }, []);

  const togglePin = useCallback((rel: string) => {
    setPinned(prev => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  }, []);

  const closeAll = useCallback(() => {
    setOpen(prev => prev.filter(rel => pinned.has(rel)));
    setReadOnly(prev => new Set([...prev].filter(rel => pinned.has(rel))));
    setFocused(prev => (prev && pinned.has(prev) ? prev : null));
  }, [pinned]);

  // 栏区宽度实测：右栏形态一变宽度就跟着变，观察器接住即可
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === 'undefined') return;
    setStripWidth(strip.clientWidth);
    const ro = new ResizeObserver(() => setStripWidth(strip.clientWidth));
    ro.observe(strip);
    return () => ro.disconnect();
  }, [enabled]);

  // 追加了一栏才滚（关栏、纯定位都不滚）
  useEffect(() => {
    if (open.length > prevCount.current) focusColumn(open.length - 1);
    prevCount.current = open.length;
  }, [open, focusColumn]);

  // 宽窄切换：窄屏不启用多栏，已开的栏一并清掉
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(WIDE_QUERY);
    const onChange = () => {
      setEnabled(mql.matches);
      if (!mql.matches) {
        setOpen([]);
        setReadOnly(new Set());
        setPinned(new Set());
        setFocused(null);
      }
    };
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  // Esc 关掉最右侧一个没固定的栏
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      for (let i = open.length - 1; i >= 0; i--) {
        if (!pinned.has(open[i])) { closePeek(open[i]); return; }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, pinned, open, closePeek]);

  return {
    open, readOnly, pinned, enabled, openPeek, closePeek, togglePin, closeAll, focusColumn,
    anchor, clearAnchor, stripRef, focused, setFocused, colW,
  };
}
