/**
 * usePeekColumns — wiki 多栏并置的栏状态（局部关系图 · 预览栏）
 *
 * 点关系图上的节点不再整页跳转，而是在主栏右侧追加一个只读预览栏；栏区横向滚动，
 * 这只钩子只管「开了哪几栏、哪几栏被固定、滚到哪一栏」，UI 全在 WikiPageShell / PeekColumn。
 *
 * 两条纪律：
 * ① 同一个 rel 只入栈一次——再点只是滚过去定位，不重复开栏；
 * ② 窄屏（<1024px）整套不启用，节点点击退回原来的整页跳转，已开的栏在切窄时清空。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { OpenPeek, PeekOpenOptions } from './peekContext';

/** 栏宽与栏间距：多栏模式下主栏与预览栏等宽，CSS 与滚动计算共用同一组常量，别各写各的 */
export const COL_W = 480;
export const GAP = 16;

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
  pinned: Set<string>;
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
 * 前面隔着的是主栏加 index 个预览栏，各占 COL_W + GAP。栏区左侧那份 px-6 不算进来，
 * 定位后正好留作左边距。
 */
export function peekScrollLeft(index: number): number {
  return (index + 1) * (COL_W + GAP);
}

function matchWide(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(WIDE_QUERY).matches;
}

export function usePeekColumns(): PeekColumnsApi {
  const [open, setOpen] = useState<string[]>([]);
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  const [enabled, setEnabled] = useState(matchWide);
  const [anchor, setAnchor] = useState<PeekAnchor | null>(null);
  const seq = useRef(0);
  const stripRef = useRef<HTMLDivElement | null>(null);
  // 追加新栏后要等 DOM 有了那一栏再滚，所以滚动交给 effect，这里只记上一次的栏数
  const prevCount = useRef(0);

  const focusColumn = useCallback((index: number) => {
    const strip = stripRef.current;
    // jsdom 没有 Element.scrollTo
    if (!strip || typeof strip.scrollTo !== 'function') return;
    strip.scrollTo({ left: peekScrollLeft(index), behavior: 'smooth' });
  }, []);

  const openPeek = useCallback((rel: string, opts?: PeekOpenOptions) => {
    // 出处角标的「打开来源」带着块 id：栏开出来之后还要滚到那一段（见 WikiEditor 的 locate）
    if (opts?.blockId) {
      seq.current += 1;
      setAnchor({ rel, blockId: opts.blockId, seq: seq.current });
    }
    const existing = open.indexOf(rel);
    // 已经开着的：不重复入栈，直接滚过去
    if (existing !== -1) { focusColumn(existing); return; }
    setOpen(prev => (prev.includes(rel) ? prev : [...prev, rel]));
  }, [open, focusColumn]);

  const clearAnchor = useCallback(() => { setAnchor(null); }, []);

  const closePeek = useCallback((rel: string) => {
    setOpen(prev => prev.filter(r => r !== rel));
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
  }, [pinned]);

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
        setPinned(new Set());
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
      setOpen(prev => {
        for (let i = prev.length - 1; i >= 0; i--) {
          if (!pinned.has(prev[i])) return prev.filter((_, j) => j !== i);
        }
        return prev;
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, pinned]);

  return {
    open, pinned, enabled, openPeek, closePeek, togglePin, closeAll, focusColumn,
    anchor, clearAnchor, stripRef,
  };
}
