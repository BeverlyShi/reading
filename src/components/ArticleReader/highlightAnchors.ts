/**
 * highlightAnchors — 文章里的高亮落回正文：摘录页只记了「从第几段起」（para:N）和原文，
 * 这里按原文在正文里找回 Range（文本锚定，不改段落编号的口径）。
 *
 * 比对前两边都把空白压成一个空格：摘录落盘时原文做过同样的整理（excerpts.flattenText），
 * 正文 DOM 里的换行、缩进、&nbsp; 也一并抹平。先从起始段往后找，找不到（正文改过、段号偏了）再从头找一遍。
 */

export interface HighlightAnchorInput {
  id: string;
  /** 起始段号（para:N 的 N）；不知道就是 null */
  para: number | null;
  paragraphs: string[];
}

interface TextIndex {
  /** 压过空白的正文 */
  text: string;
  /** text 每个字对应的文字节点与偏移 */
  at: Array<[Text, number]>;
  /** 每个文字节点在 text 里的起点（找段落起点用） */
  nodeStart: Map<Text, number>;
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

function buildTextIndex(root: Element): TextIndex {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: node => (node.parentElement?.closest('[data-article-header], script, style')
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT),
  });
  let text = '';
  const at: TextIndex['at'] = [];
  const nodeStart = new Map<Text, number>();
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodeStart.set(node, text.length);
    const value = node.data;
    for (let i = 0; i < value.length; i++) {
      const ch = /\s/.test(value[i]) ? ' ' : value[i];
      if (ch === ' ' && (text.length === 0 || text.endsWith(' '))) continue;
      text += ch;
      at.push([node, i]);
    }
  }
  return { text, at, nodeStart };
}

/** 这一段在压过空白的正文里从哪开始 */
function paraStart(root: Element, index: TextIndex, para: number | null): number {
  if (para === null) return 0;
  const el = root.querySelector(`[data-para-index="${para}"]`);
  if (!el) return 0;
  const walker = root.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const start = index.nodeStart.get(node);
    if (start !== undefined) return start;
  }
  return 0;
}

function locate(index: TextIndex, paragraphs: string[], from: number): [number, number] | null {
  const first = normalize(paragraphs[0] ?? '');
  const last = normalize(paragraphs[paragraphs.length - 1] ?? '');
  if (!first) return null;
  const start = index.text.indexOf(first, from);
  if (start < 0) return null;
  if (paragraphs.length === 1) return [start, start + first.length];
  const lastAt = index.text.indexOf(last, start + first.length);
  return lastAt < 0 ? null : [start, lastAt + last.length];
}

/** 一趟建好正文索引，把每条高亮落成 Range；落不回去的（正文变了）不出现在结果里 */
export function anchorHighlights(root: Element, items: HighlightAnchorInput[]): Map<string, Range> {
  const ranges = new Map<string, Range>();
  if (items.length === 0) return ranges;
  const index = buildTextIndex(root);
  for (const item of items) {
    const span = locate(index, item.paragraphs, paraStart(root, index, item.para))
      ?? locate(index, item.paragraphs, 0);
    if (!span) continue;
    const [startNode, startOffset] = index.at[span[0]];
    const [endNode, endOffset] = index.at[span[1] - 1];
    const range = root.ownerDocument.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset + 1);
    ranges.set(item.id, range);
  }
  return ranges;
}

/** 点在哪条高亮上（视口坐标）；后画的盖在先画的上面，所以倒着找 */
export function highlightAt(ranges: Map<string, Range>, x: number, y: number): string | null {
  const entries = [...ranges].reverse();
  for (const [id, range] of entries) {
    for (const rect of range.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return id;
    }
  }
  return null;
}
