/**
 * topicBookIndex — 「这本书属于哪个学习主题」的反向索引。
 *
 * 单一归属口径：一份原文只属于一个主题，真源是主题页头的 `book_ids`；正文里的 `[[book:…]]`
 * 只是引用，不算归属。侧栏未归类、资料列表的主题筛选、主题资料栏、地图区域都读这一份口径。
 * 纯函数吃全库索引，不碰盘、不碰旧的 SQLite topic 分组。
 */

import type { LegacyAwarePageType, WikiPage } from './wikiIndex';

/** 书 id → 收下它的学习主题 rel[]；正常至多一个（写入口都已收成移动语义），数组形状只为容错 */
export function buildBookTopicIndex(index: { byType: { question: WikiPage<LegacyAwarePageType>[] } }): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const page of index.byType.question) {
    for (const bookId of new Set(page.bookIds ?? [])) {
      const rels = result.get(bookId);
      if (!rels) result.set(bookId, [page.rel]);
      else if (!rels.includes(page.rel)) rels.push(page.rel);
    }
  }
  return result;
}
