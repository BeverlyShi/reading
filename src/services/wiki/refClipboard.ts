/**
 * refClipboard — 带出处的复制/粘贴（段落引用）
 *
 * 在 wiki 页选中一段复制时，除了正常的 html/纯文本，剪贴板上还多一份私有数据：
 * 这几段各自出自哪一页的哪个块 id。跨页面粘贴一律落成普通正文 + 句尾出处角标
 * `[[页面#^块id]]`（磁盘上就是 Obsidian 的块引用写法）——复制的粒度不该改变粘出来的形状，
 * 用户要的是「把这段话搬过来，顺带记得它出自哪」。
 * 引用块 `:::excerpt{src=… block=…}`（引原文是 `{src=book:<id> pos=…}`）只留给「引用」动作主动插入
 * （斜杠「引用」的选取态、选区工具栏的「引用」）：那是明确要一个摘录框。与角标指的是同一个东西，
 * 只是一个挂在块上、一个挂在行内。
 *
 * 剪贴板上还有另一种来源：阅读器里选中原文复制（见 lib/readerCopy），出处是原书的某个
 * 位置，粘出来的段尾挂的是书角标 `[[book:<id>?pos=…]]`。两种共用同一个私有格式，按 `kind` 分。
 *
 * 出处同时附在 HTML 的 data 属性中，避免剪贴板只保留标准格式时丢失；外部编辑器可忽略它。
 * 这里全是纯函数（编解码 + 形态判定 + 造节点），编辑器只负责把剪贴板事件接进来。
 */

import type { JSONContent } from '@tiptap/react';
import { isListBlock } from './blockIds';
import { bookCitationNode, bookIdFromTarget } from './bookReference';
import { formatBlockAttrs, parseBlockAttrs } from './remarkWikiBlocks';
import { pageTitleOfRel } from './wikiLayout';

/** 私有剪贴板格式：只有本应用认得，外部粘贴不受影响 */
export const REF_CLIPBOARD_MIME = 'application/x-reading-ref';
export const REF_CLIPBOARD_ATTR = 'data-reading-ref';

export interface RefBlock {
  blockId: string;
  /** 该块的纯文本，粘贴端不用回头读盘就能做的兜底预览 */
  text: string;
}

export interface RefPayload {
  v: 1;
  /** 老数据没有这一项（那时只有页→页一种），缺省就是页 */
  kind?: 'page';
  /** 来源页面的 rel */
  rel: string;
  /** 来源页面标题（= 文件名）：`[[标题#^块id]]` 里用的就是它 */
  title: string;
  /** 复制到的顶层块，按文档顺序；已经带着出处的内容复制时为空数组 */
  blocks: RefBlock[];
}

/** 从阅读器原文里复制来的那一份：出处是原书的某个位置，不是某一页的某个块 */
export interface BookRefPayload {
  v: 1;
  kind: 'book';
  bookId: string;
  /**
   * 复制到的段落，按顺序；每段一个位置。文章精确到段（`para:N`），PDF 到页（`page:N`），
   * EPUB 整个选区只有一个 cfiRange（跨段时每段都记它）。没有位置就是 null。
   */
  blocks: { position: string | null; text: string }[];
}

/** 页面标题 = 文件名去掉 .md；新布局的主题页是文件夹名（与 wikiIndex 同口径，见 wikiLayout.pageTitleOfRel） */
export function pageTitleFromRel(rel: string): string {
  return pageTitleOfRel(rel);
}

/** 出处角标的磁盘写法 */
export function citationRaw(title: string, blockId: string): string {
  return `[[${title}#^${blockId}]]`;
}

/** 出处角标节点：与解析 `[[页面#^块id]]` 得到的形状一致（见 markdownRoundtrip 的 WikiLink） */
export function citationNode(title: string, blockId: string): JSONContent {
  return {
    type: 'wikiLink',
    attrs: { raw: citationRaw(title, blockId), target: title, alias: null, blockId },
  };
}

export function encodeRefPayload(payload: RefPayload | BookRefPayload): string {
  return JSON.stringify(payload);
}

/** 两种来源分得开：书角标那一份没有 rel，粘贴端也不必拿它跟当前页比 */
export function isBookRefPayload(payload: RefPayload | BookRefPayload): payload is BookRefPayload {
  return payload.kind === 'book';
}

function decodePagePayload(o: Record<string, unknown>): RefPayload | null {
  if (typeof o.rel !== 'string' || typeof o.title !== 'string') return null;
  if (!Array.isArray(o.blocks)) return null;
  const blocks: RefBlock[] = [];
  for (const item of o.blocks) {
    if (!item || typeof item !== 'object') return null;
    const b = item as Record<string, unknown>;
    if (typeof b.blockId !== 'string' || typeof b.text !== 'string') return null;
    blocks.push({ blockId: b.blockId, text: b.text });
  }
  return { v: 1, rel: o.rel, title: o.title, blocks };
}

function decodeBookPayload(o: Record<string, unknown>): BookRefPayload | null {
  if (typeof o.bookId !== 'string' || !o.bookId) return null;
  if (!Array.isArray(o.blocks)) return null;
  const blocks: BookRefPayload['blocks'] = [];
  for (const item of o.blocks) {
    if (!item || typeof item !== 'object') return null;
    const b = item as Record<string, unknown>;
    if (typeof b.text !== 'string') return null;
    if (b.position !== null && typeof b.position !== 'string') return null;
    blocks.push({ position: b.position, text: b.text });
  }
  return { v: 1, kind: 'book', bookId: o.bookId, blocks };
}

/**
 * 解码并校验；不是我们写的那份数据一律当没有（返回 null，粘贴走默认路径）。
 * 按 `kind` 分派：缺 kind 的是页→页那份老数据（那时还只有一种）。
 */
export function decodeRefPayload(raw: string | null | undefined): RefPayload | BookRefPayload | null {
  if (!raw) return null;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  if (o.v !== 1) return null;
  if (o.kind === 'book') return decodeBookPayload(o);
  if (o.kind !== undefined && o.kind !== 'page') return null;
  return decodePagePayload(o);
}

/** 优先私有格式；标准 HTML 仍可携带同一份出处，不靠全局缓存猜测来源。 */
export function readRefClipboard(data: Pick<DataTransfer, 'getData'> | null | undefined): RefPayload | BookRefPayload | null {
  if (!data) return null;
  const payload = decodeRefPayload(data.getData(REF_CLIPBOARD_MIME));
  if (payload) return payload;
  const html = data.getData('text/html');
  if (!html.includes(REF_CLIPBOARD_ATTR)) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return decodeRefPayload(doc.querySelector(`[${REF_CLIPBOARD_ATTR}]`)?.getAttribute(REF_CLIPBOARD_ATTR));
}

/** 能挂角标的块：只有段落与标题（表格、代码块里挂不进行内节点） */
function canCite(node: JSONContent): boolean {
  return node.type === 'paragraph' || node.type === 'heading';
}

/** 列表只是外壳：出处逐一对应其中的段落，其他块保持原来的边界。 */
function clipboardBlocks(nodes: JSONContent[]): JSONContent[] {
  return nodes.flatMap(node => isListBlock(node.type ?? '') ? clipboardBlocks(node.content ?? []) : [node]);
}

function withCitation(node: JSONContent, title: string, blockId: string): JSONContent {
  if (!blockId || !canCite(node)) return node;
  return { ...node, content: [...(node.content ?? []), citationNode(title, blockId)] };
}

/** 摘录条目段尾那个回原文的书角标：不带别名、不带块 id 的书链接 */
function isBookCitation(node: JSONContent): boolean {
  return node.type === 'wikiLink' && node.attrs?.alias == null && !node.attrs?.blockId
    && bookIdFromTarget(String(node.attrs?.target ?? '')) !== null;
}

/**
 * 从摘录页复制一段到别的页时，把段尾的书角标剥掉：那说的是「这条摘自原书哪里」，
 * 粘出去的段落该带的是摘录页自己的出处角标，两个叠在一起只会互相打架。
 */
function stripBookCitations(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const content = node.content.filter(child => !isBookCitation(child)).map(stripBookCitations);
  // 没剥掉什么就原样返回：这里的节点身份一路传到 replaceSelection，不必凭空换一份
  const same = content.length === node.content.length && content.every((child, i) => child === node.content![i]);
  return same ? node : { ...node, content };
}

/**
 * 给粘贴进来的段落补出处角标（包括列表内）：块数与来源块数一样就一一对应，
 * 对不上（选区跨了列表、表格这些）只给最后一个能挂的块补第一段的出处——
 * 宁可少标一处，也不把出处标到不是它的段落上。
 */
export function appendCitations(nodes: JSONContent[], payload: RefPayload): JSONContent[] {
  const clean = nodes.map(stripBookCitations);
  if (clean.length === 0 || payload.blocks.length === 0) return clean;
  const blocks = clipboardBlocks(clean);
  let last = -1;
  blocks.forEach((node, i) => { if (canCite(node)) last = i; });
  let index = 0;
  const append = (node: JSONContent): JSONContent => {
    if (isListBlock(node.type ?? '')) return { ...node, content: node.content?.map(append) };
    const i = index++;
    const block = blocks.length === payload.blocks.length ? payload.blocks[i] : i === last ? payload.blocks[0] : null;
    return block ? withCitation(node, payload.title, block.blockId) : node;
  };
  return clean.map(append);
}

/**
 * 给从阅读器原文粘进来的段落补书角标：块的对应规则与 appendCitations 同一套
 * （块数对得上一一对应，对不上只给最后一个能挂的块补第一段的位置），只是挂的角标
 * 指的是原书里的位置而不是某一页的某个块。
 */
export function appendBookCitations(nodes: JSONContent[], payload: BookRefPayload): JSONContent[] {
  const clean = nodes.map(stripBookCitations);
  if (clean.length === 0 || payload.blocks.length === 0) return clean;
  const blocks = clipboardBlocks(clean);
  let last = -1;
  blocks.forEach((node, i) => { if (canCite(node)) last = i; });
  let index = 0;
  const append = (node: JSONContent): JSONContent => {
    if (isListBlock(node.type ?? '')) return { ...node, content: node.content?.map(append) };
    const i = index++;
    const block = blocks.length === payload.blocks.length ? payload.blocks[i] : i === last ? payload.blocks[0] : null;
    if (!block || !canCite(node)) return node;
    return { ...node, content: [...(node.content ?? []), bookCitationNode(payload.bookId, block.position)] };
  };
  return clean.map(append);
}

// ── 形态一：引用块 ────────────────────────────────────────────────────────

/** 引用块围栏上的属性名：出处（页面 rel 或 `book:<id>`）、源块 id（页面）、原文位置（书） */
const EXCERPT_SRC = 'src';
const EXCERPT_BLOCK = 'block';
const EXCERPT_POS = 'pos';

/** 引用块指向哪里：某一页的某个块，或某本书的某个位置（位置可能没有） */
export type ExcerptSource =
  | { kind: 'page'; rel: string; blockId: string }
  | { kind: 'book'; bookId: string; position: string | null };

/** 引用块的围栏属性：`{src=概念/提取练习.md block=k3f9a2}` */
export function excerptAttrsRaw(rel: string, blockId: string): string {
  return formatBlockAttrs({ [EXCERPT_SRC]: rel, [EXCERPT_BLOCK]: blockId });
}

/** 引用原文的围栏属性：`{src=book:<id> pos=<编码后的位置>}`；位置里带 `:` `/` `,`，一律编码 */
export function bookExcerptAttrsRaw(bookId: string, position?: string | null): string {
  return formatBlockAttrs({
    [EXCERPT_SRC]: `book:${bookId}`,
    ...(position ? { [EXCERPT_POS]: encodeURIComponent(position) } : {}),
  });
}

/** 反向：从围栏属性里读出处。页面要 src + block 两项都在，书只要 src；都不成就不是引用块（普通 `:::excerpt` 照旧） */
export function parseExcerptSource(attrsRaw: string | null | undefined): ExcerptSource | null {
  const attrs = parseBlockAttrs(attrsRaw);
  const src = attrs[EXCERPT_SRC];
  if (!src) return null;
  const bookId = bookIdFromTarget(src);
  if (bookId) {
    const raw = attrs[EXCERPT_POS];
    let position: string | null = null;
    if (raw) { try { position = decodeURIComponent(raw); } catch { position = raw; } }
    return { kind: 'book', bookId, position };
  }
  const blockId = attrs[EXCERPT_BLOCK];
  return blockId ? { kind: 'page', rel: src, blockId } : null;
}

/** 引用块节点：正文是 nodes，出处只作为围栏属性存在 */
function excerptContainer(attrsRaw: string, nodes: JSONContent[]): JSONContent {
  return {
    type: 'wikiContainer',
    // 没有原文可保真，序列化按规范形状拼（见 markdownRoundtrip 的 WikiContainer）
    attrs: { name: 'excerpt', attrsRaw, fence: ':::', raw: null },
    content: nodes,
  };
}

/**
 * 把整段摘录裹成引用块：出处只作为围栏属性存在，不落成正文文字——
 * 用户改摘录内容改不坏出处，序列化也不会把那行小字写进 markdown。
 * 多段一起复制时出处记第一段（一个引用块只指一处），其余段落照样在块里。
 */
export function excerptBlock(nodes: JSONContent[], payload: RefPayload): JSONContent {
  return excerptContainer(excerptAttrsRaw(payload.rel, payload.blocks[0].blockId), nodes);
}

/**
 * 从原文里划选的一段裹成引用块：按换行拆段（空行跳过），整块指向选区的那个位置
 * （文章是选区起点所在段 `para:N`、PDF 是页 `page:N`、EPUB 是选区的 cfiRange）。
 */
export function bookExcerptBlock(bookId: string, position: string | null | undefined, text: string): JSONContent {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const paragraphs = (lines.length > 0 ? lines : [text.trim()]).map(line => ({
    type: 'paragraph',
    content: line ? [{ type: 'text', text: line }] : [],
  }));
  return excerptContainer(bookExcerptAttrsRaw(bookId, position), paragraphs);
}
