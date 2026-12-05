/**
 * pdfLayout — 连续滚动的 PDF 怎么排：每页多高、在哪，视野里该挂哪几页，当前读到第几页。
 * 全是纯计算：页面尺寸一开文档就全知道（PDFium 给），不用先画出来再量，所以 500 页的书也只挂视野附近几页。
 * 单位：页面尺寸是 PDF 点，排出来的位置是 CSS 像素。下标从 0 起。
 */

import type { PdfPageSize } from '@/services/pdf/pdfiumClient';

/** 页与页之间、第一页上方的空隙（CSS 像素） */
export const PAGE_GAP = 16;

export interface PdfLayout {
  tops: number[];
  widths: number[];
  heights: number[];
  totalHeight: number;
  maxWidth: number;
}

export function layoutPages(pages: readonly PdfPageSize[], scale: number, gap = PAGE_GAP): PdfLayout {
  const tops: number[] = [];
  const widths: number[] = [];
  const heights: number[] = [];
  let y = gap;
  let maxWidth = 0;
  for (const page of pages) {
    const w = Math.round(page.width * scale);
    const h = Math.round(page.height * scale);
    tops.push(y);
    widths.push(w);
    heights.push(h);
    maxWidth = Math.max(maxWidth, w);
    y += h + gap;
  }
  return { tops, widths, heights, totalHeight: y, maxWidth };
}

/** 最后一个 top ≤ y 的页（y 在第一页之上时给 0） */
export function pageAtY(layout: PdfLayout, y: number): number {
  const { tops } = layout;
  let lo = 0;
  let hi = tops.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 视野 [scrollTop, scrollTop + viewport) 碰到的页，前后各多挂 overscan 页 */
export function visibleRange(layout: PdfLayout, scrollTop: number, viewport: number, overscan = 1): { first: number; last: number } {
  const count = layout.tops.length;
  if (count === 0) return { first: 0, last: -1 };
  const first = pageAtY(layout, scrollTop);
  const last = pageAtY(layout, scrollTop + Math.max(viewport, 1));
  return { first: Math.max(0, first - overscan), last: Math.min(count - 1, last + overscan) };
}

/** 当前读到的页：视野上方三分之一那条线落在哪页 */
export function currentPageAt(layout: PdfLayout, scrollTop: number, viewport: number): number {
  return pageAtY(layout, scrollTop + viewport / 3);
}

/**
 * 实际画图用的倍数：显示倍数 × 屏幕倍数，但一页的像素封顶（放大到 400% 时整页位图能上百兆），
 * 超了就降清晰度，CSS 照样按显示尺寸拉满。
 */
export const MAX_PAGE_PIXELS = 16_777_216;
export function renderScaleFor(page: PdfPageSize, scale: number, dpr: number, maxPixels = MAX_PAGE_PIXELS): number {
  const want = scale * dpr;
  const pixels = page.width * page.height * want * want;
  return pixels <= maxPixels ? want : Math.sqrt(maxPixels / (page.width * page.height));
}
