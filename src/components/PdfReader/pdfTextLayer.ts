/**
 * pdfTextLayer — 盖在页面图上的透明文字层：能划选、复制、查找标黄，看到的字是底下的图。
 *
 * 每段文字（PDFium 给的 run）一个 span，按 PDF 点摆在原位；整层按显示倍数用 CSS transform 缩放，
 * 所以改倍数、拖宽窄时文字层不用重排。字体量不准，就把每段横向拉 / 压到和原文一样宽，选区才对得上字。
 */

import type { PdfTextRun } from '@/services/pdf/pdfiumClient';

const FONT_FAMILY = 'sans-serif';
let measureCtx: CanvasRenderingContext2D | null | undefined;

function measure(text: string, fontSize: number): number {
  if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return 0;
  measureCtx.font = `${fontSize}px ${FONT_FAMILY}`;
  return measureCtx.measureText(text).width;
}

/** 往 container 里铺这一页的文字（先清空）。runs 的坐标是 PDF 点 */
export function buildTextLayer(container: HTMLElement, runs: readonly PdfTextRun[]) {
  const frag = document.createDocumentFragment();
  for (const run of runs) {
    const span = document.createElement('span');
    // 段框的高度含行距，字号取它的八成五，量出来的宽再按原文的宽拉齐
    const fontSize = Math.max(1, run.h * 0.85);
    span.textContent = run.text;
    span.style.left = `${run.x}px`;
    span.style.top = `${run.y}px`;
    span.style.fontSize = `${fontSize}px`;
    span.style.lineHeight = `${run.h}px`;
    const width = measure(run.text, fontSize);
    if (width > 0 && run.w > 0) span.style.transform = `scaleX(${run.w / width})`;
    frag.appendChild(span);
    // 段与段之间补个换行：复制整段时不会把两行粘成一个词
    frag.appendChild(document.createElement('br'));
  }
  container.replaceChildren(frag);
}

/** 把文字层里含 query 的片段标出来；只按段标，跨段的词标不到，但这一页已经跳到了 */
export function markTextLayer(container: HTMLElement | null, query: string | undefined) {
  if (!container) return;
  const needle = query?.trim().toLocaleLowerCase();
  for (const span of container.querySelectorAll('span')) {
    const hit = !!needle && (span.textContent ?? '').toLocaleLowerCase().includes(needle);
    span.classList.toggle('bg-warning/40', hit);
  }
}
