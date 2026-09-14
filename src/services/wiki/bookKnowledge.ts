import { buildNameIndex, resolveName } from './pageView';
import type { WikiIndex, WikiPage } from './wikiIndex';

/**
 * 一书的全部来源、摘录页，以及挂在这本书下的知识页：与来源直接相连的，并上页头 book_ids 写了这本书的概念 / 实体页。
 * 不沿知识页继续扩散；资料没有内容总结时，页头 book_ids 照样生效。
 * 摘录页与来源页一样按页头 `book_id` 归属，四组的顺序就是各屏展示的顺序。
 */
export function collectBookKnowledge(index: WikiIndex, bookId: string) {
  const names = buildNameIndex(index);
  const sources = [...new Set(index.bookIdToSources.get(bookId) ?? [])]
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page?.type === 'source');
  const excerpts = [...new Set(index.bookIdToExcerpts.get(bookId) ?? [])]
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page?.type === 'excerpt');
  const knowledge = new Map<string, WikiPage>();
  for (const source of sources) {
    const targets = [
      ...source.outLinks, ...Object.values(source.relations).flat(),
      ...(index.backlinks.get(source.rel) ?? []),
    ];
    for (const target of targets) {
      const page = index.byRel.get(target) ?? resolveName(names, target, source.type);
      if (page?.type === 'concept' || page?.type === 'entity') knowledge.set(page.rel, page);
    }
  }
  for (const page of index.byRel.values()) {
    if ((page.type === 'concept' || page.type === 'entity') && page.bookIds?.includes(bookId) && !knowledge.has(page.rel)) {
      knowledge.set(page.rel, page);
    }
  }
  return [
    { type: 'source' as const, label: '内容总结', pages: sources },
    { type: 'excerpt' as const, label: '摘录', pages: excerpts },
    { type: 'concept' as const, label: '概念', pages: [...knowledge.values()].filter(page => page.type === 'concept') },
    { type: 'entity' as const, label: '实体', pages: [...knowledge.values()].filter(page => page.type === 'entity') },
  ];
}
