import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { TextLayer } from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { SelectionParams } from '@/types/translation';
import { toContainerCoords } from '@/lib/selectionCoords';
import { writeSelectionAsBookRef } from '@/lib/readerCopy';

interface PdfPageProps {
  pageNum: number;
  pdfDoc: PDFDocumentProxy;
  scale: number;
  shouldRender: boolean;
  onVisible: (pageNum: number) => void;
  onSelect?: (params: SelectionParams) => void;
  /** 复制原文时剪贴板要带的出处是哪本书；不给就走浏览器默认复制 */
  bookId?: string;
  /**
   * PdfReader 的根滚动元素。选区坐标要换算到它（= 阅读区 relative 容器）的坐标系，
   * 不能拿单页 wrapper 当基准——每页各有一个，而且会随滚动上下移动。
   */
  rootRef?: RefObject<HTMLDivElement | null>;
}

export function PdfPage({ pageNum, pdfDoc, scale, shouldRender, onVisible, onSelect, bookId, rootRef }: PdfPageProps) {
  const wrapperRef   = useRef<HTMLDivElement>(null);
  const canvasRef    = useRef<HTMLCanvasElement>(null);
  const textDivRef   = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 0, h: 0 });

  // Render canvas + text layer when shouldRender flips to true
  useEffect(() => {
    if (!shouldRender || !canvasRef.current || !textDivRef.current) return;

    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    let textLayerInstance: TextLayer | null = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale });

        const canvas = canvasRef.current!;
        canvas.width  = viewport.width;
        canvas.height = viewport.height;

        renderTask = page.render({ canvas, viewport });
        await (renderTask as unknown as { promise: Promise<void> }).promise;
        if (cancelled) { page.cleanup(); return; }

        // Text layer for selection support
        const textDiv = textDivRef.current!;
        textDiv.innerHTML = '';
        textDiv.style.width  = `${viewport.width}px`;
        textDiv.style.height = `${viewport.height}px`;

        const textContent = await page.getTextContent();
        if (cancelled) { page.cleanup(); return; }

        textLayerInstance = new TextLayer({ textContentSource: textContent, container: textDiv, viewport });
        await textLayerInstance.render();

        setDims({ w: viewport.width, h: viewport.height });
        page.cleanup();
      } catch {
        // page render failed — skip silently
      }
    })();

    return () => {
      cancelled = true;
      (renderTask as unknown as { cancel?: () => void })?.cancel?.();
      textLayerInstance?.cancel();
    };
  }, [shouldRender, pdfDoc, pageNum, scale]);

  // Clear canvas when evicted from render set
  useEffect(() => {
    if (shouldRender) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx && canvasRef.current) ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    if (textDivRef.current) textDivRef.current.innerHTML = '';
  }, [shouldRender]);

  // IntersectionObserver: report which page is most visible
  useEffect(() => {
    if (!wrapperRef.current) return;
    const obs = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) onVisible(pageNum); },
      { threshold: 0.3 },
    );
    obs.observe(wrapperRef.current);
    return () => obs.disconnect();
  }, [pageNum, onVisible]);

  // Text selection → SelectionActionBar
  const handleMouseUp = () => {
    if (!onSelect) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const selectedText = sel.toString().trim();
    if (!selectedText) return;

    const root = rootRef?.current;
    if (!root) return;
    const range = sel.getRangeAt(0);
    const coords = toContainerCoords(range.getBoundingClientRect(), root.getBoundingClientRect());
    onSelect({
      cfiRange: `page:${pageNum}`,
      selectedText,
      contextSentence: selectedText,
      ...coords,
    });
  };

  // 复制原文：整个选区当一段，位置只到页（跨页选区记起始页——文字层每页一个，事件就在它上）
  const handleCopy = (event: React.ClipboardEvent) => {
    if (writeSelectionAsBookRef(event.clipboardData, window.getSelection(), bookId, `page:${pageNum}`)) {
      event.preventDefault();
    }
  };

  const minH = dims.h > 0 ? dims.h : 800;

  return (
    <div
      ref={wrapperRef}
      id={`pdf-page-${pageNum}`}
      className="relative mx-auto my-2 shadow-md bg-background"
      style={{ width: dims.w > 0 ? dims.w : '100%', height: minH }}
    >
      <canvas ref={canvasRef} className="block" />
      <div
        ref={textDivRef}
        className="textLayer absolute inset-0"
        onMouseUp={handleMouseUp}
        onCopy={handleCopy}
      />
    </div>
  );
}
