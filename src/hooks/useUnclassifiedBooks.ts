/**
 * useUnclassifiedBooks — 没放进任何主题的资料（侧栏「待归类」、概览的待归类提醒共用）。
 *
 * 归属口径同 topicBookIndex：主题页头的 book_ids。书库或索引还没就绪（没加载过、索引对不上当前根、正在建）时
 * 一律当没有，免得「待归类」开机时闪一下。
 */
import { useMemo } from 'react';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';

export function useUnclassifiedBooks(): Book[] {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  return useMemo(() => {
    if (!booksLoaded || !root || indexedRoot !== root || loading) return [];
    const owned = buildBookTopicIndex(index);
    return books.filter(book => !owned.has(book.id));
  }, [books, booksLoaded, index, root, indexedRoot, loading]);
}
