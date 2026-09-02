/**
 * refClipboard — 带出处的复制/粘贴（段落引用 · 形态二）
 *
 * 在 wiki 页选中一段复制时，除了正常的 html/纯文本，剪贴板上还多一份私有数据：
 * 这几段各自出自哪一页的哪个块 id。粘贴到输出页时按它给每段句尾补一个出处角标
 * （`[[页面#^块id]]`，磁盘上就是 Obsidian 的块引用写法）。
 *
 * 私有数据只在应用内流通：外部程序拿不到它，粘出去的仍是普通文字。
 * 这里全是纯函数（编解码 + 给块追加角标），编辑器只负责把剪贴板事件接进来。
 */

import type { JSONContent } from '@tiptap/react';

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

function withCitation(node: JSONContent, title: string, blockId: string): JSONContent {
  if (!blockId || !canCite(node)) return node;
  return { ...node, content: [...(node.content ?? []), citationNode(title, blockId)] };
}

/**
 * 给粘贴进来的顶层块补出处角标：块数与来源块数一样就一一对应，
 * 对不上（选区跨了列表、表格这些）只给最后一个能挂的块补第一段的出处——
 * 宁可少标一处，也不把出处标到不是它的段落上。
 */
export function appendCitations(nodes: JSONContent[], payload: RefPayload): JSONContent[] {
  if (nodes.length === 0 || payload.blocks.length === 0) return nodes;
  if (nodes.length === payload.blocks.length) {
    return nodes.map((node, i) => withCitation(node, payload.title, payload.blocks[i].blockId));
  }
  let last = -1;
  nodes.forEach((node, i) => { if (canCite(node)) last = i; });
  if (last === -1) return nodes;
  return nodes.map((node, i) => (i === last ? withCitation(node, payload.title, payload.blocks[0].blockId) : node));
}
