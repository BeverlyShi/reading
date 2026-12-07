/**
 * 仅测试用：src/hooks/data 的静态替身。很多组件测试把 bookStore / wikiIndexStore 整个 mock 成「选择器函数」，
 * 变更桥接不上，缓存是空的；这类测试改 mock 这个模块，从测试自己的数据里按同一套口径（./selectors）取值：
 *
 *   vi.mock('@/hooks/data', async () =>
 *     (await import('@/hooks/data/testing')).createDataHooksMock(() => ({ books: state.books, index: state.index })));
 *
 * 不是响应式的：和那些 store mock 一样，测试自己 rerender。
 */
import type { ReadingProgress } from '@reading/core/api';
import type { CachedBook, EntitySnapshot } from '@/stores/entityCache';
import { emptyWikiIndex, type WikiIndex, type WikiPageType } from '@/services/wiki/wikiIndex';
import type { BookProgress } from '@/types/book';
import * as sel from './selectors';

export interface DataMockState {
  books?: CachedBook[];
  booksLoaded?: boolean;
  index?: WikiIndex;
  indexedRoot?: string | null;
  loading?: boolean;
  root?: string | null;
  tree?: unknown;
  attribution?: Map<string, unknown>;
  reviewStates?: Map<string, unknown>;
  /** 不给就从 books[].progress 推 */
  progress?: ReadingProgress[];
}

function toProgress(bookId: string, p: BookProgress): ReadingProgress {
  return { bookId, progressPercent: p.progressPercent ?? 0, currentChapter: p.currentChapter ?? null, lastReadAt: p.lastReadAt ?? null, position: p.cfiPosition ?? null };
}

export function createDataHooksMock(get: () => DataMockState) {
  const snap = (): EntitySnapshot => {
    const s = get();
    const index = s.index ?? emptyWikiIndex();
    const books = s.books ?? [];
    const progress = new Map<string, ReadingProgress>();
    for (const b of books) {
      const p = (b as { progress?: BookProgress }).progress;
      if (p) progress.set(b.id, toProgress(b.id, p));
    }
    for (const p of s.progress ?? []) progress.set(p.bookId, p);
    return {
      pages: index.byRel ?? new Map(),
      backlinks: index.backlinks ?? new Map(),
      books: new Map(books.map(b => [b.id, b] as const)),
      bookList: books,
      progress,
      wikiReady: true,
      libraryReady: s.booksLoaded ?? true,
    };
  };
  const indexState = () => {
    const s = get();
    return {
      index: s.index ?? emptyWikiIndex(),
      indexedRoot: s.indexedRoot ?? null,
      loading: s.loading ?? false,
      attribution: s.attribution ?? new Map(),
      reviewStates: s.reviewStates ?? new Map(),
    };
  };
  return {
    shallowArray: <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]),
    shallowMap: () => false,
    usePage: (rel: string | null | undefined) => sel.selectPage(snap(), rel),
    usePageSelect: <T,>(rel: string | null | undefined, select: (p: ReturnType<typeof sel.selectPage>) => T) => select(sel.selectPage(snap(), rel)),
    usePages: (rels: readonly string[]) => sel.selectPages(snap(), rels),
    usePageList: (filter: sel.PageFilter = {}) => sel.selectPageList(snap(), filter),
    useTopicPages: (topic: string | null | undefined, type?: WikiPageType) => sel.selectTopicPages(snap(), topic, type),
    useBacklinks: (rel: string | null | undefined) => sel.selectBacklinks(snap(), rel),
    usePageNames: () => sel.selectPageNames(snap()),
    useTopicsOfBooks: () => sel.selectTopicsOfBooks(snap()),
    useTopicsOfBook: (bookId: string | null | undefined) => sel.selectTopicsOfBook(snap(), bookId),
    useWikiReady: () => true,
    useBook: (id: string | null | undefined) => sel.selectBook(snap(), id),
    useBooks: () => snap().bookList,
    useLibraryReady: () => snap().libraryReady,
    useProgress: (bookId: string | null | undefined) => sel.selectProgress(snap(), bookId),
    getProgress: (bookId: string) => sel.selectProgress(snap(), bookId),
    useWikiIndexSelect: <T,>(select: (s: ReturnType<typeof indexState>) => T) => select(indexState()),
    sameWikiStructure: (a: WikiIndex, b: WikiIndex) => a === b,
    useWikiStructure: () => indexState().index,
    getWikiStructure: () => indexState().index,
    useWikiWatch: () => {},
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 一行接上：测试已经把 bookStore / wikiIndexStore mock 成「选择器函数」（或只 mock 了 useWikiIndex），
 * 这里每次取值时向那两个 mock 要数据：
 *
 *   vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
 */
export async function fromMockedStores() {
  const bookMod: any = await import('@/stores/bookStore');
  const wikiMod: any = await import('@/stores/wikiIndexStore');
  const pick = (store: any, fn: (s: any) => unknown): any => {
    if (typeof store !== 'function') return undefined;
    try { return store(fn); } catch { return undefined; }
  };
  return createDataHooksMock(() => {
    const bs = bookMod.useBookStore;
    const ws = wikiMod.useWikiIndexStore;
    let wikiHook: any;
    try { wikiHook = typeof wikiMod.useWikiIndex === 'function' ? wikiMod.useWikiIndex() : undefined; } catch { wikiHook = undefined; }
    const books = pick(bs, s => s?.books) ?? bs?.getState?.()?.books ?? [];
    const index = pick(ws, s => s?.index) ?? wikiHook?.index ?? ws?.getState?.()?.index;
    return {
      books,
      booksLoaded: pick(bs, s => s?.loaded) ?? true,
      index: index && index.byRel ? { backlinks: new Map(), byType: {}, ...index } : undefined,
      indexedRoot: pick(ws, s => s?.indexedRoot) ?? null,
      attribution: pick(ws, s => s?.attribution) ?? wikiHook?.attribution,
      reviewStates: pick(ws, s => s?.reviewStates) ?? wikiHook?.reviewStates,
    };
  });
}
