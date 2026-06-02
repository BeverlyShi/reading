import { useEffect, useRef, useState } from 'react';
import { TextLayer } from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { SelectionParams } from '@/types/translation';

interface PdfPageProps {
  pageNum: number;
  pdfDoc: PDFDocumentProxy;
  scale: number;
  shouldRender: boolean;
  onVisible: (pageNum: number) => void;
  onSelect?: (params: SelectionParams) => void;
}

export function PdfPage({ pageNum, pdfDoc, scale, shouldRender, onVisible, onSelect }: PdfPageProps) {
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

    const range = sel.getRangeAt(0);
    const rect  = range.getBoundingClientRect();
    onSelect({
      cfiRange: `page:${pageNum}`,
      selectedText,
      contextSentence: selectedText,
      x: rect.left + rect.width / 2,
      y: rect.top,
      yBottom: rect.bottom,
    });
  };

  const minH = dims.h > 0 ? dims.h : 800;

  return (
    <div
      ref={wrapperRef}
      id={`pdf-page-${pageNum}`}
      className="relative mx-auto my-2 shadow-md bg-white"
      style={{ width: dims.w > 0 ? dims.w : '100%', height: minH }}
    >
      <canvas ref={canvasRef} className="block" />
      <div
        ref={textDivRef}
        className="textLayer absolute inset-0"
        onMouseUp={handleMouseUp}
      />
    </div>
  );
}
