import type { Book } from '@/types/book';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

export type ReferenceTarget = { target: string; title: string; bookId?: string; type: WikiPage['type'] | 'book' };
export type ReferenceCandidate =
  | { kind: 'page'; page: WikiPage; reference: ReferenceTarget }
  | { kind: 'book'; book: Book; entries: Array<ReferenceTarget & { group: string }> };
export type ReferenceLibrary = { books: Book[]; index: WikiIndex };

/** 路径索引与标题索引可能指向同一对象；截取候选前先按页面身份去重。 */
export function matchPages(pages: WikiPage[], query: string): WikiPage[] {
  const q = query.trim().toLowerCase();
  return [...new Map(pages.map(page => [page.rel, page])).values()]
    .filter(page => page.title.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q))
      || (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
    .slice(0, 8);
}

export function referenceCandidates(pages: WikiPage[], query: string, library?: ReferenceLibrary, currentRel?: string): ReferenceCandidate[] {
  const available = pages.filter(page => page.rel !== currentRel);
  if (!library) return matchPages(available, query).map(page => ({ kind: 'page', page, reference: { target: page.rel, title: page.title, type: page.type } }));
  const topics: ReferenceCandidate[] = matchPages(available.filter(page => page.type === 'question'), query)
    .map(page => ({ kind: 'page', page, reference: { target: page.rel, title: page.title, type: page.type } }));
  const books: ReferenceCandidate[] = library.books
    .filter(book => book.title.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8)
    .map(book => ({
      kind: 'book', book,
      entries: [
        { target: `book:${book.id}`, title: book.title, type: 'book', bookId: book.id, group: '原书' },
        ...collectBookKnowledge(library.index, book.id).flatMap(group => group.pages.map(page => ({
          target: page.rel, title: page.title, type: page.type, bookId: book.id, group: group.label,
        }))),
      ],
    }));
  const knowledge: ReferenceCandidate[] = query.trim() ? matchPages(available.filter(page => page.type !== 'question'), query)
    .map(page => ({ kind: 'page', page, reference: {
      target: page.rel, title: page.title, type: page.type,
      // 搜索直达共享概念时没有用户选定的书籍上下文；左栏再按已有归组择优。
      ...(page.bookId ? { bookId: page.bookId } : {}),
    } })) : [];
  return [...topics, ...books, ...knowledge];
}

export function referenceAttrs(reference: ReferenceTarget) {
  return {
    raw: `[[${reference.target}|${reference.title}]]`, target: reference.target,
    alias: reference.title, bookId: reference.bookId ?? null, blockId: null,
  };
}
