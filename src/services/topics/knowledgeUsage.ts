/**
 * knowledgeUsage — 概念 / 实体页被多少个主题在用（资料页左栏的共享人数，批 4 的共享横幅也用它）。
 *
 * 口径：主题的资料书（页头 book_ids 并上正文 `[[book:]]` 引用）经 collectBookKnowledge 摸到的
 * 知识页，加上主题正文直接链到的知识页。纯函数吃全库索引，不碰盘。
 */

import { referencedBookIds } from '@/services/wiki/bookReference';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import type { WikiIndex } from '@/services/wiki/wikiIndex';

/** 知识页 rel → 在用它的主题 rel[]（按主题在索引里的顺序） */
export function buildKnowledgeUsage(index: WikiIndex): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  const bookKnowledge = new Map<string, string[]>();
  const knowledgeOfBook = (bookId: string) => {
    let rels = bookKnowledge.get(bookId);
    if (!rels) {
      const [, , concepts, entities] = collectBookKnowledge(index, bookId);
      rels = [...concepts.pages, ...entities.pages].map(page => page.rel);
      bookKnowledge.set(bookId, rels);
    }
    return rels;
  };

  for (const topic of index.byType.question) {
    const rels = new Set<string>();
    for (const bookId of new Set([...(topic.bookIds ?? []), ...referencedBookIds(topic.linkNames)])) {
      for (const rel of knowledgeOfBook(bookId)) rels.add(rel);
    }
    for (const rel of topic.outLinks) {
      const type = index.byRel.get(rel)?.type;
      if (type === 'concept' || type === 'entity') rels.add(rel);
    }
    for (const rel of rels) {
      const users = usage.get(rel);
      if (users) users.push(topic.rel);
      else usage.set(rel, [topic.rel]);
    }
  }
  return usage;
}

/** 单页口径：在用这一页的主题 rel[] */
export function topicsUsingKnowledge(index: WikiIndex, rel: string): string[] {
  return buildKnowledgeUsage(index).get(rel) ?? [];
}

/**
 * 知识页出现在哪些资料里：经 collectBookKnowledge 摸得到它的书 id（概念 / 实体页页尾的「出现在这些资料里」）。
 * 遍历的书 = 总结正文里引到的书并上这一页页头 book_ids 里的书（后者可能还没有总结引它）。
 */
export function booksUsingKnowledge(index: WikiIndex, rel: string): string[] {
  const result: string[] = [];
  const candidates = new Set([
    ...index.byType.output.flatMap(page => referencedBookIds(page.linkNames)),
    ...(index.byRel.get(rel)?.bookIds ?? []),
  ]);
  for (const bookId of candidates) {
    const [, , concepts, entities] = collectBookKnowledge(index, bookId);
    if (concepts.pages.some(page => page.rel === rel) || entities.pages.some(page => page.rel === rel)) result.push(bookId);
  }
  return result;
}
