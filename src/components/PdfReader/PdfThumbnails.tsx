/**
 * PdfThumbnails — PDF 左侧的页面缩略图：滚到看得见才画，点一页跳过去，当前页高亮并跟着滚。
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { PRIORITY_THUMB, type PdfDocHandle } from '@/services/pdf/pdfiumClient';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { EASE_OUT, MOTION, prefersReducedMotion } from '@/lib/motion';

const THUMB_WIDTH = 96;

function Thumb({ doc, pageNum, active, aspect, onJump }: {
  doc: PdfDocHandle;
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
    let req: { cancel: () => void } | null = null;
    const draw = () => {
      drawn = true;
      const size = doc.pages[pageNum - 1];
      if (!size) return;
      const dpr = window.devicePixelRatio || 1;
      const r = doc.render(pageNum - 1, (THUMB_WIDTH / size.width) * dpr, PRIORITY_THUMB);
      req = r;
      r.promise.then(bitmap => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('bitmaprenderer');
        if (!canvas || !ctx) { bitmap.close(); return; }
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        ctx.transferFromImageBitmap(bitmap);
      }, () => { /* 取消或画不出来：留着占位 */ });
    };
    const observer = new IntersectionObserver(entries => {
      if (!drawn && entries.some(entry => entry.isIntersecting)) draw();
    }, { rootMargin: '200px' });
    observer.observe(el);
    return () => { observer.disconnect(); req?.cancel(); };
  }, [doc, pageNum]);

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

export function PdfThumbnails({ doc, numPages, currentPage, aspect, onJump }: {
  doc: PdfDocHandle;
  numPages: number;
  currentPage: number;
  aspect: number;
  onJump: (page: number) => void;
}) {
  const { t } = useTranslation('reader');
  const navRef = useRef<HTMLElement>(null);
  // 只有进场：150ms 淡入 + 从左 8px 滑进。正文宽度照旧一步到位（PDF 页随宽度重排重画，不能逐帧动）。
  // 收起不播退场：缩略图栏是挤着正文的，留着它播退场就得晚 100ms 才让正文回宽，反倒更拖。
  // 减少动态效果：只留 100ms 淡入。
  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const reduced = prefersReducedMotion();
    el.animate(
      reduced
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'translateX(0)' }],
      { duration: reduced ? MOTION.reduced : MOTION.micro, easing: EASE_OUT },
    );
  }, []);
  return (
    <nav ref={navRef} aria-label={t('pdf.thumbnails')} className="flex w-[124px] shrink-0 flex-col items-center gap-1 overflow-y-auto bg-hover px-1.5 py-2">
      {Array.from({ length: numPages }, (_, i) => i + 1).map(pageNum => (
        <Thumb key={pageNum} doc={doc} pageNum={pageNum} active={pageNum === currentPage} aspect={aspect} onJump={onJump} />
      ))}
    </nav>
  );
}
