import { describe, expect, it } from 'vitest';
import { collectReferenceBooks, referencedBookIds } from '../bookReference';
import { buildWikiIndex, emptyWikiIndex, updateWikiIndexPage } from '../wikiIndex';
import { migrateTopicMarkdown, validateTopicDoc } from '../topicDocument';
import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic';
import { buildRelationMap } from '../relationMap';
import { buildNameIndex, classifyHref, preprocessWikiLinks, WIKI_LINK_SCHEME } from '../pageView';

const rel = 'questions/主题.md';
const concept = 'concepts/同名.md';

describe('资料引用持久化与索引', () => {
  it('原生保存保留共享知识的首次书籍上下文，完整路径区分同名页面', async () => {
    const native = migrateTopicMarkdown(`[[${concept}|同名]] [[${concept}|同名]] [[book:b1|第一本]]`);
    const links = native.doc.content![0].content!.filter(node => node.type === 'wikiLink');
    links[0].attrs!.bookId = 'b2';
    links[1].attrs!.bookId = 'b1';
    expect(() => validateTopicDoc(native.doc)).not.toThrow();
    const saved = serializeNativeTopic(native);
    expect(collectReferenceBooks(parseNativeTopic(saved)!.doc)).toEqual({ [concept]: 'b2' });
    const files: Record<string, string> = { [rel]: saved, [concept]: '概念', 'entities/同名.md': '实体' };
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath, isDir: false })),
      readFile: async path => files[path],
    });
    const current = index.byRel.get(rel)!;
    expect(current.bookIds).toEqual([]);
    expect(current.outLinks).toEqual([concept]);
    expect(current.danglingLinks).toEqual([]);
    expect(current.referenceBooks).toEqual({ [concept]: 'b2' });
    expect(referencedBookIds(current.linkNames)).toEqual(['b1']);
    const incremental = updateWikiIndexPage(index, concept, '更新概念', 2);
    expect(incremental.byRel.get(rel)?.referenceBooks).toEqual({ [concept]: 'b2' });
    const graph = buildRelationMap(incremental, [{ id: 'b1', title: '第一本' }]);
    expect(graph.edges.some(edge => edge.relations.some(relation => relation.source === `page:${rel}` && relation.target === 'book:b1' && relation.kind === 'link'))).toBe(true);
    expect(graph.nodes.some(node => node.id === 'book:b2')).toBe(false);
    const removed = updateWikiIndexPage(incremental, rel, serializeNativeTopic(migrateTopicMarkdown('正文')), 3);
    expect(removed.byRel.get(rel)?.referenceBooks).toEqual({});
    expect(buildRelationMap(removed, []).nodes.some(node => node.type === 'book')).toBe(false);
  });

  it('Markdown 原书链接能还原为书籍跳转，代码中的引用保持字面量', () => {
    const names = buildNameIndex(emptyWikiIndex());
    expect(classifyHref(`${WIKI_LINK_SCHEME}book%3Ab1`, names)).toEqual({ kind: 'book', bookId: 'b1' });
    expect(preprocessWikiLinks('[[book:b1|第一本]] `[[book:b1|第一本]]`', names))
      .toBe(`[第一本](${WIKI_LINK_SCHEME}book%3Ab1) \`[[book:b1|第一本]]\``);
  });
});
