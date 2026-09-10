/**
 * blockIds — 段落级的块 id（段落引用 · 形态二）
 *
 * 出处角标要指到源页面的某一段，靠的是写在磁盘上的块 id：段落或标题末尾一个 ` ^k3f9a2`
 * （Obsidian 的块引用语法，`[[页面#^k3f9a2]]` 在 Obsidian 里也认）。支持顶层段落、标题和列表中的段落；
 * 引用块、容器、表格中的文本不自动打 id。
 *
 * 这里全是纯函数：磁盘 markdown 上的读写口径，编辑器（markdownRoundtrip）、只读渲染
 * （pageView）与角标浮层的段落预览共用同一份，别各写各的。
 */

import { splitFrontmatter } from './frontmatter';
import { parseNativeTopic, serializeNativeTopic } from './nativeTopic';
import type { JSONContent } from '@tiptap/react';
import { MarkdownManager } from '@tiptap/markdown';

/** 复制与定位只沿列表结构深入，避免给引用块、表格内的段落叠加出处。 */
export function isListBlock(name: string): boolean {
  return ['bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem'].includes(name);
}

function findNativeBlock(node: JSONContent, blockId: string): JSONContent | undefined {
  if (isNativeCitable(node) && node.attrs?.blockId === blockId) return node;
  if (!isListBlock(node.type ?? '')) return undefined;
  for (const child of node.content ?? []) {
    const found = findNativeBlock(child, blockId);
    if (found) return found;
  }
}

/** 用 Markdown 自己的列表边界找段落，支持嵌套、续行与任务项，排除代码/引用块。 */
export function listBlockTexts(markdown: string): Map<string, string> {
  const blocks = new Map<string, string>();
  if (!/\^[a-z0-9]{4,12}/.test(markdown)) return blocks;
  const lexer = new MarkdownManager().instance;
  type Token = { type: string; raw?: string; text?: string; tokens?: Token[]; items?: Token[]; nestedTokens?: Token[] };
  const visit = (tokens: Token[], inList: boolean) => {
    for (const token of tokens) {
      if (token.type === 'list' || token.type === 'taskList') {
        for (const item of token.items ?? []) {
          visit(item.type === 'taskItem' ? [item] : item.tokens ?? [], true);
        }
      } else if (inList && ['text', 'paragraph', 'heading', 'taskItem'].includes(token.type)) {
        const text = token.text ?? token.raw ?? '';
        const match = BLOCK_ID_TAIL.exec(text);
        if (match) blocks.set(match[1], stripBlockId(text).trim());
        if (token.nestedTokens) visit(token.nestedTokens, true);
      }
    }
  };
  visit(lexer.lexer(splitFrontmatter(markdown).body), false);
  return blocks;
}

export function nativeBlockText(node: JSONContent): string {
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'wikiLink') return String(node.attrs?.raw || `[[${node.attrs?.target ?? ''}]]`);
  if (node.type === 'mathInline' || node.type === 'wikiRawInline') return String(node.attrs?.raw ?? '');
  if (node.type === 'image') return `![${node.attrs?.alt ?? ''}](${node.attrs?.src ?? ''})`;
  return node.text ?? (node.content ?? []).map(nativeBlockText).join('');
}

function isNativeCitable(node: JSONContent): boolean {
  return node.type === 'paragraph' || node.type === 'heading';
}

/** 合法的块 id：6 位小写字母数字（认的时候放宽到 4-12 位，手写的短 id 也认） */
export const BLOCK_ID_RE = /^[a-z0-9]{4,12}$/;

/** 行尾的块 id：空格 + `^` + id，后面只许有空白 */
export const BLOCK_ID_TAIL = /[ \t]\^([a-z0-9]{4,12})[ \t]*$/;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 新块 id。同一页里撞车的概率可以忽略（36^6），撞了也只是两段指向同一处 */
export function newBlockId(): string {
  let out = '';
  for (let i = 0; i < 6; i += 1) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return out;
}

/** 剥掉行尾的 ` ^id`；没有就原样返回 */
export function stripBlockId(text: string): string {
  const m = BLOCK_ID_TAIL.exec(text);
  return m ? text.slice(0, m.index) : text;
}

/** 这一行是不是能打块 id 的顶层块：列表项、引用块、缩进代码都不是 */
export function isBlockIdLine(line: string): boolean {
  if (/^ {4,}|^\t/.test(line)) return false;
  return !/^[ \t]*(?:[-*+]|\d+[.)])[ \t]|^[ \t]*>/.test(line);
}

/** 只读渲染用：列表段落由整篇解析确认，避免把缩进代码中的字面量也剥掉。 */
export function stripBlockIdLine(line: string, lists?: ReadonlyMap<string, string>): string {
  const id = BLOCK_ID_TAIL.exec(line)?.[1];
  return isBlockIdLine(line) || (id && lists?.has(id)) ? stripBlockId(line) : line;
}

/**
 * 从一页 markdown 里找带这个 id 的段落/标题，返回它的文字（去掉 ` ^id`，标题去掉 `#`）。
 * 段落是软换行的多行时，往上连着的非空行一并带上——预览要看得出上下文。
 * 找不到（段落被删了）返回 null，调用方据此把角标画成灰的。
 */
/**
 * 带这个 id 的块是正文里的第几块（从 1 数起，页头不算）——引用块底部那行「第 N 段」用的就是它。
 * 「一块」= 被空行隔开的一段连续的行，所以标题、列表、表格各自也算一块（用户数段落时同样是这么数的）。
 * 现算而不是写进磁盘：源页面增删段落后，序号得跟着变，存下来的那份只会越来越假。
 */
export function findBlockIndex(markdown: string, blockId: string): number | null {
  if (!BLOCK_ID_RE.test(blockId)) return null;
  const native = parseNativeTopic(markdown);
  if (native) {
    const at = native.doc.content!.findIndex(node => findNativeBlock(node, blockId));
    return at < 0 ? null : at + 1;
  }
  const lines = splitFrontmatter(markdown).body.split(/\r?\n/);
  const lists = listBlockTexts(markdown);
  let index = 0;
  let inBlock = false;
  for (const line of lines) {
    if (line.trim() === '') { inBlock = false; continue; }
    if (!inBlock) { index += 1; inBlock = true; }
    const m = BLOCK_ID_TAIL.exec(line);
    if (m && m[1] === blockId && (isBlockIdLine(line) || lists.has(blockId))) return index;
  }
  return null;
}

export function findBlockText(markdown: string, blockId: string): string | null {
  if (!BLOCK_ID_RE.test(blockId)) return null;
  const native = parseNativeTopic(markdown);
  if (native) {
    const node = native.doc.content!.map(item => findNativeBlock(item, blockId)).find(Boolean);
    return node ? nativeBlockText(node).trim() : null;
  }
  const listText = listBlockTexts(markdown).get(blockId);
  if (listText !== undefined) return listText;
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = BLOCK_ID_TAIL.exec(lines[i]);
    if (!m || m[1] !== blockId || !isBlockIdLine(lines[i])) continue;
    const last = stripBlockId(lines[i]);
    // 标题自成一块，段落往上收到空行为止
    if (/^[ \t]*#{1,6}[ \t]/.test(last)) return last.replace(/^[ \t]*#{1,6}[ \t]+/, '').trim();
    const out = [last];
    for (let j = i - 1; j >= 0; j -= 1) {
      const line = lines[j];
      if (line.trim() === '' || !isBlockIdLine(line) || /^[ \t]*#{1,6}[ \t]/.test(line)) break;
      out.unshift(line);
    }
    return out.join('\n').trim();
  }
  return null;
}

// ── 能被引用的块（段落搜索器 · 场景 2e）────────────────────────────────────

/** 表格、代码围栏、容器块、分割线、块级 HTML：它们不是段落/标题，挂不了块 id */
const NOT_CITABLE = /^[ \t]*(?:\||```|~~~|:::|<|(?:-{3,}|\*{3,}|_{3,})[ \t]*$)/;

/** 页面里能被引用的一块 */
export interface CitableBlock {
  /** 正文里的第几块（从 1 数起，与 findBlockIndex 同口径：列表、表格不列出来但照样占号） */
  index: number;
  /** 块的文字：软换行的多行一并带上，已剥掉 ` ^id` 与标题的 `#` */
  text: string;
  /** 已经打过的块 id；没打过就是 null */
  blockId: string | null;
}

interface Block {
  index: number;
  /** 首行、末行在 lines 里的下标 */
  from: number;
  to: number;
}

/** 正文按空行断块：这是 findBlockIndex 数「第 N 段」的口径，列表、表格照样占号 */
function scanBlocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let index = 0;
  let cur: Block | null = null;
  lines.forEach((line, i) => {
    if (line.trim() === '') { cur = null; return; }
    if (cur) { cur.to = i; return; }
    index += 1;
    cur = { index, from: i, to: i };
    out.push(cur);
  });
  return out;
}

/** 这一块是不是顶层的段落/标题（与编辑器只给 paragraph/heading 打 id 同口径） */
function isCitable(first: string): boolean {
  return isBlockIdLine(first) && !NOT_CITABLE.test(first);
}

function blockText(lines: string[], block: Block): string {
  const picked = lines.slice(block.from, block.to + 1);
  picked[picked.length - 1] = stripBlockId(picked[picked.length - 1]);
  return picked.join('\n').trim().replace(/^[ \t]*#{1,6}[ \t]+/, '');
}

/** 正文的行（页头不算），分析用：行尾的 `\r` 先摘掉，免得正则都对不上 */
function bodyLines(markdown: string): string[] {
  return splitFrontmatter(markdown).body.split('\n').map(line => line.replace(/\r$/, ''));
}

/**
 * 一页里能被引用的块，按文档顺序。列表项、引用块、表格、代码块都不列——
 * 搜索器沿用顶层整数 index 定位；列表段落的引用由编辑器复制时直接打 id。
 */
export function listCitableBlocks(markdown: string): CitableBlock[] {
  const native = parseNativeTopic(markdown);
  if (native) return native.doc.content!.flatMap((node, i) => {
    const text = nativeBlockText(node).trim();
    if (!isNativeCitable(node) || !text) return [];
    return [{ index: i + 1, text, blockId: typeof node.attrs?.blockId === 'string' ? node.attrs.blockId : null }];
  });
  const lines = bodyLines(markdown);
  const out: CitableBlock[] = [];
  for (const block of scanBlocks(lines)) {
    if (!isCitable(lines[block.from])) continue;
    const text = blockText(lines, block);
    if (!text) continue;
    const m = BLOCK_ID_TAIL.exec(lines[block.to]);
    out.push({ index: block.index, text, blockId: m ? m[1] : null });
  }
  return out;
}

/**
 * 给正文第 index 块的末行补上 ` ^id`，返回新全文。块不在了、或已经有 id 就原样返回——
 * 调用方据此判断「这次没写成」。页头与换行风格（CRLF）逐字节留着，不许顺手规整。
 */
export function withBlockIdAt(markdown: string, index: number, blockId: string): string {
  const native = parseNativeTopic(markdown);
  if (native) {
    const node = native.doc.content![index - 1];
    if (!node || !isNativeCitable(node) || node.attrs?.blockId) return markdown;
    return serializeNativeTopic({ ...native, doc: { ...native.doc, content: native.doc.content!.map((item, i) =>
      i === index - 1 ? { ...item, attrs: { ...item.attrs, blockId } } : item) } });
  }
  const clean = markdown.replace(/^\uFEFF/, '');
  const { body } = splitFrontmatter(clean);
  const head = clean.slice(0, clean.length - body.length);
  const raw = body.split('\n');
  const lines = raw.map(line => line.replace(/\r$/, ''));
  const block = scanBlocks(lines).find(b => b.index === index);
  if (!block || !isCitable(lines[block.from])) return markdown;
  if (BLOCK_ID_TAIL.test(lines[block.to])) return markdown;
  const cr = raw[block.to].endsWith('\r') ? '\r' : '';
  raw[block.to] = `${lines[block.to].replace(/[ \t]+$/, '')} ^${blockId}${cr}`;
  return head + raw.join('\n');
}
