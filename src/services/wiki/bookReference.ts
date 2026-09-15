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
