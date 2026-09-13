/**
 * topicStats — 主题首页要的派生数：主题的资料、产出、未归类，以及卡片上的相对时间。
 *
 * 纯函数吃全库索引与书库，不碰盘。归属口径与侧栏、书架筛选同一份（见 buildBookTopicIndex）：
 * 主题的资料 = 页头 book_ids 并上正文 `[[book:]]` 引用；产出 = 链到这一页的输出文档。
 */

import { referencedBookIds } from '@/services/wiki/bookReference';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

/** 该主题的资料书 id：显式关联在前、正文引用在后，去重，只留书库里还在的书 */
export function topicMaterialBookIds(page: WikiPage, _index: WikiIndex, books: Array<{ id: string }>): string[] {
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

/** 只链到这一个主题的产出（还链着别的主题的不算）：删除主题时连带删的就是这些 */
export function exclusiveTopicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  return topicOutputs(index, topicRel).filter(page => {
    const topics = page.outLinks.filter(rel => index.byRel.get(rel)?.type === 'question');
    return topics.length === 1 && topics[0] === topicRel;
  });
}

/** 该主题的资料里只属于它一个主题的书：主题删掉后会回到未归类 */
export function exclusiveTopicBookIds(page: WikiPage, index: WikiIndex, books: Array<{ id: string }>): string[] {
  const bookTopics = buildBookTopicIndex(index);
  return topicMaterialBookIds(page, index, books).filter(id => (bookTopics.get(id)?.length ?? 0) <= 1);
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
