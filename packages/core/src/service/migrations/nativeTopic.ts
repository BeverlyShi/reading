/**
 * 原生主题文件（磁盘上的 `主题.tiptap.json`，逻辑 rel 仍是 `<主题>/主题.md`）的 envelope 读写。
 * 同 src/services/wiki/nativeTopic.ts 的口径；正文 doc 原样透传，迁移只改 head 或在 doc 末尾追加段落。
 */

/** 编辑器文档节点（TipTap JSON），只当数据透传 */
export interface DocNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: unknown[];
  [key: string]: unknown;
}

export interface NativeTopicDocument {
  format: 'reading-topic';
  version: 1;
  /** 完整旧页头（含围栏），保留未知字段、注释与换行 */
  head: string;
  doc: DocNode;
  [key: string]: unknown;
}

/** 不是原生主题文件返回 null；是但形状不认识抛错（不降级写回） */
export function parseNativeTopic(text: string): NativeTopicDocument | null {
  if (!text.trimStart().startsWith('{')) return null;
  let value: NativeTopicDocument;
  try {
    value = JSON.parse(text) as NativeTopicDocument;
  } catch {
    return null;
  }
  if (value?.format !== 'reading-topic') return null;
  if (value.version !== 1 || typeof value.head !== 'string' || value.doc?.type !== 'doc' || !Array.isArray(value.doc.content)) {
    throw new Error('Unsupported topic document format');
  }
  return value;
}

export function serializeNativeTopic(document: NativeTopicDocument): string {
  return JSON.stringify(document, null, 2) + '\n';
}

const BLOCK_ID_RE = /^[a-z0-9]{4,12}$/;

/** `[[页面#^块id|别名]]` 的节点形状：与编辑器解析 Markdown 得到的一致（见 src 的 markdownRoundtrip.parseWikiLinkParts） */
export function wikiLinkNode(raw: string): DocNode {
  const inner = raw.slice(2, -2);
  const bar = inner.indexOf('|');
  const head = bar === -1 ? inner : inner.slice(0, bar);
  const alias = bar === -1 ? null : inner.slice(bar + 1).trim();
  const hash = head.indexOf('#^');
  const id = hash === -1 ? '' : head.slice(hash + 2).trim();
  return {
    type: 'wikiLink',
    attrs: {
      raw,
      target: (hash === -1 ? head : head.slice(0, hash)).trim(),
      alias,
      blockId: BLOCK_ID_RE.test(id) ? id : null,
    },
  };
}

/** 一段「前缀 + 链接 + 分隔 + 链接…」的段落节点（相关行在原生主题里的样子） */
export function linkLineParagraph(prefix: string, links: string[], separator: string): DocNode {
  const content: DocNode[] = [];
  if (prefix) content.push({ type: 'text', text: prefix });
  links.forEach((raw, i) => {
    if (i > 0) content.push({ type: 'text', text: separator });
    content.push(wikiLinkNode(raw));
  });
  return { type: 'paragraph', content };
}
