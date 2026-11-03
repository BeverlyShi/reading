import 'pdfjs-dist/web/pdf_viewer.css';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { TriangleAlert } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { PdfPage } from './PdfPage';
import { findPdfPage } from './findPdfPage';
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
    const [isScanned, setIsScanned]   = useState(false);
    const [loading, setLoading]       = useState(true);
    const [error, setError]           = useState<string | null>(null);
    const nativeWidthRef = useRef<number>(0);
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

          // Detect scanned PDF
          const firstPage = await doc.getPage(1);
          const content   = await firstPage.getTextContent();
          firstPage.cleanup();
          const hasText = content.items.some(
            item => 'str' in item && (item as { str: string }).str.trim().length > 0,
          );
          if (!cancelled) setIsScanned(!hasText);

          // Cache native page width for scale calculation
          const vp = firstPage.getViewport({ scale: 1 });
          nativeWidthRef.current = vp.width;

          if (!cancelled) {
            setPdfDoc(doc);
            setNumPages(doc.numPages);
            // Compute initial scale once scroll container is measured
            const containerW = scrollRef.current?.clientWidth ?? 800;
            const s = Math.min(containerW / vp.width, 1.5);
            setScale(s);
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

    // ── ResizeObserver: recalculate scale when container width changes ────────
    useEffect(() => {
      if (!scrollRef.current || !nativeWidthRef.current) return;
      const obs = new ResizeObserver(([entry]) => {
        const w = entry.contentRect.width;
        if (w > 0 && nativeWidthRef.current > 0) {
          setScale(Math.min(w / nativeWidthRef.current, 1.5));
        }
      });
      obs.observe(scrollRef.current);
      return () => obs.disconnect();
    }, [pdfDoc]);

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

    return (
      <div ref={scrollRef} className="h-full overflow-y-auto bg-muted px-4 py-2">
        {isScanned && (
          <div className="mb-2 flex items-center gap-2 rounded-md bg-warning/10 border border-warning/30 px-3 py-2 text-meta text-warning">
            <TriangleAlert className="size-3 shrink-0" />
            {t('pdf.scanned')}
          </div>
        )}

        {pdfDoc && Array.from({ length: numPages }, (_, i) => i + 1).map(pageNum => (
          <PdfPage
            key={pageNum}
            pageNum={pageNum}
            pdfDoc={pdfDoc}
            scale={scale}
            shouldRender={renderedPages.has(pageNum) || pageNum <= INITIAL_RENDER_PAGES}
            onVisible={handlePageVisible}
            onSelect={onSelect}
            bookId={book.id}
            rootRef={scrollRef}
          />
        ))}
      </div>
    );
  },
);

PdfReader.displayName = 'PdfReader';
