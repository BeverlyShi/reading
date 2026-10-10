/**
 * topicBookIndex — 「这本书被收进了哪些学习主题」的反向索引。
 *
 * 主题页那边的口径是显式关联（bookIds）加正文里 `[[book:…]]` 引用到的书（见
 * 主题地图抽屉的 TopicMapList），资料列表的主题筛选要跟它对齐，否则同一本书在两处归属会打架。
 * 纯函数吃全库索引，不碰盘、不碰旧的 SQLite topic 分组。
 */

import { referencedBookIds } from './bookReference';
import type { LegacyAwarePageType, WikiPage } from './wikiIndex';

/** 书 id → 收下它的学习主题 rel[]；一本书可以同时属于多个主题 */
export function buildBookTopicIndex(index: { byType: { question: WikiPage<LegacyAwarePageType>[] } }): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const page of index.byType.question) {
    for (const bookId of new Set([...(page.bookIds ?? []), ...referencedBookIds(page.linkNames)])) {
      const rels = result.get(bookId);
      if (!rels) result.set(bookId, [page.rel]);
      else if (!rels.includes(page.rel)) rels.push(page.rel);
    }
  }
  return result;
}
