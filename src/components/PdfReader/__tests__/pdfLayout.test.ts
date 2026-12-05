import { describe, expect, it } from 'vitest';
import { currentPageAt, layoutPages, MAX_PAGE_PIXELS, pageAtY, PAGE_GAP, renderScaleFor, visibleRange } from '../pdfLayout';

const A4 = { width: 595, height: 842 };

describe('layoutPages', () => {
  it('按倍数排页，页间留空隙，混排尺寸按各页自己的大小', () => {
    const layout = layoutPages([A4, { width: 842, height: 595 }, A4], 1);
    expect(layout.tops).toEqual([PAGE_GAP, PAGE_GAP * 2 + 842, PAGE_GAP * 3 + 842 + 595]);
    expect(layout.widths).toEqual([595, 842, 595]);
    expect(layout.maxWidth).toBe(842);
    expect(layout.totalHeight).toBe(PAGE_GAP * 4 + 842 * 2 + 595);
  });

  it('倍数取整到像素', () => {
    const layout = layoutPages([A4], 1.5);
    expect(layout.heights).toEqual([1263]);
    expect(layout.widths).toEqual([893]);
  });
});

describe('visibleRange / pageAtY / currentPageAt', () => {
  const layout = layoutPages(Array.from({ length: 500 }, () => A4), 1);
  const stride = 842 + PAGE_GAP;

  it('只挂视野碰到的页，前后各多一页', () => {
    expect(visibleRange(layout, 0, 900)).toEqual({ first: 0, last: 2 });
    const mid = visibleRange(layout, stride * 250 + PAGE_GAP + 10, 900);
    expect(mid).toEqual({ first: 249, last: 252 });
    expect(visibleRange(layout, layout.totalHeight, 900).last).toBe(499);
  });

  it('空文档不挂页', () => {
    expect(visibleRange(layoutPages([], 1), 0, 900)).toEqual({ first: 0, last: -1 });
  });

  it('y 在第一页上方算第一页', () => {
    expect(pageAtY(layout, 0)).toBe(0);
    expect(pageAtY(layout, stride * 3 + PAGE_GAP)).toBe(3);
  });

  it('当前页按视野上方三分之一那条线算', () => {
    expect(currentPageAt(layout, stride * 10, 900)).toBe(10);
    expect(currentPageAt(layout, stride * 10 + 700, 900)).toBe(11);
  });
});

describe('renderScaleFor', () => {
  it('平常按显示倍数乘屏幕倍数画', () => {
    expect(renderScaleFor(A4, 1.5, 2)).toBe(3);
  });

  it('像素超上限就降到正好封顶', () => {
    const s = renderScaleFor(A4, 4, 2);
    expect(s).toBeLessThan(8);
    expect(A4.width * A4.height * s * s).toBeCloseTo(MAX_PAGE_PIXELS, -2);
  });
});
