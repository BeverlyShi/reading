import type { JSONContent } from '@tiptap/react';

/** 原书链接使用稳定 ID；页面链接仍使用完整 wiki 路径。 */
export function bookIdFromTarget(target: string): string | null {
  return target.startsWith('book:') && target.length > 5 ? target.slice(5) : null;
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
