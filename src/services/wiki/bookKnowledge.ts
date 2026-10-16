import i18n from '@/i18n';
import { referencedBookIds } from './bookReference';
import { buildNameIndex, resolveName } from './pageView';
import type { WikiIndex, WikiPage } from './wikiIndex';

/**
 * 一本书相关的页面，四组的顺序就是各屏展示的顺序：
 *   · 总结：正文里引到这本书的总结（`输出/`）——书链接 `[[book:<id>…]]` 或原文出处的引用块 `:::excerpt{src=book:<id> …}`，
 *     两样都在索引的 linkNames 里（extractLinks 连引用块出处一起收）；
 *   · 摘录：页头 `book_id` 是这本书的摘录页；
 *   · 概念 / 实体：自己正文引用了这本书的（同总结，书链接或引用块），并上与上面那些总结直接相连的
 *     （正文链接、页头关系、反链）。不沿知识页继续扩散；页头 book_ids 已退役，不看。
 */
export function collectBookKnowledge(index: WikiIndex, bookId: string) {
  const names = buildNameIndex(index);
  const summaries = index.byType.output.filter(page => referencedBookIds(page.linkNames).includes(bookId));
  const excerpts = [...new Set(index.bookIdToExcerpts.get(bookId) ?? [])]
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page?.type === 'excerpt');
  const knowledge = new Map<string, WikiPage>();
  for (const summary of summaries) {
    const targets = [
      ...summary.outLinks, ...Object.values(summary.relations).flat(),
      ...(index.backlinks.get(summary.rel) ?? []),
    ];
    for (const target of targets) {
      const page = index.byRel.get(target) ?? resolveName(names, target, summary.type);
      if (page?.type === 'concept' || page?.type === 'entity') knowledge.set(page.rel, page);
    }
  }
  for (const page of index.byRel.values()) {
    if ((page.type === 'concept' || page.type === 'entity') && !knowledge.has(page.rel) && referencedBookIds(page.linkNames).includes(bookId)) {
      knowledge.set(page.rel, page);
    }
  }
  return [
    { type: 'output' as const, label: i18n.t('editor:wikiLink.kind.summary'), pages: summaries },
    { type: 'excerpt' as const, label: i18n.t('editor:wikiLink.kind.excerpt'), pages: excerpts },
    { type: 'concept' as const, label: i18n.t('editor:wikiLink.kind.concept'), pages: [...knowledge.values()].filter(page => page.type === 'concept') },
    { type: 'entity' as const, label: i18n.t('editor:wikiLink.kind.entity'), pages: [...knowledge.values()].filter(page => page.type === 'entity') },
  ];
}
