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
  /** 这一页还没画时占多大（按第一页的比例算）：页码跳转和缩放要靠它算准位置 */
  estimate: { w: number; h: number };
  /** 文档内查找的词：文字层里含它的片段标出来 */
  highlight?: string;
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

/** 把文字层里含 query 的片段标出来；片段是 pdf.js 切的，跨片段的词标不到，但这一页已经跳到了 */
function markTextLayer(container: HTMLElement | null, query: string | undefined) {
  if (!container) return;
  const needle = query?.trim().toLocaleLowerCase();
  for (const span of container.querySelectorAll('span')) {
    const hit = !!needle && !span.children.length && (span.textContent ?? '').toLocaleLowerCase().includes(needle);
    span.classList.toggle('bg-warning/40', hit);
  }
}

export function PdfPage({ pageNum, pdfDoc, scale, estimate, highlight, shouldRender, onVisible, onSelect, bookId, rootRef }: PdfPageProps) {
  const wrapperRef   = useRef<HTMLDivElement>(null);
  const canvasRef    = useRef<HTMLCanvasElement>(null);
  const textDivRef   = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 0, h: 0, scale: 0 });
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;

  // Render canvas + text layer when shouldRender flips to true
  useEffect(() => {
    if (!shouldRender || !canvasRef.current || !textDivRef.current) return;

    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    let textLayerInstance: TextLayer | null = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });

        // 先画在一张单独的 canvas 上，画完才贴到页面：倍数一变就会重画，cancel 是异步的，上一轮还在画时
        // 改同一张 canvas 的尺寸会把变换清零，没画完的内容就按 PDF 原始坐标（倒着、缩小）叠到页面左上角
        // canvas 按设备像素画、按 CSS 像素显示，否则 Retina 屏上发虚
        const dpr = window.devicePixelRatio || 1;
        const offscreen = document.createElement('canvas');
        offscreen.width  = Math.floor(viewport.width * dpr);
        offscreen.height = Math.floor(viewport.height * dpr);

        renderTask = page.render({ canvas: offscreen, viewport, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
        await (renderTask as unknown as { promise: Promise<void> }).promise;
        if (cancelled) { page.cleanup(); return; }

        const canvas = canvasRef.current!;
        canvas.width  = offscreen.width;
        canvas.height = offscreen.height;
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        canvas.getContext('2d')?.drawImage(offscreen, 0, 0);

        // Text layer for selection support
        const textDiv = textDivRef.current!;
        textDiv.innerHTML = '';
        textDiv.style.width  = `${viewport.width}px`;
        textDiv.style.height = `${viewport.height}px`;

        const textContent = await page.getTextContent();
        if (cancelled) { page.cleanup(); return; }

        textLayerInstance = new TextLayer({ textContentSource: textContent, container: textDiv, viewport });
        await textLayerInstance.render();
        markTextLayer(textDiv, highlightRef.current);

        setDims({ w: viewport.width, h: viewport.height, scale });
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

  useEffect(() => { markTextLayer(textDivRef.current, highlight); }, [highlight]);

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

  // 这一页按当前倍数画好了就用真实尺寸，否则用估算（页面大小不一的 PDF 画完会微调）
  const size = dims.scale === scale && dims.h > 0 ? dims : estimate;

  return (
    <div
      ref={wrapperRef}
      id={`pdf-page-${pageNum}`}
      className="relative mx-auto my-2 shadow-md bg-background"
      style={{ width: size.w, height: size.h }}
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
