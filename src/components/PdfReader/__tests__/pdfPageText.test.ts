import { describe, expect, it } from 'vitest';
import type { PdfPageGlyphs } from '@/services/pdf/pdfiumClient';
import {
  buildPageText, caretAt, charsOfSpan, findInPage, isOverText, lineRangeAt, rectsFor, sentenceAround, textOf, wordAt,
} from '../pdfPageText';

interface LineSpec {
  text: string;
  x?: number;
  y: number;
  /** 字高（点）；西文字宽取一半，中日韩字取整字 */
  size?: number;
}

const CJK = /[⺀-鿿＀-￯　-〿]/;

/** 照 PDFium 的样子造一页：每行的字带框，行与行之间补一对没框的回车换行 */
function page(lines: LineSpec[]): PdfPageGlyphs {
  const chars: string[] = [];
  const boxes: number[] = [];
  lines.forEach((line, k) => {
    if (k > 0) {
      for (const ch of ['\r', '\n']) { chars.push(ch); boxes.push(0, 0, 0, 0); }
    }
    const size = line.size ?? 10;
    let x = line.x ?? 50;
    for (const ch of line.text) {
      const w = CJK.test(ch) ? size : size / 2;
      chars.push(ch);
      boxes.push(x, line.y, w, size);
      x += w;
    }
  });
  const offsets = new Uint32Array(chars.length + 1);
  let text = '';
  chars.forEach((ch, i) => { offsets[i] = text.length; text += ch; });
  offsets[chars.length] = text.length;
  return { text, offsets, boxes: new Float32Array(boxes) };
}

describe('buildPageText', () => {
  it('同一段里的行用空格接，段尾短行断段', () => {
    const pt = buildPageText(page([
      { text: 'The quick brown fox jumps', y: 100 },
      { text: 'over the lazy dog today.', y: 112 },
      { text: 'Short end.', y: 124 },
      { text: 'Next paragraph here ok.', y: 150 },
    ]));
    expect(pt.lines).toHaveLength(4);
    expect(pt.composed).toBe('The quick brown fox jumps over the lazy dog today. Short end.\nNext paragraph here ok.');
  });

  it('行尾连字符接小写字母：去掉连字符直接接', () => {
    const pt = buildPageText(page([
      { text: 'an extra-', y: 100 },
      { text: 'ordinary day', y: 112 },
    ]));
    expect(pt.composed).toBe('an extraordinary day');
  });

  it('中文行与行之间直接接，不补空格', () => {
    const pt = buildPageText(page([
      { text: '这是第一行文字', y: 100 },
      { text: '这是第二行文字', y: 112 },
    ]));
    expect(pt.composed).toBe('这是第一行文字这是第二行文字');
  });

  it('at 单调不减，最后一项是总长', () => {
    const pt = buildPageText(page([{ text: 'ab cd', y: 10 }, { text: 'ef', y: 22 }]));
    for (let i = 1; i < pt.at.length; i++) expect(pt.at[i]).toBeGreaterThanOrEqual(pt.at[i - 1]);
    expect(pt.at[pt.count]).toBe(pt.composed.length);
  });
});

describe('caretAt / rectsFor / textOf', () => {
  const pt = buildPageText(page([
    { text: 'Hello world', x: 50, y: 100 },
    { text: 'second line', x: 50, y: 112 },
  ]));

  it('点在字的左半边落在它前面，右半边落在它后面', () => {
    expect(caretAt(pt, 51, 105)).toBe(0);
    expect(caretAt(pt, 54, 105)).toBe(1);
    // 行尾右边：落在行尾
    expect(caretAt(pt, 500, 105)).toBe(11);
  });

  it('点在行与行之间、页边：就近的行', () => {
    expect(caretAt(pt, 10, 115)).toBe(pt.lines[1].start);
    expect(caretAt(pt, 52, 400)).toBe(pt.lines[1].start);
  });

  it('跨行的区间每行一块矩形，文字按行接起来', () => {
    const start = 6; // world
    const end = pt.lines[1].start + 6; // second
    const rects = rectsFor(pt, start, end);
    expect(rects).toHaveLength(2);
    expect(rects[0]).toMatchObject({ x: 80, y: 100, w: 25, h: 10 });
    expect(rects[1]).toMatchObject({ x: 50, y: 112, w: 30 });
    expect(textOf(pt, start, end)).toBe('world second');
  });

  it('isOverText 只认压在字行上的点', () => {
    expect(isOverText(pt, 60, 105)).toBe(true);
    expect(isOverText(pt, 60, 140)).toBe(false);
  });
});

describe('词、行、查找、句子', () => {
  const pt = buildPageText(page([
    { text: 'Reading is fun. PDFs are', y: 100 },
    { text: 'hard to select. Done.', y: 112 },
  ]));

  it('双击选词', () => {
    const at = pt.composed.indexOf('fun');
    const [s, e] = wordAt(pt, at + 1);
    expect(textOf(pt, s, e)).toBe('fun');
  });

  it('三击选行', () => {
    const [s, e] = lineRangeAt(pt, 3);
    expect(textOf(pt, s, e)).toBe('Reading is fun. PDFs are');
  });

  it('查找跨行也能找到，给的是字区间', () => {
    const hits = findInPage(pt, 'are hard');
    expect(hits).toHaveLength(1);
    expect(textOf(pt, hits[0][0], hits[0][1])).toBe('are hard');
    expect(rectsFor(pt, hits[0][0], hits[0][1])).toHaveLength(2);
  });

  it('charsOfSpan 与 composed 一一对应', () => {
    const from = pt.composed.indexOf('PDFs');
    const [s, e] = charsOfSpan(pt, from, from + 4);
    expect(textOf(pt, s, e)).toBe('PDFs');
  });

  it('上下文句子：从上一个句号后到下一个句号', () => {
    const from = pt.composed.indexOf('hard');
    const [s, e] = charsOfSpan(pt, from, from + 4);
    expect(sentenceAround(pt, s, e)).toBe('PDFs are hard to select.');
  });
});

describe('中文分词', () => {
  it('双击选的是词，不是整句', () => {
    const pt = buildPageText(page([{ text: '我们今天学习数学', y: 100 }]));
    const [s, e] = wordAt(pt, 4);
    const word = textOf(pt, s, e);
    expect(word.length).toBeGreaterThan(0);
    expect(word.length).toBeLessThan(8);
  });
});
