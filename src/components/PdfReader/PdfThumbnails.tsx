/**
 * PdfThumbnails — PDF 左侧的页面缩略图：滚到看得见才画，点一页跳过去，当前页高亮并跟着滚。
 */

import { useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

const THUMB_WIDTH = 96;

function Thumb({ pdfDoc, pageNum, active, aspect, onJump }: {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  active: boolean;
  /** 高 / 宽：画出来之前按第一页的比例占位 */
  aspect: number;
  onJump: (page: number) => void;
}) {
  const { t } = useTranslation('reader');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = buttonRef.current;
    if (!el) return;
    let drawn = false;
    let task: { cancel: () => void } | null = null;
    const draw = async () => {
      drawn = true;
      const canvas = canvasRef.current;
      if (!canvas) return;
      try {
        const page = await pdfDoc.getPage(pageNum);
        const base = page.getViewport({ scale: 1 });
        const dpr = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: (THUMB_WIDTH / base.width) * dpr });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        task = page.render({ canvas, viewport });
        await (task as unknown as { promise: Promise<void> }).promise;
        page.cleanup();
      } catch {
        // 取消或画不出来：留着占位
      }
    };
    const observer = new IntersectionObserver(entries => {
      if (!drawn && entries.some(entry => entry.isIntersecting)) void draw();
    }, { rootMargin: '200px' });
    observer.observe(el);
    return () => { observer.disconnect(); task?.cancel(); };
  }, [pdfDoc, pageNum]);

  useEffect(() => {
    if (active) buttonRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={t('pdf.pageN', { page: pageNum })}
      aria-current={active ? 'page' : undefined}
      onClick={() => onJump(pageNum)}
      className="flex flex-col items-center gap-1 rounded-md p-1 outline-hidden hover:bg-foreground/[0.045] focus-visible:ring-2 focus-visible:ring-ring"
    >
      <canvas
        ref={canvasRef}
        className={cn('block bg-background shadow-card', active && 'outline-2 outline-link')}
        style={{ width: THUMB_WIDTH, height: Math.round(THUMB_WIDTH * aspect) }}
      />
      <span className={cn('text-meta tabular-nums', active ? 'text-link' : 'text-muted-foreground')}>{pageNum}</span>
    </button>
  );
}

export function PdfThumbnails({ pdfDoc, numPages, currentPage, aspect, onJump }: {
  pdfDoc: PDFDocumentProxy;
  numPages: number;
  currentPage: number;
  aspect: number;
  onJump: (page: number) => void;
}) {
  const { t } = useTranslation('reader');
  return (
    <nav aria-label={t('pdf.thumbnails')} className="flex w-[124px] shrink-0 flex-col items-center gap-1 overflow-y-auto bg-hover px-1.5 py-2">
      {Array.from({ length: numPages }, (_, i) => i + 1).map(pageNum => (
        <Thumb key={pageNum} pdfDoc={pdfDoc} pageNum={pageNum} active={pageNum === currentPage} aspect={aspect} onJump={onJump} />
      ))}
    </nav>
  );
}
