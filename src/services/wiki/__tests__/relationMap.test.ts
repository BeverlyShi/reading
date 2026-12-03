// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildRelationMap, describeMapEdge } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';

const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
const id = (rel: string) => `page:${rel}`;

async function build(files: Record<string, string>, books: Array<{ id: string; title: string; format?: 'epub' | 'photos' | 'image' }> = []) {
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

  it('照片集书节点带 bookFormat', async () => {
    const graph = await build({
      'questions/主题.md': page('book_ids: [album, book1]'),
    }, [{ id: 'album', title: '京都', format: 'photos' }, { id: 'book1', title: '书一', format: 'epub' }]);
    expect(graph.nodes.find(node => node.id === 'book:album')).toMatchObject({ type: 'book', bookFormat: 'photos' });
    expect(graph.nodes.find(node => node.id === 'book:book1')?.bookFormat).toBe('epub');
  });

  it('已删原书保留灰态节点和归属边', async () => {
    const graph = await build({ 'excerpts/摘录.md': page('book_id: removed') });
    expect(graph.nodes.find(node => node.id === 'book:removed')).toMatchObject({
      type: 'book', title: '原书已不可用（removed）', available: false,
    });
    expect(graph.edges).toHaveLength(1);
    expect(describeMapEdge(graph.edges[0], graph)).toContain('的原文书籍是');
  });

  it('主题页 book_ids 生成主题收录边，且同书可关联多个主题', async () => {
    const graph = await build({
      'questions/A.md': page('book_ids: [book1, book2]'),
      'questions/B.md': page('book_ids: [book1]'),
    }, [{ id: 'book1', title: '书一' }, { id: 'book2', title: '书二' }]);
    expect(graph.edges.flatMap(edge => edge.relations)).toEqual([
      { source: id('questions/A.md'), target: 'book:book1', kind: 'includes' },
      { source: id('questions/B.md'), target: 'book:book1', kind: 'includes' },
      { source: id('questions/A.md'), target: 'book:book2', kind: 'includes' },
    ]);
  });

  it('总结 / 概念 / 实体页头的 topic 生成主题 → 它的收录边；老页头 relations.parent 也认', async () => {
    const graph = await build({
      'questions/主题.md': page(),
      '输出/总结.md': page('topic: 主题'),
      'concepts/概念.md': page('relations:\n  parent: [主题]'),
      'excerpts/摘录.md': page('topic: 主题'),
    });
    expect(graph.edges.flatMap(edge => edge.relations).filter(relation => relation.kind === 'includes')).toEqual(expect.arrayContaining([
      { source: id('questions/主题.md'), target: id('输出/总结.md'), kind: 'includes' },
      { source: id('questions/主题.md'), target: id('concepts/概念.md'), kind: 'includes' },
    ]));
    expect(graph.edges.flatMap(edge => edge.relations).some(relation => relation.target === id('excerpts/摘录.md'))).toBe(false);
    expect(describeMapEdge(graph.edges.find(edge => edge.relations.some(r => r.target === id('输出/总结.md')))!, graph))
      .toBe('「主题」主题收录了「总结」');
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

  it('只有主题页的 book_ids 生成收录边；概念 / 实体的书引用行是 link 边，残留的 book_ids 与产出页的同名字段都不冒充归属', async () => {
    const graph = await build({
      'questions/主题.md': page('book_ids: [book1]'),
      'concepts/概念.md': page('relations:\n  parent: [主题]', '[[book:book2]] [[book:book5]]\n\n正文'),
      'entities/实体.md': page('book_ids: [book3]'),
      '输出/输出.md': page('book_ids: [book4]'),
    }, [{ id: 'book1', title: '主题书' }, { id: 'book2', title: '概念书' }, { id: 'book3', title: '实体书' }, { id: 'book4', title: '输出书' }, { id: 'book5', title: '第二本' }]);
    expect(graph.nodes.filter(node => node.type === 'book').map(node => node.bookId)).toEqual(['book1', 'book2', 'book5']);
    const relations = graph.edges.flatMap(edge => edge.relations);
    expect(relations.filter(relation => relation.target.startsWith('book:') && relation.kind !== 'link')).toEqual([
      { source: id('questions/主题.md'), target: 'book:book1', kind: 'includes' },
    ]);
    expect(relations.filter(relation => relation.kind === 'link')).toEqual(expect.arrayContaining([
      { source: id('concepts/概念.md'), target: 'book:book2', kind: 'link' },
      { source: id('concepts/概念.md'), target: 'book:book5', kind: 'link' },
    ]));
  });

  it('双向链接只画一条边，两个方向都保留；老页头的关系不再画线', async () => {
    const graph = await build({
      'questions/A.md': page('relations:\n  related: [B]\n  depends_on: [B]\n  conflicts_with: [B]', '[[B]] [[B]] [[不存在]] [[A]]'),
      'questions/B.md': page('relations:\n  related: [A]', '[[A]]'),
      'questions/C.md': page('relations:\n  children: [A]'),
    });
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].relations).toEqual([
      { source: id('questions/A.md'), target: id('questions/B.md'), kind: 'link' },
      { source: id('questions/B.md'), target: id('questions/A.md'), kind: 'link' },
    ]);
    const description = describeMapEdge(graph.edges[0], graph);
    expect(description).toContain('「A」在正文中链接「B」');
    expect(description).toContain('「B」在正文中链接「A」');
  });

  it('输出引用数只算不同输出页的直接正文引用，不算页头、间接、自引和重复', async () => {
    const graph = await build({
      'excerpts/甲.md': page('', '[[乙]]'),
      'excerpts/乙.md': page(),
      '输出/一.md': page('', '[[甲]] [[甲]] [[一]]'),
      '输出/二.md': page('', '[[甲]] [[一]]'),
      'questions/问题.md': page('', '[[甲]]'),
    });
    const count = (rel: string) => graph.nodes.find(node => node.id === id(rel))!.outputCitations;
    expect(count('excerpts/甲.md')).toBe(2);
    expect(count('excerpts/乙.md')).toBe(0);
    expect(count('输出/一.md')).toBe(1);
    expect(count('输出/二.md')).toBe(0);
  });
});

describe('图片不单独上地图', () => {
  const files = {
    '甲/主题.md': page('status: 未解答'),
    '甲/笔记.md': page('', '见 [[book:used]]'),
  };
  const locations = new Map([['used', '甲/用到.jpg'], ['loose', '甲/没用到.jpg'], ['doc', '甲/报告.pdf']]);

  it('没被用到的图片不画，被页面引用的才出现；其他格式不受影响', async () => {
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
      readFile: async rel => files[rel as keyof typeof files],
    }, { bookLocations: locations });
    const graph = buildRelationMap(index, [
      { id: 'used', title: '用到.jpg', format: 'image' as const },
      { id: 'loose', title: '没用到.jpg', format: 'image' as const },
      { id: 'doc', title: '报告.pdf' },
    ]);
    const ids = graph.nodes.map(node => node.id);
    expect(ids).toContain('book:used');
    expect(ids).toContain('book:doc');
    expect(ids).not.toContain('book:loose');
  });
});

describe('节点的 home：文件实际存放的主题文件夹', () => {
  const files = {
    '甲/主题.md': page('status: 未解答'),
    '乙/主题.md': page('status: 未解答'),
    '甲/笔记.md': page('', '[[book:stored]] [[book:loose]] [[book:root]]'),
    '乙/调研 引用.md': page('type: source-ref\nbook_id: stored'),
    '待整理/调研 摘录.md': page('type: excerpt\nbook_id: stored'),
    '待整理/散稿.md': page('', '[[甲]]'),
    '待整理/无主 摘录.md': page('type: excerpt\nbook_id: loose'),
  };
  const locations = new Map([['stored', '甲/资料/调研.pdf'], ['loose', '待整理/散页.pdf'], ['root', '根.pdf']]);

  it('原文按 rel_path、页面按 rel 落主题；摘录跟原文；替身所在的主题、待整理、根目录、主题页本身都没有 home', async () => {
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
      readFile: async rel => files[rel as keyof typeof files],
    }, { bookLocations: locations });
    const graph = buildRelationMap(index, [{ id: 'stored', title: '调研' }, { id: 'loose', title: '散页' }, { id: 'root', title: '根' }]);
    const home = (nodeId: string) => graph.nodes.find(node => node.id === nodeId)?.home;
    expect(home('book:stored')).toBe(id('甲/主题.md'));
    expect(home(id('甲/笔记.md'))).toBe(id('甲/主题.md'));
    expect(home(id('待整理/调研 摘录.md'))).toBe(id('甲/主题.md'));
    for (const nodeId of ['book:loose', 'book:root', id('待整理/散稿.md'), id('待整理/无主 摘录.md'), id('甲/主题.md'), id('乙/主题.md')]) {
      expect(home(nodeId), nodeId).toBeUndefined();
    }
  });

  it('摘录的原文没有 home 时按摘录自己的位置；老布局的页面与原文都没有 home', async () => {
    const legacy = {
      'questions/主题.md': page('book_ids: [book1]'),
      'excerpts/书一摘录.md': page('book_id: book1'),
    };
    const graph = await build(legacy, [{ id: 'book1', title: '书一' }]);
    expect(graph.nodes.every(node => node.home === undefined)).toBe(true);

    const index = await buildWikiIndex({
      listTree: async () => ['甲/主题.md', '甲/散页 摘录.md'].map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
      readFile: async rel => (rel === '甲/主题.md' ? page('status: 未解答') : page('type: excerpt\nbook_id: elsewhere')),
    }, { bookLocations: new Map([['elsewhere', '待整理/散页.pdf']]) });
    const mixed = buildRelationMap(index, [{ id: 'elsewhere', title: '散页' }]);
    expect(mixed.nodes.find(node => node.id === 'book:elsewhere')?.home).toBeUndefined();
    expect(mixed.nodes.find(node => node.id === id('甲/散页 摘录.md'))?.home).toBe(id('甲/主题.md'));
  });
});
