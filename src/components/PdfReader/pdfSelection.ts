/**
 * pdfSelection — PDF 选区（可跨页）的纯计算：起止排序、每页选了哪段、拼文字、记位置、找句子。
 * 选区由「按下的那个插入点」（anchor）和「拖到的插入点」（focus）构成，页从 0 起。
 */

import { formatPdfRange, type PdfTextRange } from '@/types/reader';
import { sentenceAround, textOf, type PdfPageText } from './pdfPageText';

export interface PdfCaret {
  /** 从 0 起 */
  page: number;
  /** 插入点：第 index 个字前面 */
  index: number;
}

export interface PdfSelection {
  anchor: PdfCaret;
  focus: PdfCaret;
}

export function caretBefore(a: PdfCaret, b: PdfCaret): boolean {
  return a.page < b.page || (a.page === b.page && a.index < b.index);
}

export function orderedCarets(sel: PdfSelection): [PdfCaret, PdfCaret] {
  return caretBefore(sel.focus, sel.anchor) ? [sel.focus, sel.anchor] : [sel.anchor, sel.focus];
}

export function isCollapsed(sel: PdfSelection | null): boolean {
  if (!sel) return true;
  return sel.anchor.page === sel.focus.page && sel.anchor.index === sel.focus.index;
}

/** 这一页选中了哪段字 [start, end)；没选到这页返回 null。中间整页选中时 end 给 count */
export function pageSpan(sel: PdfSelection | null, page: number, count: number): [number, number] | null {
  if (!sel || isCollapsed(sel)) return null;
  const [from, to] = orderedCarets(sel);
  if (page < from.page || page > to.page) return null;
  const start = page === from.page ? from.index : 0;
  const end = page === to.page ? to.index : count;
  return end > start ? [start, end] : null;
}

const CJK_EDGE = /[⺀-鿿豈-﫿＀-￯　-〿]/; // i18n-exception: 中日韩字符区间，不是文案

/** 选中的文字：各页的那段按顺序接起来（跨页处同一段落里的接法：中日韩直接接，其余空一格） */
export function selectionText(sel: PdfSelection, textAt: (page: number) => PdfPageText | undefined): string {
  const [from, to] = orderedCarets(sel);
  let out = '';
  for (let page = from.page; page <= to.page; page++) {
    const pt = textAt(page);
    if (!pt) continue;
    const span = pageSpan(sel, page, pt.count);
    if (!span) continue;
    const piece = textOf(pt, span[0], span[1]);
    if (!piece) continue;
    if (out) out += CJK_EDGE.test(out.at(-1) ?? '') || CJK_EDGE.test(piece[0]) ? '' : ' ';
    out += piece;
  }
  return out;
}

/** 选区的位置（存进摘录 / 引用角标的 pos）：跨页时止点落在最后一页 */
export function selectionRange(sel: PdfSelection): PdfTextRange {
  const [from, to] = orderedCarets(sel);
  return { startPage: from.page + 1, start: from.index, endPage: to.page + 1, end: to.index };
}

export function selectionPosition(sel: PdfSelection): string {
  return formatPdfRange(selectionRange(sel));
}

/** 翻译的上下文句子：只在一页之内找，跨页就用选中的文字本身 */
export function selectionContext(sel: PdfSelection, textAt: (page: number) => PdfPageText | undefined, fallback: string): string {
  const [from, to] = orderedCarets(sel);
  if (from.page !== to.page) return fallback;
  const pt = textAt(from.page);
  return (pt && sentenceAround(pt, from.index, to.index)) || fallback;
}
