import { describe, expect, it } from 'vitest';
import { buildRelationMap, describeMapEdge, selectLocalRelationMap, unconnectedPageIds } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';
import type { RelationMap } from '../relationMapTypes';

const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
const id = (rel: string) => `page:${rel}`;
const ids = (graph: RelationMap) => graph.nodes.map(node => node.id).sort();

async function build(files: Record<string, string>, books: Array<{ id: string; title: string }> = []) {
  const index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel] ?? '',
  });
  return buildRelationMap(index, books);
}

describe('buildRelationMap', () => {
  it('包含五类页面，只收入来源引用的书，一书多来源不会被单值反查截断', async () => {
    const graph = await build({
      'questions/问题.md': page(),
      'sources/来源一.md': page('book_id: book1'),
      'sources/来源二.md': page('book_id: book1'),
      'sources/无原书.md': page(),
      'concepts/概念.md': page(),
      'entities/实体.md': page(),
      '输出/文章.md': page(),
    }, [{ id: 'book1', title: '书名' }, { id: 'unrelated', title: '无关书' }]);
    expect(graph.nodes).toHaveLength(8);
    expect(graph.nodes.find(node => node.id === 'book:book1')).toMatchObject({ title: '书名', available: true, bookId: 'book1' });
    expect(graph.nodes.some(node => node.id === 'book:unrelated')).toBe(false);
    expect(graph.edges.flatMap(edge => edge.relations)).toEqual([
      { source: id('sources/来源一.md'), target: 'book:book1', kind: 'book' },
      { source: id('sources/来源二.md'), target: 'book:book1', kind: 'book' },
    ]);
  });

  it('已删原书保留灰态节点和归属边', async () => {
    const graph = await build({ 'sources/摘录.md': page('book_id: removed') });
    expect(graph.nodes.find(node => node.id === 'book:removed')).toMatchObject({
      type: 'book', title: '原书已不可用（removed）', available: false,
    });
    expect(graph.edges).toHaveLength(1);
    expect(describeMapEdge(graph.edges[0], graph)).toContain('的原文书籍是');
  });

  it('双向链接和多类关系只画一条边，保留所有语义与方向并突出冲突', async () => {
    const graph = await build({
      'questions/A.md': page('relations:\n  related: [B]\n  depends_on: [B]\n  conflicts_with: [B]', '[[B]] [[B]] [[不存在]] [[A]]'),
      'questions/B.md': page('relations:\n  related: [A]', '[[A]]'),
    });
    expect(graph.edges).toHaveLength(1);
    const edge = graph.edges[0];
    expect(edge.conflict).toBe(true);
    expect(edge.relations).toHaveLength(6);
    expect(edge.relations.filter(relation => relation.kind === 'link')).toEqual([
      { source: id('questions/A.md'), target: id('questions/B.md'), kind: 'link' },
      { source: id('questions/B.md'), target: id('questions/A.md'), kind: 'link' },
    ]);
    const description = describeMapEdge(edge, graph);
    expect(description).toContain('「A」将「B」标记为相关');
    expect(description).toContain('「B」将「A」标记为相关');
    expect(description).toContain('「A」依赖「B」');
    expect(description).toContain('「A」将「B」标记为冲突');
    expect(description).toContain('「B」在正文中链接「A」');
    expect(description).not.toMatch(/depends_on|conflicts_with|related/);
  });

  it('parent 与 children 都规范成父到子，重复声明合并', async () => {
    const graph = await build({
      'questions/父.md': page('relations:\n  children: [子, 子]'),
      'questions/子.md': page('relations:\n  parent: [父]'),
    });
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].relations).toEqual([{ source: id('questions/父.md'), target: id('questions/子.md'), kind: 'parent' }]);
    expect(describeMapEdge(graph.edges[0], graph)).toBe('「父」是「子」的父级');
  });

  it('关系名称沿用同类型优先解析，悬空和自链不建边', async () => {
    const graph = await build({
      'questions/同名.md': page('relations:\n  related: [同名, 不存在]', '[[同名]] [[不存在]]'),
      'sources/同名.md': page(),
      'sources/引用.md': page('relations:\n  depends_on: [同名]'),
    });
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].relations[0]).toEqual({ source: id('sources/引用.md'), target: id('sources/同名.md'), kind: 'depends' });
  });

  it('输出引用数只算不同输出页的直接正文引用，不算页头、间接、自引和重复', async () => {
    const graph = await build({
      'concepts/甲.md': page('', '[[乙]]'),
      'concepts/乙.md': page(),
      '输出/一.md': page('relations:\n  related: [乙]', '[[甲]] [[甲]] [[一]]'),
      '输出/二.md': page('', '[[甲]] [[一]]'),
      'questions/问题.md': page('', '[[甲]]'),
    });
    const count = (rel: string) => graph.nodes.find(node => node.id === id(rel))!.outputCitations;
    expect(count('concepts/甲.md')).toBe(2);
    expect(count('concepts/乙.md')).toBe(0);
    expect(count('输出/一.md')).toBe(1);
    expect(count('输出/二.md')).toBe(0);
  });
});

describe('selectLocalRelationMap', () => {
  it('保留入出链、邻居间边与来源原书，不沿共享来源或原书继续扩张', async () => {
    const graph = await build({
      'questions/A.md': page('', '[[S]] [[概念]]'),
      'questions/B.md': page('', '[[S]]'),
      'sources/S.md': page('book_id: book1', '[[概念]]'),
      'sources/S2.md': page('book_id: book1'),
      'concepts/概念.md': page(),
      'entities/入链.md': page('', '[[A]]'),
    });
    const local = selectLocalRelationMap(graph, id('questions/A.md'));
    expect(ids(local)).toEqual(['book:book1', id('concepts/概念.md'), id('entities/入链.md'), id('questions/A.md'), id('sources/S.md')].sort());
    expect(local.edges).toHaveLength(5);
    expect(local.edges.some(edge => edge.relations.some(relation => relation.source === id('sources/S.md') && relation.target === id('concepts/概念.md')))).toBe(true);
    expect(local.hiddenCount).toBe(0);
  });

  it('中心来源的原书优先于冲突邻居，占一个容量', async () => {
    const graph = await build({
      'sources/S.md': page('book_id: b\nrelations:\n  conflicts_with: [A]'),
      'questions/A.md': page(),
    });
    const local = selectLocalRelationMap(graph, id('sources/S.md'), 1);
    expect(ids(local)).toEqual(['book:b', id('sources/S.md')]);
    expect(local.hiddenCount).toBe(1);
  });

  it('来源与原书整组保留或省略，共享书只占一次且冲突组优先', async () => {
    const graph = await build({
      'questions/中心.md': page('relations:\n  conflicts_with: [Z]', '[[A]] [[B]] [[Z]]'),
      'concepts/A.md': page(),
      'sources/B.md': page('book_id: shared'),
      'sources/Z.md': page('book_id: shared'),
    });
    const small = selectLocalRelationMap(graph, id('questions/中心.md'), 2);
    expect(ids(small)).toEqual(['book:shared', id('questions/中心.md'), id('sources/Z.md')].sort());
    expect(small.hiddenCount).toBe(2);
    const full = selectLocalRelationMap(graph, id('questions/中心.md'), 4);
    expect(full.nodes).toHaveLength(5);
    expect(full.edges.filter(edge => edge.relations.some(relation => relation.kind === 'book'))).toHaveLength(2);
    expect(full.hiddenCount).toBe(0);
  });

  it('两个来源共用书时三个名额可放完整两组，省略数量不重复算书', async () => {
    const graph = await build({
      'questions/中心.md': page('', '[[A]] [[B]]'),
      'sources/A.md': page('book_id: shared'),
      'sources/B.md': page('book_id: shared'),
    });
    expect(selectLocalRelationMap(graph, id('questions/中心.md'), 3).hiddenCount).toBe(0);
    expect(selectLocalRelationMap(graph, id('questions/中心.md'), 2).hiddenCount).toBe(1);
    const tooSmall = selectLocalRelationMap(graph, id('questions/中心.md'), 1);
    expect(tooSmall.nodes).toHaveLength(1);
    expect(tooSmall.hiddenCount).toBe(3);
  });

  it('默认最多 20 个非中心节点，按相对路径稳定选择而非输入顺序', async () => {
    const files: Record<string, string> = { 'questions/中心.md': page() };
    for (let i = 24; i >= 0; i--) files[`concepts/${String(i).padStart(2, '0')}.md`] = page('', '[[中心]]');
    const graph = await build(files);
    const local = selectLocalRelationMap(graph, id('questions/中心.md'));
    expect(local.nodes).toHaveLength(21);
    expect(local.hiddenCount).toBe(5);
    expect(local.nodes.some(node => node.id === id('concepts/19.md'))).toBe(true);
    expect(local.nodes.some(node => node.id === id('concepts/20.md'))).toBe(false);
    expect(selectLocalRelationMap(graph, id('questions/中心.md'), 100).nodes).toHaveLength(21);
    expect(selectLocalRelationMap({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() }, id('questions/中心.md')).nodes.map(node => node.id).sort()).toEqual(ids(local));
  });

  it('缺失中心为空图，零容量只显示中心', async () => {
    const graph = await build({ 'questions/A.md': page('', '[[B]]'), 'questions/B.md': page() });
    expect(selectLocalRelationMap(graph, 'page:missing')).toEqual({ nodes: [], edges: [], hiddenCount: 0 });
    const local = selectLocalRelationMap(graph, id('questions/A.md'), 0);
    expect(ids(local)).toEqual([id('questions/A.md')]);
    expect(local.hiddenCount).toBe(1);
  });
});

describe('unconnectedPageIds', () => {
  it('原书归属、自链和悬空不代表已接入；一对互联页算已接入，书不参与计数', async () => {
    const graph = await build({
      'sources/仅有书.md': page('book_id: book1'),
      'questions/空.md': page(),
      'questions/自链.md': page('relations:\n  related: [自链]', '[[自链]] [[不存在]]'),
      'concepts/A.md': page('', '[[B]]'),
      'concepts/B.md': page(),
    });
    expect([...unconnectedPageIds(graph)].sort()).toEqual([id('questions/空.md'), id('questions/自链.md'), id('sources/仅有书.md')].sort());
  });
});
