/**
 * topicStats — 主题首页要的派生数：主题的资料、文档、未归类，以及卡片上的相对时间。
 *
 * 纯函数吃全库索引与书库，不碰盘。归属口径与侧栏、资料列表的主题筛选同一份（见 buildBookTopicIndex）：
 * 主题的资料 = 页头 book_ids 并上正文 `[[book:]]` 引用；文档 = 页头 relations.parent 或正文链接指到这一页的输出文档。
 */

import { referencedBookIds } from '@/services/wiki/bookReference';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

/** 该主题的资料书 id：显式关联在前、正文引用在后，去重，只留书库里还在的书 */
export function topicMaterialBookIds(page: WikiPage, books: Array<{ id: string }>): string[] {
  const existing = new Set(books.map(book => book.id));
  return [...new Set([...(page.bookIds ?? []), ...referencedBookIds(page.linkNames)])]
    .filter(id => existing.has(id));
}

/** 链到该主题的输出文档，最近编辑的在前 */
export function topicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return (index.backlinks.get(topicRel) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page?.type === 'output')
    .sort((a, b) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity));
}

/** 名字表按索引缓存：判断归属常常是一页一问（列表、卡片），别为每篇文档重建一次全库名字表 */
const nameIndexCache = new WeakMap<WikiIndex, WikiNameIndex>();

function namesOf(index: WikiIndex): WikiNameIndex {
  const cached = nameIndexCache.get(index);
  if (cached) return cached;
  const names = buildNameIndex(index);
  nameIndexCache.set(index, names);
  return names;
}

/**
 * 这篇文档挂在哪些主题下：页头 relations.parent 解析到的主题，并上正文 `[[链接]]` 链到的主题，去重。
 * 两种写法并存——新建的文档只写页头，存量文档只有正文链接，用户手写的两样都算。
 */
export function outputTopicRels(page: WikiPage, index: WikiIndex): string[] {
  const names = namesOf(index);
  const fromRelations = page.relations.parent
    .map(name => resolveName(names, name, page.type)?.rel)
    .filter((rel): rel is string => !!rel);
  return [...new Set([...fromRelations, ...page.outLinks])]
    .filter(rel => index.byRel.get(rel)?.type === 'question');
}

/** 只挂在这一个主题下的文档（还挂着别的主题的不算）：删除主题时连带删的就是这些 */
export function exclusiveTopicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return topicOutputs(index, topicRel).filter(page => {
    const topics = outputTopicRels(page, index);
    return topics.length === 1 && topics[0] === topicRel;
  });
}

/** 该主题的资料里只属于它一个主题的书：主题删掉后会回到未归类 */
export function exclusiveTopicBookIds(page: WikiPage, index: WikiIndex, books: Array<{ id: string }>): string[] {
  const bookTopics = buildBookTopicIndex(index);
  return topicMaterialBookIds(page, books).filter(id => (bookTopics.get(id)?.length ?? 0) <= 1);
}

/**
 * 一批主题一起删掉后会回到未归类的书：这批主题的资料并集里，不再属于任何未被删除主题的那些。
 * 口径同 exclusiveTopicBookIds，只是「其他主题」排除整批——只被这批主题共同引用的书也算；单个主题时结果与它一致。
 */
export function exclusiveBookIdsForTopics(pages: WikiPage[], index: WikiIndex, books: Array<{ id: string }>): string[] {
  const bookTopics = buildBookTopicIndex(index);
  const removing = new Set(pages.map(page => page.rel));
  const materials = new Set(pages.flatMap(page => topicMaterialBookIds(page, books)));
  return [...materials].filter(id => (bookTopics.get(id) ?? []).every(rel => removing.has(rel)));
}

/** 不属于任何主题的资料 */
export function unclassifiedBooks<T extends { id: string }>(index: WikiIndex, books: T[]): T[] {
  const bookTopics = buildBookTopicIndex(index);
  return books.filter(book => !bookTopics.has(book.id));
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * 卡片副标题的编辑时间：今天 → N 天前（7 天内）→ N 周前（5 周内）→ M月D日。
 * 按自然日算（昨天深夜改的，今早看是「1 天前」）；取不到时间给 null，调用方整段不显示。
 */
export function formatRelativeEdited(ms: number | null | undefined, now: number = Date.now()): string | null {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return null;
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);
  if (days <= 0) return '今天';
  if (days < 7) return `${days} 天前`;
  if (days < 35) return `${Math.floor(days / 7)} 周前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
