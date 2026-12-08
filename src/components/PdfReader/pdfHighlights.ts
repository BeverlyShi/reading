/**
 * pdfHighlights — PDF 上的高亮落回字：摘录页里一条带位置的摘录，换成「第几页第几个字到第几个字」。
 *
 * - 新的位置 `page:页:起-止`（可跨页）直接用；页里的字已经抽出来时，拿原文核一下（忽略空白），
 *   对不上（文件换过版本）就退回按原文在起始页里找。
 * - 老的整页位置 `page:N`（按字划选之前存的摘录）：按原文在第 N 页里找，找到了就是一处高亮。
 *
 * 纯计算，页里的字由调用方给（没抽出来的页给 undefined）。
 */

import type { HighlightColor } from '@/services/wiki/highlights';
import { parsePdfRange, parsePosition } from '@/types/reader';
import { charsOfSpan, textOf, type PdfPageText } from './pdfPageText';

/** 阅读器画高亮要的那几样（Highlight 的子集，页面组件只收这些） */
export interface PdfHighlightItem {
  id: string;
  color: HighlightColor;
  /** 笔记（没写就是空串）：页边标记、悬停预览用 */
  note: string;
  position: string;
  /** 原文（跨段的用空格接起来） */
  text: string;
}

/** 一页里的一段：页从 0 起，[start, end) 是字序号 */
export interface PdfSpan {
  page: number;
  start: number;
  end: number;
}

const squash = (s: string) => s.replace(/\s+/g, '');

/** 高亮涉及哪几页（从 0 起）；位置认不出返回空 */
export function highlightPages(position: string): number[] {
  const range = parsePdfRange(position);
  if (range) {
    const pages: number[] = [];
    for (let p = range.startPage; p <= range.endPage; p++) pages.push(p - 1);
    return pages;
  }
  const pos = parsePosition(position);
  return pos.type === 'page' && pos.page >= 1 ? [pos.page - 1] : [];
}

/** 在一页里按原文找（忽略空白）；找不到返回 null */
export function findTextInPage(pt: PdfPageText, text: string): [number, number] | null {
  const needle = squash(text);
  if (!needle) return null;
  // 去掉空白的整页文字，记下每个字符在 composed 里的位置
  const map: number[] = [];
  let hay = '';
  const src = pt.composed;
  for (let i = 0; i < src.length; i++) {
    if (/\s/.test(src[i])) continue;
    map.push(i);
    hay += src[i];
  }
  const at = hay.indexOf(needle);
  if (at === -1) return null;
  const from = map[at];
  const to = map[at + needle.length - 1] + 1;
  return charsOfSpan(pt, from, to);
}

/**
 * 高亮落在哪几段字上。textAt(page) 给已经抽出来的页（从 0 起）。
 * 返回 null：这一处现在落不回去（老位置的页还没抽字、原文找不到）。
 */
export function resolveHighlight(item: PdfHighlightItem, textAt: (page: number) => PdfPageText | undefined): PdfSpan[] | null {
  const range = parsePdfRange(item.position);
  if (range) {
    const spans: PdfSpan[] = [];
    let known = true;
    let text = '';
    for (let p = range.startPage; p <= range.endPage; p++) {
      const page = p - 1;
      const pt = textAt(page);
      const start = p === range.startPage ? range.start : 0;
      const end = p === range.endPage ? range.end : (pt?.count ?? Number.MAX_SAFE_INTEGER);
      if (!pt) known = false;
      else text += textOf(pt, start, Math.min(end, pt.count));
      spans.push({ page, start, end: pt ? Math.min(end, pt.count) : end });
    }
    // 字都在手上就核一下原文；核不上按原文在起始页里找
    if (!known || !item.text || squash(text) === squash(item.text)) return spans;
    const pt = textAt(range.startPage - 1);
    const found = pt ? findTextInPage(pt, item.text) : null;
    return found ? [{ page: range.startPage - 1, start: found[0], end: found[1] }] : null;
  }
  const pos = parsePosition(item.position);
  if (pos.type !== 'page') return null;
  const pt = textAt(pos.page - 1);
  const found = pt ? findTextInPage(pt, item.text) : null;
  return found ? [{ page: pos.page - 1, start: found[0], end: found[1] }] : null;
}

/** 按页分组（页面组件只拿自己那页的；同一处跨页就在几页里各出现一次） */
export function groupByPage(items: readonly PdfHighlightItem[]): Map<number, PdfHighlightItem[]> {
  const out = new Map<number, PdfHighlightItem[]>();
  for (const item of items) {
    for (const page of highlightPages(item.position)) {
      const list = out.get(page);
      if (list) list.push(item);
      else out.set(page, [item]);
    }
  }
  return out;
}
