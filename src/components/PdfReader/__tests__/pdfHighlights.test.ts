import { describe, expect, it } from 'vitest';
import type { PdfPageGlyphs } from '@/services/pdf/pdfiumClient';
import { buildPageText, textOf, type PdfPageText } from '../pdfPageText';
import { findTextInPage, groupByPage, highlightPages, resolveHighlight, type PdfHighlightItem } from '../pdfHighlights';

/** 一页一行字（每字 5 点宽） */
function onePage(text: string): PdfPageText {
  const boxes: number[] = [];
  let x = 50;
  for (let i = 0; i < text.length; i++) { boxes.push(x, 100, 5, 10); x += 5; }
  const offsets = new Uint32Array(text.length + 1).map((_, i) => i);
  return buildPageText({ text, offsets, boxes: new Float32Array(boxes) } satisfies PdfPageGlyphs);
}

const item = (position: string, text: string, id = 'a1'): PdfHighlightItem => ({ id, color: 'yellow', note: '', position, text });

describe('PDF 高亮落回字', () => {
  const pages = [onePage('Alpha beta gamma delta'), onePage('epsilon zeta eta theta')];
  const textAt = (p: number) => pages[p];

  it('字区间位置直接用，原文核得上', () => {
    expect(resolveHighlight(item('page:1:6-10', 'beta'), textAt)).toEqual([{ page: 0, start: 6, end: 10 }]);
  });

  it('跨页：首页到页尾、末页从页首起', () => {
    const spans = resolveHighlight(item('page:1:17-2:7', 'delta epsilon'), textAt);
    expect(spans).toEqual([{ page: 0, start: 17, end: 22 }, { page: 1, start: 0, end: 7 }]);
  });

  it('原文对不上（文件换过版本）：按原文在起始页里找', () => {
    expect(resolveHighlight(item('page:1:0-4', 'gamma'), textAt)).toEqual([{ page: 0, start: 11, end: 16 }]);
    expect(resolveHighlight(item('page:1:0-4', 'nowhere'), textAt)).toBeNull();
  });

  it('页里的字还没抽出来：先信位置', () => {
    expect(resolveHighlight(item('page:3:2-5', 'xyz'), textAt)).toEqual([{ page: 2, start: 2, end: 5 }]);
  });

  it('老的整页摘录：按原文（忽略空白）在那页里找', () => {
    const spans = resolveHighlight(item('page:2', 'zeta  eta'), textAt);
    expect(spans).toHaveLength(1);
    const [{ start, end }] = spans!;
    expect(textOf(pages[1], start, end)).toBe('zeta eta');
    expect(resolveHighlight(item('page:2', 'zeta'), () => undefined)).toBeNull();
  });

  it('findTextInPage 找不到给 null', () => {
    expect(findTextInPage(pages[0], 'omega')).toBeNull();
    expect(findTextInPage(pages[0], '   ')).toBeNull();
  });

  it('按页分组：跨页的在每页都有', () => {
    const a = item('page:1:17-2:7', 'delta epsilon', 'a');
    const b = item('page:2', 'zeta', 'b');
    const c = item('para:3', 'x', 'c');
    const groups = groupByPage([a, b, c]);
    expect(groups.get(0)?.map(h => h.id)).toEqual(['a']);
    expect(groups.get(1)?.map(h => h.id)).toEqual(['a', 'b']);
    expect(highlightPages('para:3')).toEqual([]);
  });
});
