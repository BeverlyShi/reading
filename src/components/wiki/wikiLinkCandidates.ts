import type { Book } from '@/types/book';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

export type ReferenceTarget = { target: string; title: string; bookId?: string; type: WikiPage['type'] | 'book' };
export type ReferenceCandidate =
  | { kind: 'page'; page: WikiPage; reference: ReferenceTarget; books?: Book[] }
  | { kind: 'book'; book: Book; entries: Array<ReferenceTarget & { group: string }> }
  | { kind: 'book-page'; book: Book; reference: ReferenceTarget };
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

function pageBooks(library: ReferenceLibrary): Map<string, Book[]> {
  const books = new Map<string, Book[]>();
  for (const book of library.books) {
    for (const group of collectBookKnowledge(library.index, book.id)) {
      for (const page of group.pages) {
        const owners = books.get(page.rel);
        if (owners) owners.push(book);
        else books.set(page.rel, [book]);
      }
    }
  }
  return books;
}

function pageCandidate(page: WikiPage, books: Map<string, Book[]>): ReferenceCandidate {
  const owners = books.get(page.rel) ?? [];
  // A source page has an explicit owner. For shared knowledge, preserve a
  // book context only when the association is unambiguous.
  const bookId = page.bookId ?? (owners.length === 1 ? owners[0].id : undefined);
  return {
    kind: 'page',
    page,
    reference: {
      target: page.rel,
      title: page.title,
      type: page.type,
      ...(bookId ? { bookId } : {}),
    },
    ...(owners.length ? { books: owners } : {}),
  };
}

export function referenceCandidates(pages: WikiPage[], query: string, library?: ReferenceLibrary, currentRel?: string): ReferenceCandidate[] {
  const available = pages.filter(page => page.rel !== currentRel);
  if (!library) return matchPages(available, query).map(page => ({ kind: 'page', page, reference: { target: page.rel, title: page.title, type: page.type } }));
  const topics: ReferenceCandidate[] = matchPages(available.filter(page => page.type === 'question'), query)
    .map(page => ({ kind: 'page', page, reference: { target: page.rel, title: page.title, type: page.type } }));
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery) {
    // Search selects a concrete page or original book directly. Book folders
    // are useful for browsing only, so a matching book gets a leaf candidate.
    const owners = pageBooks(library);
    const books: ReferenceCandidate[] = library.books
      .filter(book => book.title.toLowerCase().includes(normalizedQuery))
      .sort((a, b) => Number(!a.title.toLowerCase().startsWith(normalizedQuery)) - Number(!b.title.toLowerCase().startsWith(normalizedQuery))
        || (b.createdAt ?? 0) - (a.createdAt ?? 0))
      .slice(0, 8)
      .map(book => ({ kind: 'book-page', book, reference: { target: `book:${book.id}`, title: book.title, type: 'book', bookId: book.id } }));
    const files = matchPages(available.filter(page => page.type !== 'question'), query)
      .map(page => pageCandidate(page, owners));
    return [...topics, ...books, ...files];
  }
  const books: ReferenceCandidate[] = library.books.map(book => ({
    kind: 'book', book,
    entries: [
      { target: `book:${book.id}`, title: book.title, type: 'book', bookId: book.id, group: '原书' },
      ...collectBookKnowledge(library.index, book.id).flatMap(group => group.pages.filter(page => page.rel !== currentRel).map(page => ({
        target: page.rel, title: page.title, type: page.type, bookId: book.id, group: group.label,
      }))),
    ],
  }));
  return [...topics, ...books];
}

export function referenceAttrs(reference: ReferenceTarget) {
  return {
    raw: `[[${reference.target}|${reference.title}]]`, target: reference.target,
    alias: reference.title, bookId: reference.bookId ?? null, blockId: null,
  };
}
