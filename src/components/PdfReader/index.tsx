/**
 * PdfReader — PDF 的连续滚动阅读器。
 *
 * 2026-12-05 起换成 PDFium 后台线程（services/pdf/pdfiumClient）：解析、画页、抽文字、查找都不在界面线程上，
 * 原来 pdf.js 在界面线程上画页，打开一本书、拖宽窄时会整屏卡住。这边只做三件事：
 * 1. 排版：页面尺寸一开文档就全知道，按倍数算出每页的位置（pdfLayout），只挂视野附近几页；
 * 2. 尺寸变化（拖宽窄、面板开合、缩放）时，页框和文字层立刻跟着变，位图先用 CSS 拉着，停下 150ms 后才按新倍数重画；
 * 3. 贴图：后台线程转交来的 ImageBitmap 直接放进 canvas。
 */

import './pdfReader.css';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { PdfPage } from './PdfPage';
import { PdfThumbnails } from './PdfThumbnails';
import { PdfToolbar, type PdfFindState } from './PdfToolbar';
import { fitScale, steppedScale, type PdfZoom } from './pdfZoom';
import { currentPageAt, layoutPages, PAGE_GAP, pageAtY, renderScaleFor, visibleRange, type PdfLayout } from './pdfLayout';
import { parsePosition, parsePdfRange, formatPagePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { Book } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { isDesktop } from '@/services/env';
import { LoadingVeil } from '@/components/LoadingVeil';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';
import { openPdf, PdfCancelled, PRIORITY_NEARBY, PRIORITY_VISIBLE, type PdfDocHandle, type PdfRequest } from '@/services/pdf/pdfiumClient';
import { buildPageText, rectsFor, type PdfPageText } from './pdfPageText';
import { pageSpan } from './pdfSelection';
import { groupByPage, highlightPages, resolveHighlight, type PdfHighlightItem, type PdfSpan } from './pdfHighlights';
import type { Highlight } from '@/services/wiki/highlights';
import { usePdfSelection } from './usePdfSelection';
import { getProgress } from '@/stores/entityCache';
import { useLatest } from '@/hooks/useLatest';

/** 尺寸停下来多久才按新倍数重画位图 */
const RERENDER_SETTLE_MS = 150;
/** 滚动容器左右留白（px-4） */
const SIDE_PADDING = 16;
/** 查找框停手多久才开始整本找 */
const FIND_DEBOUNCE_MS = 250;

interface PdfReaderProps {
  book: Book;
  onProgress: (position: string, percent: number) => void;
  onSelect?: (params: SelectionParams) => void;
  /** 这本书的高亮与笔记（摘录页里带位置的条目）；不给就不画 */
  highlights?: Highlight[];
  /** 浮条 / 笔记卡片正开着的那一处：页边笔记标记不出悬停预览 */
  activeHighlightId?: string | null;
  /** 点中已有的高亮（开浮条） */
  onHighlightClick?: (id: string) => void;
  /** 点页边的笔记标记（开笔记卡片） */
  onNoteMarkerClick?: (id: string) => void;
  /** 工具栏上的「笔记 N」：打开这本书全部高亮与笔记 */
  notes?: { open: boolean; count: number; onToggle: () => void };
}

const NO_HIGHLIGHTS: PdfHighlightItem[] = [];

/** value 停住 ms 毫秒后才跟上；从 0（还没量到）变成有值时立刻跟上 */
function useSettled(value: number, ms: number): number {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    if (!settled) { setSettled(value); return; }
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, settled, ms]);
  return settled;
}

/** 一页排好行的字：缓存里有就用，没有就找后台线程要（看得见的优先级），抽不出字（扫描页）给 null */
async function loadPageText(doc: PdfDocHandle, cache: Map<number, PdfPageText>, index: number): Promise<PdfPageText | null> {
  const cached = cache.get(index);
  if (cached) return cached;
  try {
    const built = buildPageText(await doc.text(index, PRIORITY_VISIBLE).promise);
    cache.set(index, built);
    return built;
  } catch {
    return null;
  }
}

/** 视野顶边落在哪页、在那页里的比例：倍数一变按它把视野放回原处 */
interface ScrollAnchor {
  page: number;
  frac: number;
}

function anchorOf(layout: PdfLayout, scrollTop: number): ScrollAnchor {
  const page = pageAtY(layout, scrollTop);
  const height = layout.heights[page] || 1;
  return { page, frac: (scrollTop - layout.tops[page]) / height };
}

export const PdfReader = forwardRef<ReaderHandle, PdfReaderProps>(
  ({ book, onProgress, onSelect, highlights, activeHighlightId, onHighlightClick, onNoteMarkerClick, notes }, ref) => {
    const { t } = useTranslation('reader');
    const rootRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const pagesRef = useRef<HTMLDivElement>(null);
    const [doc, setDoc] = useState<PdfDocHandle | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [zoom, setZoom] = useState<PdfZoom>('width');
    const [box, setBox] = useState({ width: 0, height: 0 });
    const [scrollTop, setScrollTop] = useState(0);
    const [thumbs, setThumbs] = useState(false);
    const [find, setFind] = useState<PdfFindState | null>(null);
    const [findFocusSeq, setFindFocusSeq] = useState(0);
    const findReqRef = useRef<PdfRequest<number[]> | null>(null);

    // ── 开文档：读文件 → 转交给后台线程 ─────────────────────────────────────
    useEffect(() => {
      let cancelled = false;
      let opened: PdfDocHandle | null = null;
      setDoc(null);
      setError(null);
      (async () => {
        try {
          if (!isDesktop()) throw new Error(t('pdf.desktopOnly'));
          const { readFile } = await import('@/platform');
          const bytes = await readFile(resolveBookPath(book, useWikiStore.getState().root));
          const buffer = (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer
            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as ArrayBuffer;
          const handle = await openPdf(buffer);
          if (cancelled) { handle.close(); return; }
          opened = handle;
          setDoc(handle);
        } catch (e) {
          if (!cancelled) setError(String(e instanceof Error ? e.message : e));
        }
      })();
      return () => {
        cancelled = true;
        opened?.close();
      };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [book.id, book.filePath, book.relPath]);

    // 每本书一份字的缓存（页挂上卸下不重抽；划选、复制都从这里读）
    const textCache = useMemo(() => new Map<number, PdfPageText>(), [doc]);

    // ── 量阅读区：滚动容器一直挂着，开文档前就量好，第一张图就按真实宽度画 ─────────
    useLayoutEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const apply = () => setBox(prev => {
        const width = Math.max(0, el.clientWidth - SIDE_PADDING * 2);
        const height = Math.max(0, el.clientHeight - PAGE_GAP * 2);
        return prev.width === width && prev.height === height ? prev : { width, height };
      });
      apply();
      const obs = new ResizeObserver(apply);
      obs.observe(el);
      return () => obs.disconnect();
    }, []);

    const first = doc?.pages[0];
    const scale = first && box.width > 0 ? fitScale(zoom, box, first) : 0;
    const settledScale = useSettled(scale, RERENDER_SETTLE_MS);
    const layout = useMemo(() => (doc && scale > 0 ? layoutPages(doc.pages, scale) : null), [doc, scale]);
    const viewport = box.height + PAGE_GAP * 2;

    // ── 划选（按字形坐标自己算，见 usePdfSelection） ─────────────────────────
    // 没划出字的单击交给高亮的点中判断（它要用到选区钩子给的坐标换算，定义在后面，经 ref 转一手）
    const clickRef = useRef<((x: number, y: number) => void) | null>(null);
    const onPdfClick = useCallback((x: number, y: number) => clickRef.current?.(x, y), []);
    const pdfSel = usePdfSelection({ rootRef, scrollRef, pagesRef, layout, scale, textCache, bookId: book.id, onSelect, onClick: onPdfClick });
    const { selection } = pdfSel;
    // 换书 / 重开文档：旧选区作废
    const clearSel = pdfSel.clear;
    useEffect(() => { clearSel(); }, [doc, clearSel]);

    // ── 倍数一变：视野按原来那页的同一位置放回去 ─────────────────────────────
    const anchorRef = useRef<ScrollAnchor | null>(null);
    const layoutRef = useRef<PdfLayout | null>(null);
    useLayoutEffect(() => {
      const el = scrollRef.current;
      const prev = layoutRef.current;
      layoutRef.current = layout;
      if (!el || !layout || !prev || prev === layout) return;
      const anchor = anchorRef.current ?? anchorOf(prev, el.scrollTop);
      const page = Math.min(anchor.page, layout.tops.length - 1);
      el.scrollTop = layout.tops[page] + anchor.frac * layout.heights[page];
      setScrollTop(el.scrollTop);
    }, [layout]);

    // ── 滚动：每帧最多更新一次 ──────────────────────────────────────────────
    const scrollFrame = useRef(0);
    const onScroll = useCallback(() => {
      if (scrollFrame.current) return;
      scrollFrame.current = requestAnimationFrame(() => {
        scrollFrame.current = 0;
        const el = scrollRef.current;
        if (!el) return;
        setScrollTop(el.scrollTop);
        const current = layoutRef.current;
        if (current) anchorRef.current = anchorOf(current, el.scrollTop);
      });
    }, []);
    useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

    const scrollToPage = useCallback((page: number, smooth = false) => {
      const el = scrollRef.current;
      const current = layoutRef.current;
      if (!el || !current) return false;
      const index = Math.max(0, Math.min(page - 1, current.tops.length - 1));
      const top = Math.max(0, current.tops[index] - PAGE_GAP / 2);
      anchorRef.current = anchorOf(current, top);
      el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
      setScrollTop(top);
      return true;
    }, []);

    // ── 恢复上次读到的页（只在第一次排好版时） ────────────────────────────────
    const initialPositionApplied = useRef(false);
    useLayoutEffect(() => {
      if (!layout || initialPositionApplied.current) return;
      initialPositionApplied.current = true;
      // 进度现取（不订阅，存进度不让阅读器重渲）
      const pos = getProgress(book.id)?.position ?? book.progress?.cfiPosition;
      const parsed = pos ? parsePosition(pos) : null;
      if (parsed?.type === 'page' && parsed.page > 1) scrollToPage(parsed.page);
    }, [layout, book.id, scrollToPage]);

    const numPages = doc?.pages.length ?? 0;
    const currentPage = layout ? currentPageAt(layout, scrollTop, viewport) + 1 : 1;
    const currentPageRef = useLatest(currentPage);

    useEffect(() => {
      if (!numPages) return;
      onProgress(formatPagePosition(currentPage), Math.round((currentPage / numPages) * 100));
    }, [currentPage, numPages, onProgress]);

    // ── 缩放 ─────────────────────────────────────────────────────────────────
    const setZoomMode = useCallback((next: PdfZoom) => setZoom(next), []);
    const zoomStep = useCallback((direction: 1 | -1) => {
      setZoom(steppedScale(scale || 1, direction));
    }, [scale]);

    // ── 文档内查找：后台线程整本找，跳到当前页之后最近的命中页 ──────────────────
    const findTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const runFind = useCallback((query: string) => {
      findReqRef.current?.cancel();
      findReqRef.current = null;
      clearTimeout(findTimer.current);
      setFind({ query, pages: query.trim() ? null : [], at: 0 });
      if (!doc || !query.trim()) return;
      // 边打边找：停手 250ms 再整本找一遍（PDFium 正在找的那一趟停不下来，别每个字都排一趟）
      findTimer.current = setTimeout(() => {
        const req = doc.search(query.trim());
        findReqRef.current = req;
        req.promise.then(found => {
          if (findReqRef.current !== req) return;
          const pages = found.map(index => index + 1);
          const at = Math.max(0, pages.findIndex(page => page >= currentPageRef.current));
          setFind({ query, pages, at });
          if (pages.length > 0) scrollToPage(pages[at]);
        }, error => {
          if (error instanceof PdfCancelled || findReqRef.current !== req) return;
          setFind({ query, pages: [], at: 0 });
        });
      }, FIND_DEBOUNCE_MS);
    }, [doc, scrollToPage]);

    const stepFind = useCallback((direction: 1 | -1) => {
      if (!find?.pages?.length) return;
      const at = (find.at + direction + find.pages.length) % find.pages.length;
      setFind({ ...find, at });
      scrollToPage(find.pages[at]);
    }, [find, scrollToPage]);

    const closeFind = useCallback(() => {
      clearTimeout(findTimer.current);
      findReqRef.current?.cancel();
      findReqRef.current = null;
      setFind(null);
    }, []);
    useEffect(() => () => { clearTimeout(findTimer.current); findReqRef.current?.cancel(); }, []);

    const jumpToPage = useCallback((page: number) => { scrollToPage(page); }, [scrollToPage]);

    // ── 跳到一段字（摘录、引用的角标点回来）：滚到那一行放在视野上部，闪一下 ─────────
    const [flash, setFlash] = useState<{ page: number; start: number; end: number } | null>(null);
    const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(flashTimer.current), []);
    const pageText = useCallback(
      (index: number) => (doc ? loadPageText(doc, textCache, index) : Promise.resolve(null)),
      [doc, textCache],
    );
    const revealRange = useCallback(async (page: number, start: number, end: number) => {
      const el = scrollRef.current;
      const current = layoutRef.current;
      if (!el || !current || page < 0 || page >= current.tops.length) return false;
      const pt = await pageText(page);
      const first = pt ? rectsFor(pt, start, Math.min(end, pt.count))[0] : undefined;
      const lay = layoutRef.current ?? current;
      const s = lay.widths[page] / doc!.pages[page].width;
      const y = lay.tops[page] + (first ? first.y * s : 0);
      const top = Math.max(0, y - el.clientHeight / 3);
      anchorRef.current = anchorOf(lay, top);
      el.scrollTo({ top, behavior: 'smooth' });
      setScrollTop(top);
      if (first) {
        clearTimeout(flashTimer.current);
        setFlash({ page, start, end });
        flashTimer.current = setTimeout(() => setFlash(null), 1300);
      }
      return true;
    }, [pageText, doc]);

    // ── 高亮：摘录页里带位置的条目落回字（pdfHighlights），按页分给页面组件画 ─────────────
    const hlItems = useMemo<PdfHighlightItem[]>(
      () => (highlights ?? []).map(h => ({ id: h.id, color: h.color, note: h.note, position: h.position, text: h.paragraphs.join(' ') })),
      [highlights],
    );
    const hlByPage = useMemo(() => groupByPage(hlItems), [hlItems]);
    const spansOf = useCallback((id: string): PdfSpan[] | null => {
      const item = hlItems.find(h => h.id === id);
      return item ? resolveHighlight(item, page => textCache.get(page)) : null;
    }, [hlItems, textCache]);

    /** 视口坐标上压着哪一处高亮；后画的盖在先画的上面，倒着找 */
    const { locate, clientRects } = pdfSel;
    const hitHighlight = useCallback((x: number, y: number): string | null => {
      const at = locate(x, y);
      if (!at) return null;
      const list = hlByPage.get(at.page) ?? [];
      for (let i = list.length - 1; i >= 0; i--) {
        const spans = resolveHighlight(list[i], page => textCache.get(page))?.filter(span => span.page === at.page);
        if (!spans?.length) continue;
        if (clientRects(spans, false).some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return list[i].id;
      }
      return null;
    }, [locate, clientRects, hlByPage, textCache]);
    useEffect(() => {
      clickRef.current = (x, y) => {
        const id = onHighlightClick ? hitHighlight(x, y) : null;
        if (id) onHighlightClick?.(id);
      };
    }, [hitHighlight, onHighlightClick]);

    /** 弹层锚点（阅读区容器坐标）：只算看得见的那几行；页面左右边当「正文列」 */
    const highlightAnchor = useCallback((id: string) => {
      const spans = spansOf(id);
      const root = rootRef.current;
      if (!spans || !root) return null;
      const rects = clientRects(spans);
      if (rects.length === 0) return null;
      const box = root.getBoundingClientRect();
      const left = Math.min(...rects.map(r => r.left));
      const right = Math.max(...rects.map(r => r.right));
      const last = rects[rects.length - 1];
      return {
        x: (left + right) / 2 - box.left,
        y: Math.min(...rects.map(r => r.top)) - box.top,
        yBottom: Math.max(...rects.map(r => r.bottom)) - box.top,
        lastLineLeft: last.left - box.left,
        left: rects[0].pageLeft - box.left,
        right: rects[0].pageRight - box.left,
      };
    }, [spansOf, clientRects]);

    /** 笔记浮层里点一条：滚过去闪一下。老的整页摘录要先把那页的字抽出来才落得回去 */
    const revealHighlight = useCallback((id: string) => {
      const item = hlItems.find(h => h.id === id);
      if (!item) return false;
      const pages = highlightPages(item.position);
      if (pages.length === 0) return false;
      void (async () => {
        for (const page of pages) await pageText(page);
        const spans = resolveHighlight(item, page => textCache.get(page));
        if (spans?.length) await revealRange(spans[0].page, spans[0].start, spans[0].end);
        else scrollToPage(pages[0] + 1, true);
      })();
      return true;
    }, [hlItems, pageText, textCache, revealRange, scrollToPage]);

    useImperativeHandle(ref, () => ({
      // 还没排好版（PDF 刚在加载）：这一趟不算跳成，调用方过一会儿再来
      jumpTo: async (position: string) => {
        const parsed = parsePosition(position);
        if (parsed.type !== 'page') return false;
        // 显式跳转压过「恢复上次阅读进度」
        initialPositionApplied.current = true;
        const range = parsePdfRange(position);
        if (range && layoutRef.current) return revealRange(range.startPage - 1, range.start, range.startPage === range.endPage ? range.end : Infinity);
        return scrollToPage(parsed.page, true);
      },
      removeHighlight: () => { /* 高亮由 highlights 属性驱动，这个老接口用不上 */ },
      highlightAnchor,
      revealHighlight,
      highlightAt: hitHighlight,
      clearSelection: pdfSel.clear,
      getProgress: () => (numPages ? Math.round((currentPage / numPages) * 100) : 0),
      getCurrentPosition: () => formatPagePosition(currentPage),
    }), [currentPage, numPages, scrollToPage, revealRange, highlightAnchor, revealHighlight, hitHighlight, pdfSel.clear]);

    const onReaderKey = (event: KeyboardEvent<HTMLDivElement>) => {
      if (pdfSel.onKeyDown(event)) { event.preventDefault(); return; }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setFind(prev => prev ?? { query: '', pages: [], at: 0 });
        setFindFocusSeq(seq => seq + 1);
      }
    };

    // ── 挂哪几页 ─────────────────────────────────────────────────────────────
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    const pages = [];
    if (doc && layout && settledScale > 0) {
      const seen = visibleRange(layout, scrollTop, viewport, 0);
      const { first: from, last: to } = visibleRange(layout, scrollTop, viewport, 1);
      for (let index = from; index <= to; index++) {
        // 中间整页选中时止点给一个够大的数，页面按自己的字数截
        const span = pageSpan(selection, index, Number.MAX_SAFE_INTEGER);
        pages.push(
          <PdfPage
            key={index}
            doc={doc}
            index={index}
            top={layout.tops[index]}
            width={layout.widths[index]}
            height={layout.heights[index]}
            scale={scale}
            renderScale={renderScaleFor(doc.pages[index], settledScale, dpr)}
            priority={index >= seen.first && index <= seen.last ? PRIORITY_VISIBLE : PRIORITY_NEARBY}
            textCache={textCache}
            selStart={span?.[0] ?? -1}
            selEnd={span?.[1] ?? -1}
            findQuery={find?.query}
            flashStart={flash?.page === index ? flash.start : -1}
            flashEnd={flash?.page === index ? flash.end : -1}
            highlights={hlByPage.get(index) ?? NO_HIGHLIGHTS}
            onNoteOpen={onNoteMarkerClick}
            suppressNotePreview={!!activeHighlightId}
          />,
        );
      }
    }

    return (
      <div ref={rootRef} tabIndex={-1} onKeyDown={onReaderKey} onCopy={pdfSel.onCopy} className="flex h-full min-h-0 flex-col outline-none">
        {doc && (
          <PdfToolbar
            notes={notes}
            numPages={numPages}
            currentPage={currentPage}
            scale={scale}
            zoom={zoom}
            thumbs={thumbs}
            find={find}
            findFocusSeq={findFocusSeq}
            onToggleThumbs={() => setThumbs(value => !value)}
            onJump={jumpToPage}
            onZoomStep={zoomStep}
            onSetZoom={setZoomMode}
            onFind={runFind}
            onFindStep={stepFind}
            onCloseFind={closeFind}
          />
        )}
        <div className="relative flex min-h-0 flex-1">
          {thumbs && doc && first && (
            <PdfThumbnails doc={doc} numPages={numPages} currentPage={currentPage} aspect={first.height / first.width} onJump={jumpToPage} />
          )}
          <div ref={scrollRef} onScroll={onScroll} className="min-w-0 flex-1 overflow-auto bg-muted px-4">
            {layout && (
              <div
                ref={pagesRef}
                className="relative select-none"
                style={{ height: layout.totalHeight, minWidth: layout.maxWidth }}
                onMouseDown={pdfSel.onMouseDown}
                onMouseMove={pdfSel.onMouseMove}
              >
                {pages}
              </div>
            )}
          </div>
          {error ? (
            <div className="absolute inset-0 flex items-center justify-center bg-muted text-ui text-destructive">
              {t('loadFailed', { error })}
            </div>
          ) : <LoadingVeil show={!doc} label={t('pdf.loading')} />}
        </div>
      </div>
    );
  },
);

PdfReader.displayName = 'PdfReader';
