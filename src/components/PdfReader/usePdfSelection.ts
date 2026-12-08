/**
 * usePdfSelection — PDF 的划选：按下 / 拖动 / 松开换算成「第几页第几个字」，选区自己画（PdfPage 的叠加层）。
 *
 * 不用浏览器的文字选区：PDF 的字是一张图，原来盖一层透明 span 让浏览器去选，span 的字体和原文对不齐，
 * 选区会偏、拖着会跳段。现在拿 PDFium 给的每个字的框（pdfPageText）自己算：
 * - 按下：点落在哪个字前面（caretAt）就是起点；双击选词、三击选行；
 * - 拖动：每帧最多算一次终点，可以拖过页界；拖到阅读区上下边缘时自动滚；
 * - 松开：选中了字就把文字、位置（page:页:起-止）、上下文句子和弹层坐标报给阅读页（操作条由它出）。
 * Cmd+C 走 copy 事件（剪贴板带上出处），Esc 清掉选区（和操作条一起收）。
 *
 * 只在状态真变了时 setState；页面组件只收这一页的两个数字，拖选时只有起止所在的页重渲。
 */

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { SelectionParams } from '@/types/translation';
import { toContainerCoords } from '@/lib/selectionCoords';
import { copySelectionAsBookRef, writeTextAsBookRef } from '@/lib/readerCopy';
import { useLatest } from '@/hooks/useLatest';
import { pageAtY, type PdfLayout } from './pdfLayout';
import { caretAt, isOverText, lineRangeAt, rectsFor, wordAt, type PdfPageText } from './pdfPageText';
import type { PdfSpan } from './pdfHighlights';
import {
  isCollapsed, orderedCarets, pageSpan, selectionContext, selectionPosition, selectionText,
  type PdfCaret, type PdfSelection,
} from './pdfSelection';

/** 拖到离阅读区上下边多近开始自动滚 */
const EDGE_PX = 32;
/** 自动滚每帧最多滚多少 */
const MAX_AUTOSCROLL_PX = 24;

interface Options {
  rootRef: RefObject<HTMLDivElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** 装着所有页的那层（relative，高 = 全书总高） */
  pagesRef: RefObject<HTMLDivElement | null>;
  layout: PdfLayout | null;
  /** 显示倍数（CSS 像素 / PDF 点），和页面叠加层的缩放同一个数 */
  scale: number;
  textCache: Map<number, PdfPageText>;
  bookId: string;
  onSelect?: (params: SelectionParams) => void;
  /** 没划出字的单击（视口坐标）：阅读器拿去判是不是点在已有的高亮上 */
  onClick?: (clientX: number, clientY: number) => void;
}

function sameSel(a: PdfSelection | null, b: PdfSelection | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.anchor.page === b.anchor.page && a.anchor.index === b.anchor.index
    && a.focus.page === b.focus.page && a.focus.index === b.focus.index;
}

export function usePdfSelection({ rootRef, scrollRef, pagesRef, layout, scale, textCache, bookId, onSelect, onClick }: Options) {
  const [selection, setSelectionState] = useState<PdfSelection | null>(null);
  const selRef = useRef<PdfSelection | null>(null);
  const layoutRef = useLatest(layout);
  const scaleRef = useLatest(scale);
  const onSelectRef = useLatest(onSelect);
  const onClickRef = useLatest(onClick);

  const setSelection = useCallback((next: PdfSelection | null) => {
    if (sameSel(selRef.current, next)) return;
    selRef.current = next;
    setSelectionState(next);
  }, []);

  const textAt = useCallback((page: number) => textCache.get(page), [textCache]);

  /** 视口坐标 → 哪一页、页上的 PDF 点 */
  const locate = useCallback((clientX: number, clientY: number) => {
    const pages = pagesRef.current;
    const lay = layoutRef.current;
    if (!pages || !lay || lay.tops.length === 0) return null;
    const box = pages.getBoundingClientRect();
    const y = clientY - box.top;
    const page = pageAtY(lay, y);
    const scale = scaleRef.current;
    if (!(scale > 0)) return null;
    const left = box.width / 2 - lay.widths[page] / 2;
    return { page, x: (clientX - box.left - left) / scale, y: (y - lay.tops[page]) / scale };
  }, [pagesRef, layoutRef, scaleRef]);

  const caretFrom = useCallback((clientX: number, clientY: number): PdfCaret | null => {
    const at = locate(clientX, clientY);
    if (!at) return null;
    const pt = textCache.get(at.page);
    if (!pt) return null;
    const index = caretAt(pt, at.x, at.y);
    return index === null ? null : { page: at.page, index };
  }, [locate, textCache]);

  /** 几段字在视口里的矩形（每行一块；只要和阅读区视野相交的部分），给弹层定位、点中判断用 */
  const clientRects = useCallback((spans: readonly PdfSpan[], clipToView = true) => {
    const pages = pagesRef.current;
    const lay = layoutRef.current;
    const scroller = scrollRef.current;
    const scale = scaleRef.current;
    const out: { left: number; top: number; right: number; bottom: number; pageLeft: number; pageRight: number }[] = [];
    if (!pages || !lay || !scroller || !(scale > 0)) return out;
    const box = pages.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    for (const span of spans) {
      const pt = textCache.get(span.page);
      if (!pt || span.page >= lay.tops.length) continue;
      const pageLeft = box.left + box.width / 2 - lay.widths[span.page] / 2;
      const pageTop = box.top + lay.tops[span.page];
      for (const r of rectsFor(pt, span.start, Math.min(span.end, pt.count))) {
        const rt = pageTop + r.y * scale;
        const rb = rt + r.h * scale;
        if (clipToView && (rb < view.top || rt > view.bottom)) continue;
        out.push({
          left: pageLeft + r.x * scale,
          right: pageLeft + (r.x + r.w) * scale,
          top: clipToView ? Math.max(rt, view.top) : rt,
          bottom: clipToView ? Math.min(rb, view.bottom) : rb,
          pageLeft,
          pageRight: pageLeft + lay.widths[span.page],
        });
      }
    }
    return out;
  }, [pagesRef, layoutRef, scaleRef, scrollRef, textCache]);

  /** 选区在视口里的外框（只算看得见的部分），给操作条定位 */
  const selectionClientRect = useCallback((sel: PdfSelection) => {
    const [from, to] = orderedCarets(sel);
    const spans: PdfSpan[] = [];
    for (let page = from.page; page <= to.page; page++) {
      const pt = textCache.get(page);
      const span = pt && pageSpan(sel, page, pt.count);
      if (span) spans.push({ page, start: span[0], end: span[1] });
    }
    const rects = clientRects(spans);
    if (rects.length === 0) return null;
    const left = Math.min(...rects.map(r => r.left));
    const right = Math.max(...rects.map(r => r.right));
    const top = Math.min(...rects.map(r => r.top));
    const bottom = Math.max(...rects.map(r => r.bottom));
    return { left, top, bottom, width: right - left };
  }, [clientRects, textCache]);

  /** 松手：选中了字就报给阅读页 */
  const commit = useCallback((sel: PdfSelection | null) => {
    const report = onSelectRef.current;
    const root = rootRef.current;
    if (!report || !root || !sel || isCollapsed(sel)) return;
    const selectedText = selectionText(sel, textAt);
    if (!selectedText) return;
    const rect = selectionClientRect(sel);
    if (!rect) return;
    report({
      cfiRange: selectionPosition(sel),
      selectedText,
      contextSentence: selectionContext(sel, textAt, selectedText),
      ...toContainerCoords(rect, root.getBoundingClientRect()),
    });
  }, [onSelectRef, rootRef, textAt, selectionClientRect]);

  // ── 拖动 ────────────────────────────────────────────────────────────────
  /** fixed：双击 / 三击选好的词或行，松手前不随指针改（松手时才报，免得和阅读页「按下即关操作条」打架） */
  const dragRef = useRef<{ anchor: PdfCaret; x: number; y: number; frame: number; fixed?: boolean } | null>(null);

  const stopDrag = useCallback(() => {
    const drag = dragRef.current;
    if (drag) cancelAnimationFrame(drag.frame);
    dragRef.current = null;
  }, []);

  useEffect(() => {
    /** 每帧一次：贴边自动滚，再按指针位置更新终点 */
    const tick = () => {
      const drag = dragRef.current;
      const scroller = scrollRef.current;
      if (!drag || !scroller) return;
      const view = scroller.getBoundingClientRect();
      let delta = 0;
      if (drag.y < view.top + EDGE_PX) delta = -Math.min(MAX_AUTOSCROLL_PX, view.top + EDGE_PX - drag.y);
      else if (drag.y > view.bottom - EDGE_PX) delta = Math.min(MAX_AUTOSCROLL_PX, drag.y - (view.bottom - EDGE_PX));
      if (delta) scroller.scrollTop += delta;
      const focus = caretFrom(drag.x, drag.y);
      if (focus) setSelection({ anchor: drag.anchor, focus });
      drag.frame = delta ? requestAnimationFrame(tick) : 0;
    };
    const onMove = (event: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.fixed) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (!drag.frame) drag.frame = requestAnimationFrame(tick);
    };
    const onUp = (event: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      stopDrag();
      const sel = selRef.current;
      if (isCollapsed(sel)) {
        setSelection(null);
        if (!drag.fixed) onClickRef.current?.(event.clientX, event.clientY);
      } else commit(sel);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      stopDrag();
    };
  }, [scrollRef, caretFrom, stopDrag, commit, setSelection, onClickRef]);

  const onMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // 不让浏览器开始它自己的选区 / 拖图；焦点放到阅读器上（Cmd+C、Esc 要它收）
    event.preventDefault();
    rootRef.current?.focus({ preventScroll: true });
    const caret = caretFrom(event.clientX, event.clientY);
    if (!caret) { stopDrag(); setSelection(null); return; }
    if (event.detail >= 2) {
      const pt = textCache.get(caret.page)!;
      const [start, end] = event.detail === 2 ? wordAt(pt, caret.index) : lineRangeAt(pt, caret.index);
      const sel = { anchor: { page: caret.page, index: start }, focus: { page: caret.page, index: end } };
      setSelection(sel);
      dragRef.current = { anchor: sel.anchor, x: event.clientX, y: event.clientY, frame: 0, fixed: true };
      return;
    }
    if (event.shiftKey && selRef.current) {
      // Shift+点：从原来的起点延到这里
      const sel = { anchor: selRef.current.anchor, focus: caret };
      setSelection(sel);
      dragRef.current = { anchor: sel.anchor, x: event.clientX, y: event.clientY, frame: 0 };
      return;
    }
    setSelection({ anchor: caret, focus: caret });
    dragRef.current = { anchor: caret, x: event.clientX, y: event.clientY, frame: 0 };
  }, [rootRef, caretFrom, textCache, stopDrag, setSelection]);

  // ── 指针形状：压在字上显示文本光标（每帧最多判一次，直接改样式不走渲染） ──────────
  const hoverFrame = useRef(0);
  const hoverAt = useRef({ x: 0, y: 0 });
  const onMouseMove = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    hoverAt.current = { x: event.clientX, y: event.clientY };
    if (hoverFrame.current) return;
    hoverFrame.current = requestAnimationFrame(() => {
      hoverFrame.current = 0;
      const pages = pagesRef.current;
      if (!pages) return;
      let text = !!dragRef.current;
      if (!text) {
        const at = locate(hoverAt.current.x, hoverAt.current.y);
        const pt = at ? textCache.get(at.page) : undefined;
        text = !!(at && pt && isOverText(pt, at.x, at.y));
      }
      pages.style.cursor = text ? 'text' : '';
    });
  }, [pagesRef, locate, textCache]);
  useEffect(() => () => cancelAnimationFrame(hoverFrame.current), []);

  // ── 复制 ────────────────────────────────────────────────────────────────
  const copyText = useCallback(() => {
    const sel = selRef.current;
    if (!sel || isCollapsed(sel)) return null;
    const text = selectionText(sel, textAt);
    return text ? { text, position: selectionPosition(sel) } : null;
  }, [textAt]);

  /** copy 事件（Cmd+C、菜单的「拷贝」）：剪贴板带上出处 */
  const copiedRef = useRef(false);
  const onCopy = useCallback((event: React.ClipboardEvent) => {
    const picked = copyText();
    if (!picked) return;
    if (writeTextAsBookRef(event.clipboardData, picked.text, bookId, picked.position)) {
      event.preventDefault();
      copiedRef.current = true;
    }
  }, [copyText, bookId]);

  // 没有浏览器选区时「拷贝」默认是灰的：beforecopy 里拦一下，告诉浏览器这里有东西可拷
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const enable = (event: Event) => { if (selRef.current && !isCollapsed(selRef.current)) event.preventDefault(); };
    root.addEventListener('beforecopy', enable);
    return () => root.removeEventListener('beforecopy', enable);
  }, [rootRef]);

  // Esc 清选区：挂在 window 的捕获阶段。阅读页的 Esc 链（先收操作条 / 气泡）也在那儿，嵌入时还会截断传播，
  // 挂在阅读器根上就轮不到；这里不拦也不截，选区和操作条同一下收掉
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !selRef.current) return;
      const root = rootRef.current;
      const active = document.activeElement;
      if (root && active && active !== document.body && !root.contains(active)) return;
      stopDrag();
      setSelection(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [rootRef, stopDrag, setSelection]);

  /** 阅读器根上的按键：Cmd+C 万一没触发 copy 事件，用剪贴板接口补一次。处理了返回 true */
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && selRef.current) {
      copiedRef.current = false;
      setTimeout(() => {
        if (copiedRef.current) return;
        const picked = copyText();
        if (picked) void copySelectionAsBookRef({ selectedText: picked.text, cfiRange: picked.position }, bookId);
      }, 0);
    }
    return false;
  }, [setSelection, copyText, bookId]);

  const clear = useCallback(() => { stopDrag(); setSelection(null); }, [stopDrag, setSelection]);

  return { selection, onMouseDown, onMouseMove, onCopy, onKeyDown, clear, locate, clientRects };
}
