/**
 * useReaderHighlights — 阅读页的高亮与笔记：操作条上的「高亮」「笔记」、点已有高亮出的浮条、笔记卡片、笔记浮层。
 *
 * 数据走 useBookHighlights（摘录页）；这里管交互状态和两种阅读器的差别：
 * - 文章：正文自己画（ArticleReader 的 highlights），锚点、跳转走 nonEpubReaderRef；
 * - EPUB：epubjs 的批注层画，锚点用 getHighlightRect，跳转用 displayToCfi。
 * PDF / 纯文本画不了高亮，`supported` 为 false，操作条照旧给「摘录」。
 *
 * 交互约定（见原型「阅读页高亮与笔记」）：
 * - 「高亮」= 用上次的颜色涂上，同时写进摘录页；「笔记」= 先涂上再开笔记卡片，卡片上取消就连这次的高亮一起撤掉；
 * - 同一时间只开一张卡（浮条或笔记卡片），笔记浮层与 EPUB 的目录 / 设置互斥。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useBookHighlights } from '@/hooks/useBookHighlights';
import { copySelectionAsBookRef } from '@/lib/readerCopy';
import { resolveHighlightColor } from '@/lib/highlightStyles';
import {
  DEFAULT_HIGHLIGHT_COLOR, isHighlightColor,
  type HighlightColor,
} from '@/services/wiki/highlights';
import type { EpubHighlightStyle } from '@/hooks/useEpub';
import type { Book } from '@/types/book';
import type { BubbleState } from '@/types/translation';
import type { HighlightAnchor, ReaderHandle } from '@/types/reader';

/** 上次用的颜色记在本机（下次「高亮」直接用它），读写失败就退回默认黄 */
const LAST_COLOR_KEY = 'reader.highlightColor';

function readLastColor(): HighlightColor {
  try {
    const saved = localStorage.getItem(LAST_COLOR_KEY);
    return isHighlightColor(saved) ? saved : DEFAULT_HIGHLIGHT_COLOR;
  } catch {
    return DEFAULT_HIGHLIGHT_COLOR;
  }
}

/** 涂上之后收起选区，不然蓝色的选区盖着刚涂的颜色（EPUB 的选区在它的 iframe 里） */
function clearSelection(root: HTMLElement | null) {
  window.getSelection()?.removeAllRanges();
  root?.querySelectorAll('iframe').forEach(frame => {
    try { frame.contentWindow?.getSelection()?.removeAllRanges(); } catch { /* 跨源的 iframe 管不着 */ }
  });
}

/** EPUB 正文离阅读区左右边的留白（弹层不超出正文） */
const EPUB_COLUMN_INSET = 24;

export interface HighlightCardState {
  id: string;
  /** menu：点已有高亮出的浮条；note：笔记卡片 */
  mode: 'menu' | 'note';
  /** 刚用「笔记」新建的高亮：卡片上取消就连高亮一起撤掉 */
  fresh?: boolean;
}

export function useReaderHighlights({ book, isTransient, bubble, closeBubble, nonEpubReaderRef, contentAreaRef, epub }: {
  book: Book | undefined;
  isTransient: boolean;
  bubble: BubbleState;
  closeBubble: () => void;
  nonEpubReaderRef: RefObject<ReaderHandle | null>;
  contentAreaRef: RefObject<HTMLDivElement | null>;
  epub: {
    ready: boolean;
    addHighlight: (cfiRange: string, id: string, opts?: EpubHighlightStyle) => void;
    removeHighlight: (cfiRange: string) => void;
    getHighlightRect: (cfiRange: string) => { x: number; y: number; yBottom: number } | null;
    displayToCfi: (cfiRange: string) => Promise<void>;
  };
}) {
  const isEpub = book?.format === 'epub';
  const supported = !isTransient && (isEpub || book?.format === 'article' || book?.format === 'pdf');
  const { highlights, add, change } = useBookHighlights(book, supported);
  const [card, setCard] = useState<HighlightCardState | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [lastColor, setLastColor] = useState(readLastColor);

  const rememberColor = useCallback((color: HighlightColor) => {
    setLastColor(color);
    try { localStorage.setItem(LAST_COLOR_KEY, color); } catch { /* 记不住就下次再选 */ }
  }, []);

  const find = useCallback((id: string) => highlights.find(h => h.id === id), [highlights]);

  // ── 新建：操作条上的「高亮」「笔记」 ────────────────────────────────────
  const fromSelection = useCallback((withNote: boolean) => {
    const { selectedText, cfiRange } = bubble;
    if (!selectedText?.trim() || !cfiRange) return;
    closeBubble();
    clearSelection(contentAreaRef.current);
    nonEpubReaderRef.current?.clearSelection?.();
    const id = add({ text: selectedText, position: cfiRange, color: lastColor });
    if (id && withNote) setCard({ id, mode: 'note', fresh: true });
  }, [bubble, closeBubble, contentAreaRef, nonEpubReaderRef, add, lastColor]);

  const highlightSelection = useCallback(() => fromSelection(false), [fromSelection]);
  const noteSelection = useCallback(() => fromSelection(true), [fromSelection]);

  // ── 卡片 ────────────────────────────────────────────────────────────────
  /** 最近一次开浮条的时刻：EPUB 点正文的「空白处」判定要让它一拍（见 dismissMenuFromPageClick） */
  const openedAtRef = useRef(0);
  /** 再点开着浮条的那处高亮：浮条原地不动，不重开一遍（否则会闪一下、重放一次弹出） */
  const openMenu = useCallback((id: string) => {
    openedAtRef.current = performance.now();
    closeBubble();
    setCard(current => (current?.id === id && current.mode === 'menu' ? current : { id, mode: 'menu' }));
  }, [closeBubble]);
  const openNote = useCallback((id: string) => { closeBubble(); setCard({ id, mode: 'note' }); }, [closeBubble]);
  const closeCard = useCallback(() => setCard(null), []);
  /** 翻页了：浮条跟着收起（笔记卡片里可能写着字，留着） */
  const dismissMenu = useCallback(() => setCard(current => (current?.mode === 'menu' ? null : current)), []);
  /**
   * EPUB 点了正文：点击在 iframe 里，阅读区外面的「点外面就收起」听不到，由阅读器转过来。
   * 点的正好是一处高亮时，同一下点击还会开它的浮条，两者先后不定：等这一拍过去，期间没开过浮条才收。
   */
  const dismissMenuFromPageClick = useCallback(() => {
    const at = performance.now();
    setTimeout(() => { if (openedAtRef.current < at) dismissMenu(); }, 0);
  }, [dismissMenu]);

  const setColor = useCallback((id: string, color: HighlightColor) => {
    rememberColor(color);
    void change(id, { kind: 'color', color });
  }, [change, rememberColor]);

  const saveNote = useCallback((id: string, note: string) => {
    setCard(null);
    void change(id, { kind: 'note', note });
  }, [change]);

  /** 笔记卡片上的取消：刚为写笔记新建的高亮一并撤掉，不留误操作的色块 */
  const cancelNote = useCallback(() => {
    if (card?.fresh) void change(card.id, { kind: 'delete' });
    setCard(null);
  }, [card, change]);

  const remove = useCallback((id: string) => {
    setCard(null);
    void change(id, { kind: 'delete' });
  }, [change]);

  const copy = useCallback((id: string) => {
    const h = find(id);
    setCard(null);
    if (h) void copySelectionAsBookRef({ selectedText: h.paragraphs.join('\n'), cfiRange: h.position }, book?.id);
  }, [find, book?.id]);

  /** 笔记浮层里点一条：回到原文那一处 */
  const reveal = useCallback((id: string) => {
    const h = find(id);
    if (!h) return;
    if (isEpub) void epub.displayToCfi(h.position);
    else nonEpubReaderRef.current?.revealHighlight?.(id);
  }, [find, isEpub, epub, nonEpubReaderRef]);

  /** 视口坐标上压着哪一处文章高亮（EPUB 的高亮点在 iframe 里，阅读区外面的监听碰不到，不用判） */
  const hitTest = useCallback(
    (x: number, y: number) => (isEpub ? null : nonEpubReaderRef.current?.highlightAt?.(x, y) ?? null),
    [isEpub, nonEpubReaderRef],
  );

  /** 弹层锚点（阅读区容器坐标）；这一处不在当前视图里返回 null */
  const anchorOf = useCallback((id: string): HighlightAnchor | null => {
    const h = find(id);
    if (!h) return null;
    if (!isEpub) return nonEpubReaderRef.current?.highlightAnchor?.(id) ?? null;
    const rect = epub.getHighlightRect(h.position);
    const width = contentAreaRef.current?.clientWidth ?? 0;
    if (!rect || !width) return null;
    return { ...rect, lastLineLeft: EPUB_COLUMN_INSET, left: EPUB_COLUMN_INSET, right: width - EPUB_COLUMN_INSET };
  }, [find, isEpub, epub, nonEpubReaderRef, contentAreaRef]);

  // ── EPUB：把高亮画到批注层，改了颜色 / 笔记就重画那一处 ─────────────────
  const drawnRef = useRef(new Map<string, { position: string; signature: string }>());
  const { ready: epubReady, addHighlight, removeHighlight } = epub;
  useEffect(() => {
    if (!isEpub || !epubReady) return;
    const drawn = drawnRef.current;
    const live = new Set<string>();
    for (const h of highlights) {
      live.add(h.id);
      const signature = `${h.color}|${h.note ? 1 : 0}`;
      const prev = drawn.get(h.id);
      if (prev?.signature === signature && prev.position === h.position) continue;
      if (prev) removeHighlight(prev.position);
      addHighlight(h.position, h.id, {
        fill: resolveHighlightColor(h.color),
        underline: h.note ? resolveHighlightColor(h.color, 'line') : undefined,
        onClick: () => openMenu(h.id),
      });
      drawn.set(h.id, { position: h.position, signature });
    }
    for (const [id, { position }] of drawn) {
      if (live.has(id)) continue;
      removeHighlight(position);
      drawn.delete(id);
    }
  }, [isEpub, epubReady, highlights, addHighlight, removeHighlight, openMenu]);

  // 卡片指着的高亮没了（删掉、摘录页里被手改掉）就收起
  useEffect(() => {
    if (card && !find(card.id)) setCard(null);
  }, [card, find]);

  return {
    supported,
    highlights: supported ? highlights : [],
    card, panelOpen, setPanelOpen,
    highlightSelection, noteSelection,
    openMenu, openNote, closeCard, dismissMenu, dismissMenuFromPageClick, hitTest,
    setColor, saveNote, cancelNote, remove, copy, reveal, anchorOf,
  };
}

export type ReaderHighlights = ReturnType<typeof useReaderHighlights>;
