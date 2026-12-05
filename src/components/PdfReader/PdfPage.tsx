/**
 * PdfPage — 连续滚动里的一页：一张位图（后台线程画好的）+ 一层透明文字（划选、复制、查找标黄）。
 *
 * 显示尺寸（width / height）每帧都可能变（拖宽窄、面板开合）：位图和文字层都只靠 CSS 拉伸 / 缩放跟上，不重画；
 * 只有 renderScale 变了（阅读器在尺寸停下来之后才改它）才重新要一张清晰的图。所以界面线程上没有画页的活。
 */

import { memo, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { SelectionParams } from '@/types/translation';
import { toContainerCoords } from '@/lib/selectionCoords';
import { writeSelectionAsBookRef } from '@/lib/readerCopy';
import { PdfCancelled, type PdfDocHandle, type PdfTextRun } from '@/services/pdf/pdfiumClient';
import { buildTextLayer, markTextLayer } from './pdfTextLayer';

interface PdfPageProps {
  doc: PdfDocHandle;
  /** 从 0 起 */
  index: number;
  top: number;
  width: number;
  height: number;
  /** 显示倍数（CSS 像素 / PDF 点）：文字层按它缩放 */
  scale: number;
  /** 画图用的倍数（已乘屏幕倍数、封过顶）；尺寸停下来才变 */
  renderScale: number;
  priority: number;
  /** 同一本书各页的文字缓存：页挂上又卸掉不用再抽 */
  textCache: Map<number, PdfTextRun[]>;
  /** 文档内查找的词：文字层里含它的片段标出来 */
  highlight?: string;
  onSelect?: (params: SelectionParams) => void;
  /** 复制原文时剪贴板要带的出处是哪本书；不给就走浏览器默认复制 */
  bookId?: string;
  /** 阅读器的滚动元素：选区坐标换算到它的坐标系（单页会随滚动移动，不能拿来当基准） */
  rootRef?: RefObject<HTMLDivElement | null>;
}

export const PdfPage = memo(function PdfPage({ doc, index, top, width, height, scale, renderScale, priority, textCache, highlight, onSelect, bookId, rootRef }: PdfPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [painted, setPainted] = useState(false);
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;
  const pageNum = index + 1;
  const size = doc.pages[index];

  // 位图：倍数变了才重要一张；新图到之前旧图被 CSS 拉着先顶着
  useEffect(() => {
    const req = doc.render(index, renderScale, priority);
    let alive = true;
    req.promise.then(bitmap => {
      const canvas = canvasRef.current;
      if (!alive || !canvas) { bitmap.close(); return; }
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('bitmaprenderer');
      if (ctx) ctx.transferFromImageBitmap(bitmap);
      else bitmap.close();
      setPainted(true);
    }, error => {
      if (!(error instanceof PdfCancelled)) console.warn(`[pdf] page ${pageNum} render failed:`, error);
    });
    return () => { alive = false; req.cancel(); };
    // priority 只影响排队先后，变了不必重画
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, index, renderScale]);

  // 文字层：每页抽一次，按 PDF 点铺好，之后只改外层缩放
  useEffect(() => {
    const layer = textRef.current;
    if (!layer) return;
    const cached = textCache.get(index);
    if (cached) {
      buildTextLayer(layer, cached);
      markTextLayer(layer, highlightRef.current);
      return;
    }
    const req = doc.text(index, priority + 1);
    let alive = true;
    req.promise.then(runs => {
      textCache.set(index, runs);
      if (!alive || !textRef.current) return;
      buildTextLayer(textRef.current, runs);
      markTextLayer(textRef.current, highlightRef.current);
    }, () => { /* 撤掉或抽不出字（扫描页）：没有文字层 */ });
    return () => { alive = false; req.cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, index, textCache]);

  useEffect(() => { markTextLayer(textRef.current, highlight); }, [highlight]);

  // 划选 → 选区操作条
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

  return (
    <div
      id={`pdf-page-${pageNum}`}
      data-pdf-page={pageNum}
      className="absolute left-1/2 overflow-hidden bg-background shadow-md"
      style={{ top, width, height, marginLeft: -width / 2 }}
    >
      <canvas ref={canvasRef} className="block size-full" style={painted ? undefined : { visibility: 'hidden' }} />
      <div
        ref={textRef}
        className="pdf-text-layer"
        style={{ width: size.width, height: size.height, transform: `scale(${scale})` }}
        onMouseUp={handleMouseUp}
        onCopy={handleCopy}
      />
    </div>
  );
});
