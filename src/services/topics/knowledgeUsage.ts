/**
 * knowledgeUsage — 概念 / 实体页被多少个主题在用（资料页左栏的共享人数，批 4 的共享横幅也用它）。
 *
 * 口径：它所属的主题（页头 relations.parent），并上正文链接到它的主题页、以及正文链接到它的
 * 有主题的总结 / 概念 / 实体所在的主题。不再经书推算（概念 / 实体与书只有正文引用）。纯函数吃全库索引，不碰盘。
 */

import { referencedBookIds } from '@/services/wiki/bookReference';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { pageTopicRels } from './topicStats';

const isKnowledgeType = (type: string | undefined) => type === 'concept' || type === 'entity';

/** 知识页 rel → 在用它的主题 rel[]（按主题在索引里的顺序） */
export function buildKnowledgeUsage(index: WikiIndex): Map<string, string[]> {
  /** 主题 rel → 它在用的知识页 */
  const byTopic = new Map<string, Set<string>>(index.byType.question.map(topic => [topic.rel, new Set<string>()]));
  const use = (topicRel: string, rel: string) => byTopic.get(topicRel)?.add(rel);

  for (const topic of index.byType.question) {
    for (const rel of topic.outLinks) if (isKnowledgeType(index.byRel.get(rel)?.type)) use(topic.rel, rel);
  }
  for (const page of [...index.byType.output, ...index.byType.concept, ...index.byType.entity]) {
    const topics = pageTopicRels(page, index);
    if (topics.length === 0) continue;
    const linked = page.outLinks.filter(rel => rel !== page.rel && isKnowledgeType(index.byRel.get(rel)?.type));
    for (const topicRel of topics) {
      if (isKnowledgeType(page.type)) use(topicRel, page.rel);
      for (const rel of linked) use(topicRel, rel);
    }
  }

  const usage = new Map<string, string[]>();
  for (const [topicRel, rels] of byTopic) {
    for (const rel of rels) {
      const users = usage.get(rel);
      if (users) users.push(topicRel);
      else usage.set(rel, [topicRel]);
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
 * 遍历的书 = 总结正文里引到的书并上这一页自己正文引用的书（后者可能还没有总结引它）。
 */
export function booksUsingKnowledge(index: WikiIndex, rel: string): string[] {
  const result: string[] = [];
  const candidates = new Set([
    ...index.byType.output.flatMap(page => referencedBookIds(page.linkNames)),
    ...referencedBookIds(index.byRel.get(rel)?.linkNames ?? []),
  ]);
  for (const bookId of candidates) {
    const [, , concepts, entities] = collectBookKnowledge(index, bookId);
    if (concepts.pages.some(page => page.rel === rel) || entities.pages.some(page => page.rel === rel)) result.push(bookId);
  }
  return result;
}
