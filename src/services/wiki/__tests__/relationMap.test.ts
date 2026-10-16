import { describe, expect, it } from 'vitest';
import { buildRelationMap, describeMapEdge } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';

const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
const id = (rel: string) => `page:${rel}`;

async function build(files: Record<string, string>, books: Array<{ id: string; title: string }> = []) {
  const index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel] ?? '',
  });
  return buildRelationMap(index, books);
}

describe('buildRelationMap', () => {
  it('包含五类页面，只收入页头归属的书，一书多摘录不会被单值反查截断', async () => {
    const graph = await build({
      'questions/问题.md': page(),
      'excerpts/摘录一.md': page('book_id: book1'),
      'excerpts/摘录二.md': page('book_id: book1'),
      'excerpts/无原书.md': page(),
      'concepts/概念.md': page(),
      'entities/实体.md': page(),
      '输出/文章.md': page(),
    }, [{ id: 'book1', title: '书名' }, { id: 'unrelated', title: '无关书' }]);
    expect(graph.nodes).toHaveLength(8);
    expect(graph.nodes.find(node => node.id === 'book:book1')).toMatchObject({ title: '书名', available: true, bookId: 'book1' });
    expect(graph.nodes.some(node => node.id === 'book:unrelated')).toBe(false);
    expect(graph.edges.flatMap(edge => edge.relations)).toEqual([
      { source: id('excerpts/摘录一.md'), target: 'book:book1', kind: 'book' },
      { source: id('excerpts/摘录二.md'), target: 'book:book1', kind: 'book' },
    ]);
  });

  it('已删原书保留灰态节点和归属边', async () => {
    const graph = await build({ 'excerpts/摘录.md': page('book_id: removed') });
    expect(graph.nodes.find(node => node.id === 'book:removed')).toMatchObject({
      type: 'book', title: '原书已不可用（removed）', available: false,
    });
    expect(graph.edges).toHaveLength(1);
    expect(describeMapEdge(graph.edges[0], graph)).toContain('的原文书籍是');
  });

  it('主题页 book_ids 生成原书关系边，且同书可关联多个主题', async () => {
    const graph = await build({
      'questions/A.md': page('book_ids: [book1, book2]'),
      'questions/B.md': page('book_ids: [book1]'),
    }, [{ id: 'book1', title: '书一' }, { id: 'book2', title: '书二' }]);
    expect(graph.edges.flatMap(edge => edge.relations)).toEqual([
      { source: id('questions/A.md'), target: 'book:book1', kind: 'book' },
      { source: id('questions/B.md'), target: 'book:book1', kind: 'book' },
      { source: id('questions/A.md'), target: 'book:book2', kind: 'book' },
    ]);
  });

  it('原书边的提示：主题说「收录了」，普通页面仍是「原文书籍是」', async () => {
    const graph = await build({
      'questions/主题.md': page('book_ids: [book1]'),
      'excerpts/摘录甲.md': page('book_id: book1'),
    }, [{ id: 'book1', title: '书一' }]);
    const textOf = (rel: string) => describeMapEdge(graph.edges.find(edge => edge.relations.some(r => r.source === id(rel)))!, graph);
    expect(textOf('questions/主题.md')).toBe('「主题」主题收录了「书一」');
    expect(textOf('excerpts/摘录甲.md')).toBe('「摘录甲」的原文书籍是「书一」');
  });

  it('只有主题页的 book_ids 生成 book 边；概念 / 实体的书引用行是 link 边，残留的 book_ids 与产出页的同名字段都不冒充归属', async () => {
    const graph = await build({
      'questions/主题.md': page('book_ids: [book1]'),
      'concepts/概念.md': page('relations:\n  parent: [主题]', '[[book:book2]] [[book:book5]]\n\n正文'),
      'entities/实体.md': page('book_ids: [book3]'),
      '输出/输出.md': page('book_ids: [book4]'),
    }, [{ id: 'book1', title: '主题书' }, { id: 'book2', title: '概念书' }, { id: 'book3', title: '实体书' }, { id: 'book4', title: '输出书' }, { id: 'book5', title: '第二本' }]);
    expect(graph.nodes.filter(node => node.type === 'book').map(node => node.bookId)).toEqual(['book1', 'book2', 'book5']);
    const relations = graph.edges.flatMap(edge => edge.relations);
    expect(relations.filter(relation => relation.kind === 'book')).toEqual([
      { source: id('questions/主题.md'), target: 'book:book1', kind: 'book' },
    ]);
    expect(relations.filter(relation => relation.kind === 'link')).toEqual(expect.arrayContaining([
      { source: id('concepts/概念.md'), target: 'book:book2', kind: 'link' },
      { source: id('concepts/概念.md'), target: 'book:book5', kind: 'link' },
    ]));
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
      'excerpts/同名.md': page(),
      'excerpts/引用.md': page('relations:\n  depends_on: [同名]'),
    });
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].relations[0]).toEqual({ source: id('excerpts/引用.md'), target: id('excerpts/同名.md'), kind: 'depends' });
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
