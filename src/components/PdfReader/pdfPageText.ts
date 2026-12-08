/**
 * pdfPageText — 一页 PDF 的字怎么排成行、点在哪个字上、一段字占哪几块矩形、拼出来是什么文字。
 *
 * 输入是后台线程给的逐字数据（PdfPageGlyphs：每个字的文字和框，序号就是 PDFium 的 char index）。
 * 这里全是纯计算，不碰 DOM：划选时每帧只做一次「点 → 字」的查找和「区间 → 矩形」的换算，
 * 一页几十行、几千字，都是线性扫一遍行、二分不必要，单帧远不到 1ms。
 *
 * 坐标一律是 PDF 点、页面左上原点；显示时由页面外层按倍数缩放。
 */

import type { PdfPageGlyphs } from '@/services/pdf/pdfiumClient';

/** 一行：同一行上连着的字。start / end 是这一行第一个、最后一个有框的字的序号（end 不含） */
export interface PdfLine {
  start: number;
  end: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfPageText {
  /** 字数（PDFium 的 char 数） */
  count: number;
  glyphs: PdfPageGlyphs;
  lines: PdfLine[];
  /** 整页拼好的文字：行内照原样，行与行之间按断段 / 连词规则接（见 joinLines） */
  composed: string;
  /** 第 i 个字从 composed 的哪个位置开始（长度 count + 1，单调不减）；行间补出来的字指向行尾 */
  at: Uint32Array;
}

/** 第 i 个字的文字 */
export function charOf(g: PdfPageGlyphs, i: number): string {
  return g.text.slice(g.offsets[i], g.offsets[i + 1]);
}

function hasBox(g: PdfPageGlyphs, i: number): boolean {
  return g.boxes[i * 4 + 2] > 0 && g.boxes[i * 4 + 3] > 0;
}

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/; // i18n-exception: 中日韩字符区间，不是文案
const LATIN_LOWER = /^[a-zß-ÿ]/;

/**
 * 两行算不算同一行：上下重叠超过矮的那行的一半，且没往回退（往左退了一大截是换了一行，
 * 比如双栏里同一高度的另一栏）。
 */
function sameRow(line: PdfLine, x: number, y: number, h: number): boolean {
  const overlap = Math.min(line.bottom, y + h) - Math.max(line.top, y);
  const minH = Math.min(line.bottom - line.top, h);
  return overlap >= minH * 0.5 && x >= line.right - Math.max(h, line.bottom - line.top);
}

/** 按字的先后（PDFium 的阅读顺序）把有框的字串成行；PDFium 自己补的换行也算断行 */
export function buildLines(g: PdfPageGlyphs): PdfLine[] {
  const count = g.offsets.length - 1;
  const lines: PdfLine[] = [];
  let cur: PdfLine | null = null;
  let breakPending = false;
  for (let i = 0; i < count; i++) {
    if (!hasBox(g, i)) {
      const ch = charOf(g, i);
      if (ch === '\n' || ch === '\r') breakPending = true;
      continue;
    }
    const x = g.boxes[i * 4];
    const y = g.boxes[i * 4 + 1];
    const w = g.boxes[i * 4 + 2];
    const h = g.boxes[i * 4 + 3];
    if (!cur || breakPending || !sameRow(cur, x, y, h)) {
      cur = { start: i, end: i + 1, left: x, top: y, right: x + w, bottom: y + h };
      lines.push(cur);
    } else {
      cur.end = i + 1;
      cur.left = Math.min(cur.left, x);
      cur.top = Math.min(cur.top, y);
      cur.right = Math.max(cur.right, x + w);
      cur.bottom = Math.max(cur.bottom, y + h);
    }
    breakPending = false;
  }
  return lines;
}

/** 一行里 [from, to) 的文字（跳过 PDFium 补的回车换行） */
function lineText(g: PdfPageGlyphs, from: number, to: number): string {
  let out = '';
  for (let i = from; i < to; i++) {
    const ch = charOf(g, i);
    if (ch !== '\n' && ch !== '\r') out += ch;
  }
  return out;
}

/**
 * 行与行之间接什么：断段给换行；同一段里，行尾连字符接小写字母就去掉连字符直接接，
 * 中日韩字之间直接接，其余补一个空格。
 * 断段的判定：两行之间空得比半行还多，或上一行明显没写到栏的右边（段尾短行）。
 */
function joiner(prev: PdfLine, next: PdfLine, prevText: string, nextText: string, columnRight: number): { cut: number; glue: string } {
  const lh = Math.max(1, prev.bottom - prev.top);
  const gap = next.top - prev.bottom;
  const shortLine = prev.right < columnRight - lh * 2;
  if (gap > lh * 0.7 || shortLine) return { cut: 0, glue: '\n' };
  const last = prevText.at(-1) ?? '';
  const first = nextText[0] ?? '';
  if (last === '-' && LATIN_LOWER.test(first) && /[a-z]-$/i.test(prevText)) return { cut: 1, glue: '' };
  if (CJK.test(last) || CJK.test(first)) return { cut: 0, glue: '' };
  if (/\s$/.test(prevText) || /^\s/.test(nextText)) return { cut: 0, glue: '' };
  return { cut: 0, glue: ' ' };
}

/** 一行所在那一栏的右边：左边对得齐（差不到两个字，首行缩进也算）的那些行里最靠右的 */
function columnRights(lines: PdfLine[]): number[] {
  return lines.map(line => {
    const lh = line.bottom - line.top;
    let right = line.right;
    for (const other of lines) {
      if (Math.abs(other.left - line.left) < lh * 2) right = Math.max(right, other.right);
    }
    return right;
  });
}

export function buildPageText(g: PdfPageGlyphs): PdfPageText {
  const count = g.offsets.length - 1;
  const lines = buildLines(g);
  const rights = columnRights(lines);
  const at = new Uint32Array(count + 1);
  let composed = '';
  let pos = 0; // 下一个还没记 at 的字
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    // 行前没框的字（上一行尾巴后面补的空格、换行）都指到这里
    for (; pos < line.start; pos++) at[pos] = composed.length;
    const text = lineText(g, line.start, line.end);
    for (let i = line.start; i < line.end; i++) {
      at[i] = composed.length;
      const ch = charOf(g, i);
      if (ch !== '\n' && ch !== '\r') composed += ch;
    }
    pos = line.end;
    const next = lines[k + 1];
    if (next) {
      const { cut, glue } = joiner(line, next, text, lineText(g, next.start, next.end), rights[k]);
      if (cut) composed = composed.slice(0, composed.length - cut);
      composed += glue;
    }
  }
  for (; pos <= count; pos++) at[pos] = composed.length;
  return { count, glyphs: g, lines, composed, at };
}

/** 点（PDF 点）落在哪个字前面：返回插入点序号（0..count）。页上没有字返回 null */
export function caretAt(pt: PdfPageText, x: number, y: number): number | null {
  const { lines, glyphs: g } = pt;
  if (lines.length === 0) return null;
  let best: PdfLine | null = null;
  let bestDy = Infinity;
  let bestDx = Infinity;
  for (const line of lines) {
    const dy = y < line.top ? line.top - y : y > line.bottom ? y - line.bottom : 0;
    const dx = x < line.left ? line.left - x : x > line.right ? x - line.right : 0;
    if (dy < bestDy || (dy === bestDy && dx < bestDx)) {
      best = line;
      bestDy = dy;
      bestDx = dx;
    }
  }
  const line = best!;
  for (let i = line.start; i < line.end; i++) {
    if (!hasBox(g, i)) continue;
    const bx = g.boxes[i * 4];
    const bw = g.boxes[i * 4 + 2];
    if (x < bx + bw / 2) return i;
  }
  return line.end;
}

/** 点是不是压在某一行字上（鼠标指针显示成文本光标用） */
export function isOverText(pt: PdfPageText, x: number, y: number): boolean {
  for (const line of pt.lines) {
    if (x >= line.left && x <= line.right && y >= line.top && y <= line.bottom) return true;
  }
  return false;
}

/** [start, end) 这些字占的矩形，每行一块（PDF 点） */
export function rectsFor(pt: PdfPageText, start: number, end: number): PdfRect[] {
  const out: PdfRect[] = [];
  if (end <= start) return out;
  const { glyphs: g } = pt;
  for (const line of pt.lines) {
    if (line.end <= start) continue;
    if (line.start >= end) break;
    const s = Math.max(start, line.start);
    const e = Math.min(end, line.end);
    let left = Infinity;
    let right = -Infinity;
    for (let i = s; i < e; i++) {
      if (!hasBox(g, i)) continue;
      left = Math.min(left, g.boxes[i * 4]);
      right = Math.max(right, g.boxes[i * 4] + g.boxes[i * 4 + 2]);
    }
    if (right > left) out.push({ x: left, y: line.top, w: right - left, h: line.bottom - line.top });
  }
  return out;
}

/** [start, end) 的文字（行间按 composed 的接法，首尾空白去掉） */
export function textOf(pt: PdfPageText, start: number, end: number): string {
  if (end <= start) return '';
  return pt.composed.slice(pt.at[start], pt.at[Math.min(end, pt.count)]).trim();
}

/** composed 里的位置 → 字的序号（at 里最后一个 ≤ offset 的） */
export function charAtOffset(pt: PdfPageText, offset: number): number {
  let lo = 0;
  let hi = pt.count;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pt.at[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** composed 的 [from, to) 换回字区间 */
export function charsOfSpan(pt: PdfPageText, from: number, to: number): [number, number] {
  const start = charAtOffset(pt, from);
  let end = charAtOffset(pt, Math.max(from, to - 1)) + 1;
  // 同一位置上挤着好几个字（行间补的字）时，往后收到真正覆盖 to 的那个
  while (end < pt.count && pt.at[end] < to) end++;
  return [start, Math.min(end, pt.count)];
}

/** 页里所有含 query 的地方（不分大小写），按字区间给 */
export function findInPage(pt: PdfPageText, query: string): [number, number][] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const hay = pt.composed.toLocaleLowerCase();
  const out: [number, number][] = [];
  for (let from = hay.indexOf(needle); from !== -1; from = hay.indexOf(needle, from + needle.length)) {
    out.push(charsOfSpan(pt, from, from + needle.length));
  }
  return out;
}

const segmenters = new Map<string, Intl.Segmenter>();
function wordSegmenter(): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) return null;
  let seg = segmenters.get('word');
  if (!seg) {
    seg = new Intl.Segmenter(undefined, { granularity: 'word' });
    segmenters.set('word', seg);
  }
  return seg;
}

/** 双击：这个字所在的词（Intl.Segmenter 分词，中文按词典切）；不是词（空格、标点）就只要这一个字 */
export function wordAt(pt: PdfPageText, index: number): [number, number] {
  const i = Math.max(0, Math.min(index, pt.count - 1));
  const line = lineOf(pt, i);
  if (!line) return [i, Math.min(i + 1, pt.count)];
  const from = pt.at[line.start];
  const to = pt.at[line.end];
  const offset = pt.at[i] - from;
  const seg = wordSegmenter();
  if (seg) {
    for (const part of seg.segment(pt.composed.slice(from, to))) {
      if (offset >= part.index && offset < part.index + part.segment.length) {
        if (!part.isWordLike) break;
        return charsOfSpan(pt, from + part.index, from + part.index + part.segment.length);
      }
    }
  }
  return [i, i + 1];
}

/** 三击：整行 */
export function lineRangeAt(pt: PdfPageText, index: number): [number, number] {
  const line = lineOf(pt, index);
  return line ? [line.start, line.end] : [index, index];
}

function lineOf(pt: PdfPageText, index: number): PdfLine | null {
  let found: PdfLine | null = null;
  for (const line of pt.lines) {
    if (line.start > index) break;
    found = line;
  }
  return found ?? pt.lines[0] ?? null;
}

const SENTENCE_END = /[.!?。！？…]/;
/** 翻译要的上下文：选区所在的整句（往前往后找到句末标点或断段，最长 400 字） */
export function sentenceAround(pt: PdfPageText, start: number, end: number): string {
  const text = pt.composed;
  let from = pt.at[start];
  let to = pt.at[Math.min(end, pt.count)];
  const limit = 400;
  while (from > 0 && to - from < limit && !SENTENCE_END.test(text[from - 1]) && text[from - 1] !== '\n') from--;
  while (to < text.length && to - from < limit && text[to - 1] !== '\n' && !SENTENCE_END.test(text[to - 1] ?? '')) to++;
  return text.slice(from, to).trim();
}
