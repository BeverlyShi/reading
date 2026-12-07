/**
 * useUnclassifiedBooks — 没放进任何主题的资料（侧栏「待归类」、概览的待归类提醒共用）。
 *
 * 归属口径同 topicBookIndex：主题页头的 book_ids。书库或索引还没就绪（没加载过、索引对不上当前根）时
 * 一律当没有，免得「待归类」开机时闪一下。之后重建索引期间沿用上一版索引（重建不清空它），
 * 不再跟着「正在建」藏起来——否则每次重建侧栏「待归类」都消失又出现，下面的置顶主题跟着跳。
 */
import { useMemo } from 'react';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';
import { useBooks, useLibraryReady, useTopicsOfBooks } from '@/hooks/data';

export function useUnclassifiedBooks(): Book[] {
  const root = useWikiStore(s => s.root);
  // topics.ofBooks：只在主题页的资料挂载变了才变（保存一页正文不牵动侧栏）
  const owned = useTopicsOfBooks();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const books = useBooks();
  const booksLoaded = useLibraryReady();
  return useMemo(() => {
    if (!booksLoaded || !root || indexedRoot !== root) return [];
    return books.filter(book => !owned.has(book.id));
  }, [books, booksLoaded, owned, root, indexedRoot]);
}
