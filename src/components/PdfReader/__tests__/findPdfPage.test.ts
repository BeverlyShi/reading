/**
 * PDF 按页查找只在给定容器里找：同屏挂着两份 PDF 时，各找各的同号页。
 */

import { describe, expect, it } from 'vitest';
import { findPdfPage } from '../findPdfPage';

function pdfContainer(): { container: HTMLDivElement; page3: HTMLDivElement } {
  const container = document.createElement('div');
  let page3!: HTMLDivElement;
  for (const n of [2, 3, 4]) {
    const page = document.createElement('div');
    page.id = `pdf-page-${n}`;
    if (n === 3) page3 = page;
    container.appendChild(page);
  }
  document.body.appendChild(container);
  return { container, page3 };
}

describe('findPdfPage', () => {
  it('两个容器里各有第 3 页：传哪个容器就返回哪个容器里的那一页', () => {
    const first = pdfContainer();
    const second = pdfContainer();
    expect(findPdfPage(first.container, 3)).toBe(first.page3);
    expect(findPdfPage(second.container, 3)).toBe(second.page3);
    expect(findPdfPage(second.container, 9)).toBeNull();
  });

  it('容器为 null / undefined 时返回 null', () => {
    pdfContainer();
    expect(findPdfPage(null, 3)).toBeNull();
    expect(findPdfPage(undefined, 3)).toBeNull();
  });
});
