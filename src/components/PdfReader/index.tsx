import 'pdfjs-dist/web/pdf_viewer.css';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useTranslation } from 'react-i18next';
import { PdfPage } from './PdfPage';
import { PdfThumbnails } from './PdfThumbnails';
import { PdfToolbar, type PdfFindState } from './PdfToolbar';
import { findPdfPage } from './findPdfPage';
import { countMatches, fitScale, steppedScale, type PdfZoom } from './pdfZoom';
import { parsePosition, formatPagePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { Book } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { isTauri } from '@/services/env';
import { LoadingVeil } from '@/components/LoadingVeil';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';

// Worker configured in pdf.ts parser; reuse the same static path
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

const INITIAL_RENDER_PAGES = 3;
const PRELOAD_MARGIN = 2; // pages to pre-render ahead/behind viewport

interface PdfReaderProps {
  book: Book;
  onProgress: (position: string, percent: number) => void;
  onSelect?: (params: SelectionParams) => void;
}

export const PdfReader = forwardRef<ReaderHandle, PdfReaderProps>(
  ({ book, onProgress, onSelect }, ref) => {
    const { t } = useTranslation('reader');
    const scrollRef        = useRef<HTMLDivElement>(null);
    const [pdfDoc, setPdfDoc]         = useState<PDFDocumentProxy | null>(null);
    const [numPages, setNumPages]     = useState(0);
    const [scale, setScale]           = useState(1);
    const [currentPage, setCurrentPage] = useState(1);
    const [renderedPages, setRenderedPages] = useState<Set<number>>(new Set([1, 2, 3]));
    const [zoom, setZoom]             = useState<PdfZoom>('width');
    const [thumbs, setThumbs]         = useState(false);
    const [find, setFind]             = useState<PdfFindState | null>(null);
    const [findFocusSeq, setFindFocusSeq] = useState(0);
    /** 每页的文字，查找时才抽，抽过的留着 */
    const pageTextsRef = useRef<Map<number, string>>(new Map());
    const findSeqRef = useRef(0);
    const [loading, setLoading]       = useState(true);
    const [error, setError]           = useState<string | null>(null);
    const nativeSizeRef = useRef({ width: 0, height: 0 });
    const loadingTaskRef = useRef<{ destroy: () => Promise<void> } | null>(null);

    // ── Load PDF ─────────────────────────────────────────────────────────────
    useEffect(() => {
      let cancelled = false;
      setLoading(true);
      setError(null);

      (async () => {
        try {
          let buffer: ArrayBuffer;
          if (isTauri()) {
            const { readFile } = await import('@/platform');
            const bytes = await readFile(resolveBookPath(book, useWikiStore.getState().root));
            buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          } else {
            throw new Error(t('pdf.tauriOnly'));
          }

          const task = pdfjsLib.getDocument({ data: buffer });
          loadingTaskRef.current = task;
          const doc = await task.promise;
          if (cancelled) { await task.destroy(); return; }

          // Cache native page size for scale calculation
          const firstPage = await doc.getPage(1);
          const vp = firstPage.getViewport({ scale: 1 });
          firstPage.cleanup();
          nativeSizeRef.current = { width: vp.width, height: vp.height };
          pageTextsRef.current = new Map();

          if (!cancelled) {
            setPdfDoc(doc);
            setNumPages(doc.numPages);
            // Compute initial scale once scroll container is measured
            const containerW = scrollRef.current?.clientWidth ?? 800;
            setScale(fitScale('width', { width: containerW, height: 0 }, nativeSizeRef.current));
          }
        } catch (e) {
          if (!cancelled) setError(String(e));
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();

      return () => {
        cancelled = true;
        loadingTaskRef.current?.destroy().catch(() => {});
      };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [book.id, book.filePath, book.relPath]);

    // ── Restore initial scroll position ──────────────────────────────────────
    const initialPositionApplied = useRef(false);
    const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
      if (!pdfDoc || initialPositionApplied.current) return;
      const pos = book.progress?.cfiPosition;
      if (!pos) return;
      const parsed = parsePosition(pos);
      if (parsed.type !== 'page') return;
      initialPositionApplied.current = true;
      // Small delay so page placeholder divs exist in DOM
      restoreTimerRef.current = setTimeout(() => {
        restoreTimerRef.current = null;
        findPdfPage(scrollRef.current, parsed.page)?.scrollIntoView({ block: 'start' });
      }, 100);
    }, [pdfDoc, book.progress?.cfiPosition]);

    useEffect(() => () => { if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current); }, []);

    // ── ResizeObserver: 适应宽度 / 整页时跟着窗口大小算倍数 ─────────────────────
    useEffect(() => {
      const el = scrollRef.current;
      if (!el || !nativeSizeRef.current.width) return;
      const apply = (width: number, height: number) => {
        if (width > 0) setScale(fitScale(zoom, { width, height }, nativeSizeRef.current));
      };
      const obs = new ResizeObserver(([entry]) => apply(entry.contentRect.width, entry.contentRect.height));
      obs.observe(el);
      return () => obs.disconnect();
    }, [pdfDoc, zoom]);

    // 改了倍数，当前这一页还留在视野顶上
    const keepPage = useCallback((page: number) => {
      requestAnimationFrame(() => findPdfPage(scrollRef.current, page)?.scrollIntoView({ block: 'start' }));
    }, []);

    const setZoomMode = useCallback((next: PdfZoom) => {
      setZoom(next);
      const el = scrollRef.current;
      if (el) {
        const style = getComputedStyle(el);
        const width = el.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
        const height = el.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
        setScale(fitScale(next, { width, height }, nativeSizeRef.current));
      }
      keepPage(currentPage);
    }, [currentPage, keepPage]);

    const zoomStep = useCallback((direction: 1 | -1) => {
      const next = steppedScale(scale, direction);
      setZoom(next);
      setScale(next);
      keepPage(currentPage);
    }, [currentPage, keepPage, scale]);

    // ── Lazy rendering: expand rendered set as user scrolls ──────────────────
    const handlePageVisible = useCallback((pageNum: number) => {
      setCurrentPage(pageNum);
      setRenderedPages(prev => {
        const next = new Set(prev);
        for (let i = Math.max(1, pageNum - PRELOAD_MARGIN); i <= Math.min(numPages, pageNum + PRELOAD_MARGIN + 1); i++) {
          next.add(i);
        }
        // Evict pages far from viewport to save memory
        for (const p of next) {
          if (p < pageNum - 5 || p > pageNum + 5) next.delete(p);
        }
        return next;
      });
    }, [numPages]);

    // ── Emit progress when current page changes ───────────────────────────────
    useEffect(() => {
      if (!numPages) return;
      const pct = Math.round((currentPage / numPages) * 100);
      onProgress(formatPagePosition(currentPage), pct);
    }, [currentPage, numPages, onProgress]);

    const jumpToPage = useCallback((page: number) => {
      findPdfPage(scrollRef.current, page)?.scrollIntoView({ block: 'start' });
      handlePageVisible(page);
    }, [handlePageVisible]);

    // ── 文档内查找：逐页抽文字（抽过的留着），有命中就跳到当前页之后最近的那一页 ──────
    const runFind = useCallback(async (query: string) => {
      const seq = ++findSeqRef.current;
      setFind({ query, pages: query.trim() ? null : [], at: 0 });
      if (!pdfDoc || !query.trim()) return;
      const pages: number[] = [];
      for (let n = 1; n <= pdfDoc.numPages; n++) {
        let text = pageTextsRef.current.get(n);
        if (text === undefined) {
          try {
            const page = await pdfDoc.getPage(n);
            const content = await page.getTextContent();
            text = content.items.map(item => ('str' in item ? (item as { str: string }).str : '')).join('');
            page.cleanup();
          } catch {
            text = '';
          }
          pageTextsRef.current.set(n, text);
        }
        // 打字快的时候旧查询让路
        if (seq !== findSeqRef.current) return;
        if (countMatches(text, query) > 0) pages.push(n);
      }
      const at = Math.max(0, pages.findIndex(page => page >= currentPage));
      setFind({ query, pages, at });
      if (pages.length > 0) jumpToPage(pages[at]);
    }, [currentPage, jumpToPage, pdfDoc]);

    const stepFind = useCallback((direction: 1 | -1) => {
      if (!find?.pages?.length) return;
      const at = (find.at + direction + find.pages.length) % find.pages.length;
      setFind({ ...find, at });
      jumpToPage(find.pages[at]);
    }, [find, jumpToPage]);

    const closeFind = useCallback(() => {
      findSeqRef.current++;
      setFind(null);
    }, []);

    // ── Imperative handle for jumpTo ─────────────────────────────────────────
    useImperativeHandle(ref, () => ({
      jumpTo: async (position: string) => {
        const parsed = parsePosition(position);
        if (parsed.type !== 'page') return false;
        const el = findPdfPage(scrollRef.current, parsed.page);
        // 页占位 div 还没铺出来（PDF 刚在加载）：这一趟不算跳成，调用方过一会儿再来
        if (!el) return false;
        // 显式跳转压过「恢复上次阅读进度」：恢复那一趟还在定时器里就撤掉，免得随后又滚回去
        if (restoreTimerRef.current) { clearTimeout(restoreTimerRef.current); restoreTimerRef.current = null; }
        initialPositionApplied.current = true;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        handlePageVisible(parsed.page);
        return true;
      },
      removeHighlight: () => { /* PDF 无段落高亮，空实现满足接口 */ },
      getProgress: () => numPages ? Math.round((currentPage / numPages) * 100) : 0,
      getCurrentPosition: () => formatPagePosition(currentPage),
    }), [currentPage, numPages, handlePageVisible]);

    // ── Render ────────────────────────────────────────────────────────────────
    if (loading) {
      return (
        <div className="relative h-full">
          <LoadingVeil label={t('pdf.loading')} />
        </div>
      );
    }

    if (error) {
      return (
        <div className="flex h-full items-center justify-center text-ui text-destructive">
          {t('loadFailed', { error })}
        </div>
      );
    }

    const native = nativeSizeRef.current;
    const estimate = { w: native.width * scale, h: native.height * scale };
    const onReaderKey = (event: KeyboardEvent<HTMLDivElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setFind(prev => prev ?? { query: '', pages: [], at: 0 });
        setFindFocusSeq(seq => seq + 1);
      }
    };

    return (
      <div tabIndex={-1} onKeyDown={onReaderKey} className="flex h-full min-h-0 flex-col outline-none">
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
          onFind={query => void runFind(query)}
          onFindStep={stepFind}
          onCloseFind={closeFind}
        />
        <div className="flex min-h-0 flex-1">
          {thumbs && pdfDoc && native.width > 0 && (
            <PdfThumbnails pdfDoc={pdfDoc} numPages={numPages} currentPage={currentPage} aspect={native.height / native.width} onJump={jumpToPage} />
          )}
          <div ref={scrollRef} className="min-w-0 flex-1 overflow-auto bg-muted px-4 py-2">
            {pdfDoc && Array.from({ length: numPages }, (_, i) => i + 1).map(pageNum => (
              <PdfPage
                key={pageNum}
                pageNum={pageNum}
                pdfDoc={pdfDoc}
                scale={scale}
                estimate={estimate}
                highlight={find?.query}
                shouldRender={renderedPages.has(pageNum) || pageNum <= INITIAL_RENDER_PAGES}
                onVisible={handlePageVisible}
                onSelect={onSelect}
                bookId={book.id}
                rootRef={scrollRef}
              />
            ))}
          </div>
        </div>
      </div>
    );
  },
);

PdfReader.displayName = 'PdfReader';
