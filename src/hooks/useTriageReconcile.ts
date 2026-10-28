/**
 * useTriageReconcile — App 根上挂一次：书库或索引一变，就把没有主题的资料收进「待整理」（见 triageTopic）。
 *
 * 就绪口径同原先的「待归类」：书库没加载过、索引对不上当前根时不动，免得开机索引还没建好就把所有书当成没主题。
 * 等 1 秒再对账：导入后挂到当前主题是紧跟着的另一次写入，先让它落盘，省一次「放进待整理又摘出来」。
 */
import { useEffect } from 'react';
import { reconcileTriage } from '@/services/topics/triageTopic';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

const SETTLE_MS = 1000;

export function useTriageReconcile(): void {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  useEffect(() => {
    if (!booksLoaded || !root || indexedRoot !== root || books.length === 0) return;
    const timer = setTimeout(() => {
      void reconcileTriage(root, useBookStore.getState().books.map(book => book.id));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [books, booksLoaded, index, root, indexedRoot]);
}
