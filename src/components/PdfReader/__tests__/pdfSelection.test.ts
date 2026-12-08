import { describe, expect, it } from 'vitest';
import type { PdfPageGlyphs } from '@/services/pdf/pdfiumClient';
import { formatPdfRange, parsePdfRange, parsePosition } from '@/types/reader';
import { splitExcerptParagraphs } from '@/services/wiki/excerpts';
import { buildPageText, type PdfPageText } from '../pdfPageText';
import { isCollapsed, pageSpan, selectionContext, selectionPosition, selectionText } from '../pdfSelection';

function onePage(text: string): PdfPageText {
  const boxes: number[] = [];
  let x = 50;
  for (let i = 0; i < text.length; i++) { boxes.push(x, 100, 5, 10); x += 5; }
  const offsets = new Uint32Array(text.length + 1).map((_, i) => i);
  return buildPageText({ text, offsets, boxes: new Float32Array(boxes) } satisfies PdfPageGlyphs);
}

describe('PDF 选区', () => {
  const pages = [onePage('First page ends here'), onePage('second page starts. Then more.')];
  const textAt = (p: number) => pages[p];

  it('倒着拖也按先后排', () => {
    const sel = { anchor: { page: 0, index: 10 }, focus: { page: 0, index: 6 } };
    expect(pageSpan(sel, 0, 20)).toEqual([6, 10]);
    expect(selectionText(sel, textAt)).toBe('page');
  });

  it('跨页：首页取到页尾、末页从页首起，中间用空格接', () => {
    const sel = { anchor: { page: 0, index: 11 }, focus: { page: 1, index: 11 } };
    expect(pageSpan(sel, 0, pages[0].count)).toEqual([11, pages[0].count]);
    expect(pageSpan(sel, 1, pages[1].count)).toEqual([0, 11]);
    expect(selectionText(sel, textAt)).toBe('ends here second page');
    expect(selectionPosition(sel)).toBe('page:1:11-2:11');
    // 跨页不找句子
    expect(selectionContext(sel, textAt, 'x')).toBe('x');
  });

  it('同页的位置与上下文句子', () => {
    const sel = { anchor: { page: 1, index: 7 }, focus: { page: 1, index: 11 } };
    expect(selectionPosition(sel)).toBe('page:2:7-11');
    expect(selectionContext(sel, textAt, 'page')).toBe('second page starts.');
  });

  it('没拖开的选区算空', () => {
    expect(isCollapsed({ anchor: { page: 0, index: 3 }, focus: { page: 0, index: 3 } })).toBe(true);
    expect(pageSpan({ anchor: { page: 0, index: 3 }, focus: { page: 0, index: 3 } }, 0, 10)).toBeNull();
  });
});

describe('PDF 字区间的位置格式', () => {
  it('来回一致', () => {
    const r = { startPage: 3, start: 10, endPage: 3, end: 42 };
    expect(formatPdfRange(r)).toBe('page:3:10-42');
    expect(parsePdfRange('page:3:10-42')).toEqual(r);
    expect(parsePdfRange('page:3:10-4:2')).toEqual({ startPage: 3, start: 10, endPage: 4, end: 2 });
  });

  it('老的整页位置、坏格式认不出', () => {
    expect(parsePdfRange('page:3')).toBeNull();
    expect(parsePdfRange('page:3:10-5')).toBeNull();
    expect(parsePdfRange('page:3:1-2:5')).toBeNull();
  });

  it('只认页的老代码照样读得懂', () => {
    expect(parsePosition('page:12:340-388')).toEqual({ type: 'page', page: 12 });
    expect(splitExcerptParagraphs('a\nb', 'page:12:3-9')).toEqual(['a b']);
  });
});
