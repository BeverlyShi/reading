/**
 * refClipboard — 带出处的复制/粘贴（段落引用）
 *
 * 在 wiki 页选中一段复制时，除了正常的 html/纯文本，剪贴板上还多一份私有数据：
 * 这几段各自出自哪一页的哪个块 id。跨页面粘贴时按复制的粒度落成两种形态：
 * ① 整段/多段复制 → 引用块 `:::excerpt{src=… block=…}`，出处走围栏属性，底部那行由 NodeView 画；
 * ② 段内一小句 → 普通正文 + 句尾出处角标 `[[页面#^块id]]`（磁盘上就是 Obsidian 的块引用写法）。
 * 两者指的是同一个东西（源页面 + 块 id），只是一个挂在块上、一个挂在行内。
 *
 * 私有数据只在应用内流通：外部程序拿不到它，粘出去的仍是普通文字。
 * 这里全是纯函数（编解码 + 形态判定 + 造节点），编辑器只负责把剪贴板事件接进来。
 */

import type { JSONContent } from '@tiptap/react';
import { isListBlock } from './blockIds';
import { formatBlockAttrs, parseBlockAttrs } from './remarkWikiBlocks';

/** 私有剪贴板格式：只有本应用认得，外部粘贴不受影响 */
export const REF_CLIPBOARD_MIME = 'application/x-reading-ref';

export interface RefBlock {
  blockId: string;
  /** 该块的纯文本，粘贴端不用回头读盘就能做的兜底预览 */
  text: string;
}

export interface RefPayload {
  v: 1;
  /** 来源页面的 rel */
  rel: string;
  /** 来源页面标题（= 文件名）：`[[标题#^块id]]` 里用的就是它 */
  title: string;
  /** 复制到的顶层块，按文档顺序；已经带着出处的内容复制时为空数组 */
  blocks: RefBlock[];
}

/** 页面标题 = 文件名去掉 .md（与 wikiIndex 的 titleOf 同口径） */
export function pageTitleFromRel(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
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

export function encodeRefPayload(payload: RefPayload): string {
  return JSON.stringify(payload);
}

/** 解码并校验；不是我们写的那份数据一律当没有（返回 null，粘贴走默认路径） */
export function decodeRefPayload(raw: string | null | undefined): RefPayload | null {
  if (!raw) return null;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  if (o.v !== 1 || typeof o.rel !== 'string' || typeof o.title !== 'string') return null;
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

/**
 * 给粘贴进来的段落补出处角标（包括列表内）：块数与来源块数一样就一一对应，
 * 对不上（选区跨了列表、表格这些）只给最后一个能挂的块补第一段的出处——
 * 宁可少标一处，也不把出处标到不是它的段落上。
 */
export function appendCitations(nodes: JSONContent[], payload: RefPayload): JSONContent[] {
  if (nodes.length === 0 || payload.blocks.length === 0) return nodes;
  const blocks = clipboardBlocks(nodes);
  let last = -1;
  blocks.forEach((node, i) => { if (canCite(node)) last = i; });
  let index = 0;
  const append = (node: JSONContent): JSONContent => {
    if (isListBlock(node.type ?? '')) return { ...node, content: node.content?.map(append) };
    const i = index++;
    const block = blocks.length === payload.blocks.length ? payload.blocks[i] : i === last ? payload.blocks[0] : null;
    return block ? withCitation(node, payload.title, block.blockId) : node;
  };
  return nodes.map(append);
}

// ── 形态一：引用块 ────────────────────────────────────────────────────────

/** 引用块围栏上的两个属性名：源页面 rel 与源块 id */
const EXCERPT_SRC = 'src';
const EXCERPT_BLOCK = 'block';

/** 节点的纯文本（含嵌套）：与源块的 textContent 同口径，判定形态时两边比的就是它 */
function nodeText(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map(nodeText).join('');
}

/**
 * 粘进来的是不是「整段/多段」：块数与来源块数一一对应，且每块的文字与源块一字不差。
 *
 * 判据不能用 slice 的 openStart/openEnd——整段全选与句内选一小句拿到的都是 1/1
 * （两种选区的两端都落在段落内部），分不开。按文字比才分得开，代价是源页面在复制与粘贴
 * 之间被改过会退回形态二，那是「宁可少标」的一侧，可以接受。
 */
export function isWholeBlockCopy(nodes: JSONContent[], payload: RefPayload): boolean {
  const blocks = clipboardBlocks(nodes);
  if (blocks.length === 0 || blocks.length !== payload.blocks.length) return false;
  // HTML 剪贴板会折叠软换行，按非空白文字判断，避免整段续行被误当成短句。
  return blocks.every((node, i) => nodeText(node).replace(/\s+/g, '') === payload.blocks[i].text.replace(/\s+/g, ''));
}

/** 引用块的围栏属性：`{src=概念/提取练习.md block=k3f9a2}` */
export function excerptAttrsRaw(rel: string, blockId: string): string {
  return formatBlockAttrs({ [EXCERPT_SRC]: rel, [EXCERPT_BLOCK]: blockId });
}

/** 反向：从围栏属性里读出处。两项缺一就不是引用块（普通 `:::excerpt` 照旧） */
export function parseExcerptSource(attrsRaw: string | null | undefined): { rel: string; blockId: string } | null {
  const attrs = parseBlockAttrs(attrsRaw);
  const rel = attrs[EXCERPT_SRC];
  const blockId = attrs[EXCERPT_BLOCK];
  return rel && blockId ? { rel, blockId } : null;
}

/**
 * 把整段摘录裹成引用块：出处只作为围栏属性存在，不落成正文文字——
 * 用户改摘录内容改不坏出处，序列化也不会把那行小字写进 markdown。
 * 多段一起复制时出处记第一段（一个引用块只指一处），其余段落照样在块里。
 */
export function excerptBlock(nodes: JSONContent[], payload: RefPayload): JSONContent {
  return {
    type: 'wikiContainer',
    attrs: {
      name: 'excerpt',
      attrsRaw: excerptAttrsRaw(payload.rel, payload.blocks[0].blockId),
      fence: ':::',
      // 没有原文可保真，序列化按规范形状拼（见 markdownRoundtrip 的 WikiContainer）
      raw: null,
    },
    content: nodes,
  };
}
