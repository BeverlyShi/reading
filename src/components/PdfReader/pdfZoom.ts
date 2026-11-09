/**
 * pdfZoom — PDF 的缩放档：适应宽度、适应整页，或用户点出来的一个倍数。
 * 适应宽度封顶 1.5 倍（宽窗口里一页不至于铺到满屏大字）；手动倍数才能再放大。
 */

export type PdfZoom = 'width' | 'page' | number;

export const MIN_SCALE = 0.5;
export const MAX_SCALE = 4;
const ZOOM_STEP = 1.25;
const FIT_WIDTH_MAX = 1.5;

export function fitScale(zoom: PdfZoom, box: { width: number; height: number }, page: { width: number; height: number }): number {
  if (typeof zoom === 'number') return zoom;
  if (page.width <= 0 || page.height <= 0 || box.width <= 0) return 1;
  const byWidth = box.width / page.width;
  if (zoom === 'width') return Math.min(byWidth, FIT_WIDTH_MAX);
  return box.height > 0 ? Math.min(byWidth, box.height / page.height) : byWidth;
}

/** 点放大 / 缩小之后的倍数 */
export function steppedScale(scale: number, direction: 1 | -1): number {
  const next = direction === 1 ? scale * ZOOM_STEP : scale / ZOOM_STEP;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
}

/** 文档内查找：一页文字里出现了多少次（不分大小写） */
export function countMatches(text: string, query: string): number {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return 0;
  const hay = text.toLocaleLowerCase();
  let count = 0;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) count++;
  return count;
}
