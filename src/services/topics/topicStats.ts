/**
 * topicStats — 主题首页要的派生数：主题的资料、文档、未归类，以及卡片上的相对时间。
 *
 * 纯函数吃全库索引与书库，不碰盘。单一归属口径（与侧栏、资料列表的主题筛选同一份，见 buildBookTopicIndex）：
 * 主题的资料 = 页头 book_ids；文档 = 页头 relations.parent 解析到这个主题的输出文档。
 * 原文与文档都只属于一个主题，正文里的 `[[…]]` / `[[book:…]]` 只是引用，不算归属。
 */

import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import i18n, { currentUiLanguage } from '@/i18n';

/** 该主题的资料书 id：页头 book_ids，去重，只留书库里还在的书 */
export function topicMaterialBookIds(page: WikiPage, books: Array<{ id: string }>): string[] {
  const existing = new Set(books.map(book => book.id));
  return [...new Set(page.bookIds ?? [])].filter(id => existing.has(id));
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

/** 这篇文档挂在哪个主题下：页头 relations.parent 解析到的主题（正常至多一个），去重 */
export function outputTopicRels(page: WikiPage, index: WikiIndex): string[] {
  const names = namesOf(index);
  return [...new Set(page.relations.parent
    .map(name => resolveName(names, name, page.type)?.rel)
    .filter((rel): rel is string => !!rel))]
    .filter(rel => index.byRel.get(rel)?.type === 'question');
}

/** 页头归属到该主题的输出文档，最近编辑的在前 */
export function topicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return index.byType.output
    .filter(page => outputTopicRels(page, index).includes(topicRel))
    .sort((a, b) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity));
}

/** 删除主题时连带删的文档：单一归属下就是这个主题的全部文档 */
export function exclusiveTopicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return topicOutputs(index, topicRel);
}

/** 主题删掉后会回到未归类的书：单一归属下就是这个主题的全部资料 */
export function exclusiveTopicBookIds(page: WikiPage, _index: WikiIndex, books: Array<{ id: string }>): string[] {
  return topicMaterialBookIds(page, books);
}

/** 一批主题一起删掉后会回到未归类的书：这批主题的资料并集（单一归属下不会还挂在别的主题） */
export function exclusiveBookIdsForTopics(pages: WikiPage[], _index: WikiIndex, books: Array<{ id: string }>): string[] {
  return [...new Set(pages.flatMap(page => topicMaterialBookIds(page, books)))];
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
  if (days <= 0) return i18n.t('topics:edited.today');
  if (days < 7) return i18n.t('topics:edited.daysAgo', { count: days });
  if (days < 35) return i18n.t('topics:edited.weeksAgo', { count: Math.floor(days / 7) });
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, { month: locale === 'en' ? 'short' : 'long', day: 'numeric' }).format(new Date(ms));
}
