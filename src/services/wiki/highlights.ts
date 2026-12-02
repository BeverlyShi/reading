/**
 * highlights — 阅读页的高亮与笔记，读写的都是这份资料的摘录页（见 excerpts.ts）
 *
 * 高亮不另开存储：摘录页里带位置的一条摘录就是一处高亮。条目的口径照 excerpts.ts：
 *
 *     原文第一段 ^a1b2c3
 *
 *     原文最后一段 [[book:<id>?pos=<位置>&color=green]] ^d4e5f6
 *
 *     译：……
 *
 *     笔记：……
 *
 * - 高亮的 id = 最后一段的块 id（EPUB 画线一直拿它当 annotation id）。
 * - 颜色挂在段尾书角标的 `color` 参数上，黄色是默认、不写。
 * - 笔记是条目后面一段「笔记：」，跟在「译：」后面；笔记里的换行留成段内换行，不留空行。
 *
 * 这里只有纯函数（解析、改写一页 markdown）和两条读写入口；刷新索引、提示由调用方（useBookHighlights）管。
 */

import { BLOCK_ID_TAIL } from './blockIds';
import { bookCitationRaw } from './bookReference';
import { markUserEdit } from './pageAttribution';
import { readFile, writeFile } from './wikiService';
import type { WikiIndex } from './wikiIndex';

export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type HighlightColor = typeof HIGHLIGHT_COLORS[number];
export const DEFAULT_HIGHLIGHT_COLOR: HighlightColor = 'yellow';

// i18n-exception: 写进摘录页正文的固定前缀（落盘数据），与「译：」同一口径
export const NOTE_PREFIX = '笔记：';
// i18n-exception: 同上，excerpts.ts 写入的译文前缀
const TRANSLATION_PREFIX = '译：';

export interface Highlight {
  /** 最后一段的块 id */
  id: string;
  /** 落在哪一页摘录页 */
  rel: string;
  /** 阅读器给的位置原样（para:N / page:N / epubcfi(…)） */
  position: string;
  /** 原文，跨段的按段排好 */
  paragraphs: string[];
  color: HighlightColor;
  note: string;
}

export type HighlightChange =
  | { kind: 'color'; color: HighlightColor }
  | { kind: 'note'; note: string }
  | { kind: 'delete' };

export function isHighlightColor(value: unknown): value is HighlightColor {
  return typeof value === 'string' && (HIGHLIGHT_COLORS as readonly string[]).includes(value);
}

/** 写进角标的颜色参数：默认色不写，免得老条目和新条目两种写法 */
export function citationColor(color: HighlightColor | undefined): HighlightColor | undefined {
  return color && color !== DEFAULT_HIGHLIGHT_COLOR ? color : undefined;
}

/** 笔记落盘前的整理：去掉首尾空白，空行压成段内换行（空行会把笔记切成两块，后半截就不认了） */
export function normalizeNote(note: string): string {
  return note.trim().replace(/\r\n/g, '\n').replace(/\n(?:[ \t]*\n)+/g, '\n');
}

interface Block {
  text: string;
  start: number;
  end: number;
}

/** 按空行切块，带回每块在原文里的起止（改写时原样拼回，块外的内容一个字不动） */
function splitBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const re = /\S[\s\S]*?(?=\n[ \t]*\n|\s*$)/g;
  for (let m = re.exec(markdown); m; m = re.exec(markdown)) {
    blocks.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  return blocks;
}

interface ParsedEntry {
  highlight: Omit<Highlight, 'rel'>;
  /** 第一段的起点 */
  start: number;
  /** 最后一块（原文 / 译 / 笔记）的终点 */
  end: number;
  citation: { start: number; end: number };
  noteBlock: Block | null;
}

function citationPattern(bookId: string): RegExp {
  const id = bookId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\s*\\[\\[book:${id}\\?([^\\]|]*)\\]\\]`);
}

function parseEntries(markdown: string, bookId: string): ParsedEntry[] {
  const citationRe = citationPattern(bookId);
  const entries: ParsedEntry[] = [];
  let pending: Block[] = [];
  let last: ParsedEntry | null = null;

  for (const block of splitBlocks(markdown)) {
    if (last && block.text.startsWith(TRANSLATION_PREFIX)) {
      last.end = block.end;
      continue;
    }
    if (last && !last.noteBlock && block.text.startsWith(NOTE_PREFIX)) {
      last.noteBlock = block;
      last.highlight.note = block.text.slice(NOTE_PREFIX.length).trim();
      last.end = block.end;
      continue;
    }
    last = null;
    const tail = BLOCK_ID_TAIL.exec(block.text);
    if (!tail) {
      pending = [];
      continue;
    }
    const citation = citationRe.exec(block.text);
    const params = citation ? new URLSearchParams(citation[1]) : null;
    const position = params?.get('pos');
    if (!citation || !position) {
      pending.push(block);
      continue;
    }
    const color = params!.get('color');
    const first = pending[0] ?? block;
    const paragraphs = [...pending, block].map(b => b.text
      .replace(BLOCK_ID_TAIL, '')
      .replace(citationRe, '')
      .trim());
    const entry: ParsedEntry = {
      highlight: {
        id: tail[1],
        position,
        paragraphs,
        color: isHighlightColor(color) ? color : DEFAULT_HIGHLIGHT_COLOR,
        note: '',
      },
      start: first.start,
      end: block.end,
      citation: { start: block.start + citation.index, end: block.start + citation.index + citation[0].length },
      noteBlock: null,
    };
    entries.push(entry);
    last = entry;
    pending = [];
  }
  return entries;
}

/** 一页摘录页里，这本书带位置的条目都是高亮（没位置的转写稿摘录不算，阅读器里画不出来） */
export function parseHighlights(markdown: string, bookId: string, rel: string): Highlight[] {
  return parseEntries(markdown, bookId).map(entry => ({ ...entry.highlight, rel }));
}

/** 改一条高亮（颜色 / 笔记 / 删除）后的整页 markdown；找不到这一条返回 null */
export function applyHighlightChange(markdown: string, bookId: string, id: string, change: HighlightChange): string | null {
  const entry = parseEntries(markdown, bookId).find(e => e.highlight.id === id);
  if (!entry) return null;
  const splice = (start: number, end: number, text: string) => markdown.slice(0, start) + text + markdown.slice(end);

  if (change.kind === 'color') {
    const citation = ` ${bookCitationRaw(bookId, entry.highlight.position, { color: citationColor(change.color) })}`;
    return splice(entry.citation.start, entry.citation.end, citation);
  }
  if (change.kind === 'note') {
    const note = normalizeNote(change.note);
    const { noteBlock } = entry;
    if (noteBlock) {
      // 清空笔记 = 连同前面的空行一起拿掉这一块
      return note
        ? splice(noteBlock.start, noteBlock.end, `${NOTE_PREFIX}${note}`)
        : splice(trimmedEnd(markdown, noteBlock.start), noteBlock.end, '');
    }
    return note ? splice(entry.end, entry.end, `\n\n${NOTE_PREFIX}${note}`) : markdown;
  }
  // 删除：整条连同前面的空行拿掉；条目在开头时吃掉后面的空行
  const start = trimmedEnd(markdown, entry.start);
  return start === 0
    ? markdown.slice(markdown.slice(entry.end).search(/\S|$/) + entry.end)
    : splice(start, entry.end, '');
}

/** `at` 往前退过空白，停在上一块的末尾 */
function trimmedEnd(markdown: string, at: number): number {
  let i = at;
  while (i > 0 && /\s/.test(markdown[i - 1])) i -= 1;
  return i;
}

/** 这本书的全部高亮：它的每一页摘录页都读一遍（通常只有一页） */
export async function readBookHighlights(root: string, index: Pick<WikiIndex, 'bookIdToExcerpts' | 'byRel'>, bookId: string): Promise<Highlight[]> {
  const rels = (index.bookIdToExcerpts.get(bookId) ?? []).filter(rel => index.byRel.has(rel));
  const pages = await Promise.all(rels.map(async rel => parseHighlights(await readFile(root, rel), bookId, rel)));
  return pages.flat();
}

/** 落盘一条改动：读 → 改 → 写 → 记归属。这一条已经不在了（摘录页被手改过）返回 false */
export async function writeHighlightChange(root: string, highlight: Pick<Highlight, 'rel' | 'id'>, bookId: string, change: HighlightChange): Promise<boolean> {
  const current = await readFile(root, highlight.rel);
  const next = applyHighlightChange(current, bookId, highlight.id, change);
  if (next === null) return false;
  if (next === current) return true;
  await writeFile(root, highlight.rel, next);
  await markUserEdit(root, highlight.rel, next).catch(() => { /* 归属记不上不影响改动 */ });
  return true;
}
