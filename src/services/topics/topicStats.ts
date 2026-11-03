/**
 * topicStats — 主题首页要的派生数：主题的资料、文档、未归类，以及卡片上的相对时间。
 *
 * 纯函数吃全库索引与书库，不碰盘。单一归属口径（与侧栏、资料列表的主题筛选同一份，见 buildBookTopicIndex）：
 * 主题的资料 = 页头 book_ids；文档（总结）/ 概念 / 实体 = 页头 topic 解析到这个主题的页。
 * 原文、总结、概念、实体都只属于一个主题，正文里的 `[[…]]` / `[[book:…]]` 只是引用，不算归属。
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

/**
 * 这一页属于哪个主题：页头 topic 解析到的主题（单一归属，至多一个）。
 * 总结、概念、实体同一口径；别的类型照样按 topic 解析，调用方自己决定认不认
 */
export function pageTopicRels(page: WikiPage, index: WikiIndex): string[] {
  if (!page.topic) return [];
  const rel = resolveName(namesOf(index), page.topic, page.type, page.rel)?.rel;
  return rel && index.byRel.get(rel)?.type === 'question' ? [rel] : [];
}

/** 页头 topic 写的是 topicTitle 这个主题的页（不经名字解析，主题改名时找要改写的页用） */
export function pagesNamingTopic(index: WikiIndex, topicTitle: string): WikiPage[] {
  // 页头里手写的 `[[主题]]`、`[[主题|别名]]` 也认
  const plain = (name: string) => name.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim().toLowerCase();
  const want = plain(topicTitle);
  return [...index.byRel.values()].filter(page => page.topic && plain(page.topic) === want);
}

/** 总结的主题：pageTopicRels 的旧名，总结那几处调用沿用 */
export const outputTopicRels = pageTopicRels;

const byRecentEdit = (a: WikiPage, b: WikiPage) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity);

/** 页头归属到该主题的输出文档，最近编辑的在前 */
export function topicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return index.byType.output
    .filter(page => pageTopicRels(page, index).includes(topicRel))
    .sort(byRecentEdit);
}

/** 页头归属到该主题的概念与实体（两类混排），最近编辑的在前 */
export function topicKnowledge(index: WikiIndex, topicRel: string): WikiPage[] {
  return [...index.byType.concept, ...index.byType.entity]
    .filter(page => pageTopicRels(page, index).includes(topicRel))
    .sort(byRecentEdit);
}

/** 删除主题时连带删的页：单一归属下就是这个主题的全部总结、概念、实体（总结在前） */
export function exclusiveTopicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return [...topicOutputs(index, topicRel), ...topicKnowledge(index, topicRel)];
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
