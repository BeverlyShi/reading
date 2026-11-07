import { useEffect, useMemo, useState } from 'react';
import { getBookDigests, type BookDigest } from '@/services/bookService';
import { buildRelationMap, relationMapBookIds } from '@/services/wiki/relationMap';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { isIndexOrDraftOf } from './useTopicDraftIndex';
import i18n from '@/i18n';

/**
 * 书库里已没有的书：relationMap 给的标题与说明是存储 / MCP 共用的中文口径，界面上换成当前语言的显示名。
 */
export function localizeMissingBooks(graph: RelationMap): RelationMap {
  if (!graph.nodes.some(node => node.type === 'book' && !node.available)) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map(node => node.type === 'book' && !node.available
      ? {
          ...node,
          title: i18n.t('map:relationMap.missingBookTitle', { id: node.bookId ?? '' }),
          summary: i18n.t('map:relationMap.missingBookSummary'),
        }
      : node),
  };
}

/** 原书批量读取与索引完整性：读不到不能被当成用户删除了内容。 */
export function useRelationMap(index: WikiIndex) {
  const root = useWikiStore(s => s.root);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const indexLoading = useWikiIndexStore(s => s.loading);
  const indexError = useWikiIndexStore(s => s.error);
  const storedIndex = useWikiIndexStore(s => s.index);
  // 书库变了（删书、改名）也要重取：正文里的引用还在，ids 不变，光看 ids 会一直拿着删掉之前的书名
  const library = useBookStore(s => s.books);
  const ids = useMemo(() => relationMapBookIds(index), [index]);
  const key = JSON.stringify([root, ids]);
  const [books, setBooks] = useState<{ key: string; values: BookDigest[]; error: string | null }>({ key: '', values: [], error: null });

  useEffect(() => {
    if (ids.length === 0) return;
    let alive = true;
    getBookDigests(ids).then(values => {
      if (alive) setBooks({ key, values, error: null });
    }).catch(() => {
      if (alive) setBooks({ key, values: [], error: i18n.t('map:relationMap.booksFailed') });
    });
    return () => { alive = false; };
  }, [key, ids, library]);

  const bookLoading = ids.length > 0 && books.key !== key;
  const graph = useMemo(() => root && indexedRoot !== root
    ? { nodes: [], edges: [] }
    // 书名读完了才把书库里已删掉的原文从图上拿掉（读的过程中所有书都像「不可用」）
    // 读的过程中先用上一轮的书目：不然格式都不知道，每次导入图片都会先上地图再消失
    : localizeMissingBooks(buildRelationMap(index, books.values, { dropMissingBooks: books.key === key && !books.error })),
  [index, books, key, root, indexedRoot]);
  const error = indexError || (index.readFailures.length > 0 ? i18n.t('map:relationMap.partialRead') : null)
    || (books.key === key ? books.error : null);
  return {
    graph,
    root,
    loading: indexLoading || bookLoading || (!!root && indexedRoot !== root && !indexError),
    error,
    // 主题页传进来的是投影了草稿的索引，也是完整的图；当成不完整的话，在主题页里开地图永远不存坐标、跑丢的成员也摆不回
    canPrune: !!root && indexedRoot === root && isIndexOrDraftOf(index, storedIndex) && !indexLoading && !error && !bookLoading,
  };
}
