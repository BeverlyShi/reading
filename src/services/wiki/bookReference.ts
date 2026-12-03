import type { JSONContent } from '@tiptap/react';

/**
 * 原书链接使用稳定 ID；页面链接仍使用完整 wiki 路径。
 * 目标后面可以挂位置参数（`book:<id>?pos=<原文位置>`，摘录页的「原文位置」行就是这么写的），
 * 取 id 时一律先把 `?` 之后的部分摘掉——带参数的链接照样认得出是哪本书。
 */
export function bookIdFromTarget(target: string): string | null {
  if (!target.startsWith('book:')) return null;
  const id = target.slice(5).split('?')[0];
  return id ? id : null;
}

/** 原书链接上的位置参数（`?pos=…`，值是阅读器的 cfiRange 原样）；没有就是 null */
export function bookPositionFromTarget(target: string): string | null {
  if (!bookIdFromTarget(target)) return null;
  const query = target.slice(5).split('?')[1];
  if (!query) return null;
  const raw = new URLSearchParams(query).get('pos');
  return raw ? raw : null;
}

/**
 * 段尾那个回原文的书角标的磁盘写法：`[[book:<id>?pos=<位置>]]`（位置要编码，
 * cfiRange 里带 `:` 与 `/`）；没有位置就只写 `[[book:<id>]]`（转写稿）。
 * 摘录页（excerpts）与从阅读器复制过来的正文（refClipboard）用的是同一副写法。
 * 摘录页里的高亮还会带 `&color=<颜色>`（默认黄色不写）。
 */
export function bookCitationRaw(bookId: string, position?: string | null, opts?: { color?: string }): string {
  if (!position) return `[[book:${bookId}]]`;
  // 高亮颜色（见 services/wiki/highlights）跟在位置后面；默认色调用方不传
  const color = opts?.color ? `&color=${opts.color}` : '';
  return `[[book:${bookId}?pos=${encodeURIComponent(position)}${color}]]`;
}

/** 同一个角标的节点形状：与解析 `[[book:…]]` 得到的一致（见 markdownRoundtrip 的 WikiLink） */
export function bookCitationNode(bookId: string, position?: string | null): JSONContent {
  const raw = bookCitationRaw(bookId, position);
  return {
    type: 'wikiLink',
    attrs: { raw, target: raw.slice(2, -2), alias: null, blockId: null },
  };
}

export function referencedBookIds(linkNames: string[]): string[] {
  return [...new Set(linkNames.map(bookIdFromTarget).filter((id): id is string => id !== null))];
}

/** 选取共享知识时的书籍上下文随原生节点保存、撤销；同一目标取首次引用。 */
export function collectReferenceBooks(doc: JSONContent): Record<string, string> {
  const books: Record<string, string> = {};
  const visit = (node: JSONContent) => {
    const { target, bookId } = node.attrs ?? {};
    if (node.type === 'wikiLink' && typeof target === 'string' && typeof bookId === 'string' && bookId
      && !Object.prototype.hasOwnProperty.call(books, target)) {
      books[target] = bookId;
    }
    node.content?.forEach(visit);
  };
  visit(doc);
  return books;
}
