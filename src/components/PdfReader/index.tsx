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
import { parsePosition, formatPagePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { Book } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { isDesktop } from '@/services/env';
import { LoadingVeil } from '@/components/LoadingVeil';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';
import { openPdf, PdfCancelled, PRIORITY_NEARBY, PRIORITY_VISIBLE, type PdfDocHandle, type PdfRequest, type PdfTextRun } from '@/services/pdf/pdfiumClient';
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
}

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
  ({ book, onProgress, onSelect }, ref) => {
    const { t } = useTranslation('reader');
    const scrollRef = useRef<HTMLDivElement>(null);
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

    // 每本书一份文字缓存（页挂上卸下不重抽）
    const textCache = useMemo(() => new Map<number, PdfTextRun[]>(), [doc]);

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

    useImperativeHandle(ref, () => ({
      // 还没排好版（PDF 刚在加载）：这一趟不算跳成，调用方过一会儿再来
      jumpTo: async (position: string) => {
        const parsed = parsePosition(position);
        if (parsed.type !== 'page') return false;
        // 显式跳转压过「恢复上次阅读进度」
        initialPositionApplied.current = true;
        return scrollToPage(parsed.page, true);
      },
      removeHighlight: () => { /* PDF 无段落高亮，空实现满足接口 */ },
      getProgress: () => (numPages ? Math.round((currentPage / numPages) * 100) : 0),
      getCurrentPosition: () => formatPagePosition(currentPage),
    }), [currentPage, numPages, scrollToPage]);

    const onReaderKey = (event: KeyboardEvent<HTMLDivElement>) => {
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
            highlight={find?.query}
            onSelect={onSelect}
            bookId={book.id}
            rootRef={scrollRef}
          />,
        );
      }
    }

    return (
      <div tabIndex={-1} onKeyDown={onReaderKey} className="flex h-full min-h-0 flex-col outline-none">
        {doc && (
          <PdfToolbar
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
              <div className="relative" style={{ height: layout.totalHeight, minWidth: layout.maxWidth }}>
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
