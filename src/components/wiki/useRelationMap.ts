import { useEffect, useMemo, useState } from 'react';
import { getBookDigests } from '@/services/bookService';
import { buildRelationMap } from '@/services/wiki/relationMap';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { referencedBookIds } from '@/services/wiki/bookReference';

/** 原书批量读取与索引完整性：读不到不能被当成用户删除了内容。 */
export function useRelationMap(index: WikiIndex) {
  const root = useWikiStore(s => s.root);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const indexLoading = useWikiIndexStore(s => s.loading);
  const indexError = useWikiIndexStore(s => s.error);
  const storedIndex = useWikiIndexStore(s => s.index);
  const ids = useMemo(() => [...new Set([
    ...index.byType.source.flatMap(page => page.bookId ? [page.bookId] : []),
    ...index.byType.question.flatMap(page => page.bookIds ?? []),
    ...[...index.byRel.values()].flatMap(page => referencedBookIds(page.linkNames)),
  ])].sort(), [index]);
  const key = JSON.stringify([root, ids]);
  const [books, setBooks] = useState<{ key: string; values: { id: string; title: string }[]; error: string | null }>({ key: '', values: [], error: null });

  useEffect(() => {
    if (ids.length === 0) return;
    let alive = true;
    getBookDigests(ids).then(values => {
      if (alive) setBooks({ key, values, error: null });
    }).catch(() => {
      if (alive) setBooks({ key, values: [], error: '原书信息读取失败，请重新打开地图重试' });
    });
    return () => { alive = false; };
  }, [key, ids]);

  const bookLoading = ids.length > 0 && books.key !== key;
  const graph = useMemo(() => root && indexedRoot !== root
    ? { nodes: [], edges: [] }
    : buildRelationMap(index, books.key === key ? books.values : []), [index, books, key, root, indexedRoot]);
  const error = indexError || (index.readFailures.length > 0 ? '部分知识页读取失败，地图暂不完整，已保留原位置' : null)
    || (books.key === key ? books.error : null);
  return {
    graph,
    root,
    loading: indexLoading || bookLoading || (!!root && indexedRoot !== root && !indexError),
    error,
    canPrune: !!root && indexedRoot === root && index === storedIndex && !indexLoading && !error && !bookLoading,
  };
}
