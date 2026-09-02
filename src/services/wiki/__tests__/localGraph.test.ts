import { describe, it, expect } from 'vitest';
import { buildLocalGraph, GRAPH_MAX_PER_SIDE } from '../localGraph';
import { buildWikiIndex, type WikiIndexPorts } from '../wikiIndex';
import type { WikiEntry } from '../wikiService';

/** 内存 ports：喂一张 rel → 文件内容的表，不碰 Tauri */
function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

const build = (files: Record<string, string>) => buildWikiIndex(memoryPorts(files));

const titles = (nodes: Array<{ page: { title: string } }>) => nodes.map(n => n.page.title);
const kindOf = (nodes: Array<{ page: { title: string }; kind: string }>, title: string) =>
  nodes.find(n => n.page.title === title)?.kind ?? null;

describe('buildLocalGraph · 方向归类', () => {
  it('parent 归入链、children 与其余关系归出链', async () => {
    const index = await build({
      'questions/中心.md': page([
        'relations:',
        '  parent:',
        '    - 上级',
        '  children:',
        '    - 下级',
        '  related:',
        '    - 平行',
        '  depends_on:',
        '    - 前置',
        '  conflicts_with:',
        '    - 对立',
      ].join('\n')),
      'questions/上级.md': page(''),
      'questions/下级.md': page(''),
      'questions/平行.md': page(''),
      'questions/前置.md': page(''),
      'questions/对立.md': page(''),
    });
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(titles(graph.incoming)).toEqual(['上级']);
    expect(titles(graph.outgoing).sort()).toEqual(['下级', '前置', '对立', '平行'].sort());
    expect(kindOf(graph.outgoing, '下级')).toBe('parent');
    expect(kindOf(graph.outgoing, '平行')).toBe('related');
    expect(kindOf(graph.outgoing, '前置')).toBe('depends');
    expect(kindOf(graph.outgoing, '对立')).toBe('conflict');
  });

  it('正文链接归出链，悬空链接不进图', async () => {
    const index = await build({
      'questions/中心.md': page('', '正文提到 [[概念A]] 与 [[压根没有的页]]。'),
      'concepts/概念A.md': page(''),
    });
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(titles(graph.outgoing)).toEqual(['概念A']);
    expect(kindOf(graph.outgoing, '概念A')).toBe('link');
    expect(graph.incoming).toEqual([]);
  });

  it('backlinks 归入链，类型靠反查对方页确定', async () => {
    const index = await build({
      'questions/中心.md': page(''),
      'questions/引用甲.md': page('relations:\n  children:\n    - 中心'),
      'questions/引用乙.md': page('relations:\n  depends_on:\n    - 中心'),
      'sources/引用丙.md': page('', '素材里提到 [[中心]]。'),
    });
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(titles(graph.incoming).sort()).toEqual(['引用丙', '引用乙', '引用甲'].sort());
    expect(kindOf(graph.incoming, '引用甲')).toBe('parent');
    expect(kindOf(graph.incoming, '引用乙')).toBe('depends');
    expect(kindOf(graph.incoming, '引用丙')).toBe('link');
    expect(graph.outgoing).toEqual([]);
  });

  it('两侧都出现的邻居只留入链一份', async () => {
    const index = await build({
      'questions/中心.md': page('relations:\n  parent:\n    - 上级', '正文也链了 [[上级]]。'),
      'questions/上级.md': page(''),
    });
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(titles(graph.incoming)).toEqual(['上级']);
    expect(graph.outgoing).toEqual([]);
  });
});

describe('buildLocalGraph · 关系强弱', () => {
  it('多重关系取最强的一种（冲突 > 父子 > depends > related > 正文链接）', async () => {
    const index = await build({
      'questions/中心.md': page([
        'relations:',
        '  children:',
        '    - 邻居',
        '  related:',
        '    - 邻居',
        '  conflicts_with:',
        '    - 邻居',
      ].join('\n'), '正文也链了 [[邻居]]。'),
      'questions/邻居.md': page(''),
    });
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(titles(graph.outgoing)).toEqual(['邻居']);
    expect(kindOf(graph.outgoing, '邻居')).toBe('conflict');
  });

  it('入链的多重关系同样取最强', async () => {
    const index = await build({
      'questions/中心.md': page(''),
      'questions/引用甲.md': page('relations:\n  related:\n    - 中心\n  conflicts_with:\n    - 中心', '还链了 [[中心]]。'),
    });
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(kindOf(graph.incoming, '引用甲')).toBe('conflict');
  });
});

describe('buildLocalGraph · 不分视角', () => {
  const FILES: Record<string, string> = {
    'questions/中心.md': page('relations:\n  parent:\n    - 上级问题\n  related:\n    - 平行问题',
      '正文引了 [[某本书]]、[[概念A]] 与 [[实体乙]]。'),
    'questions/上级问题.md': page(''),
    'questions/平行问题.md': page(''),
    'sources/某本书.md': page(''),
    'sources/另一本书.md': page('', '这本书答了 [[中心]]。'),
    'concepts/概念A.md': page(''),
    'entities/实体乙.md': page(''),
  };

  it('问题页画全部四种类型的邻居', async () => {
    const index = await build(FILES);
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(titles(graph.incoming).sort()).toEqual(['上级问题', '另一本书']);
    expect(titles(graph.outgoing).sort()).toEqual(['平行问题', '实体乙', '概念A', '某本书'].sort());
  });

  it('来源页同样画全部邻居', async () => {
    const index = await build(FILES);
    const graph = buildLocalGraph(index, 'sources/另一本书.md');
    expect(titles(graph.outgoing)).toEqual(['中心']);
  });
});

describe('buildLocalGraph · 截断与空图', () => {
  it('单侧超 12 个的部分折进 hidden', async () => {
    const files: Record<string, string> = {
      'questions/中心.md': page(''),
    };
    const names: string[] = [];
    for (let i = 0; i < 15; i++) {
      const title = `引用${String(i).padStart(2, '0')}`;
      names.push(title);
      files[`questions/${title}.md`] = page('', '链到 [[中心]]。');
    }
    const index = await build(files);
    const graph = buildLocalGraph(index, 'questions/中心.md');
    expect(graph.incoming).toHaveLength(GRAPH_MAX_PER_SIDE);
    expect(graph.hiddenIn).toHaveLength(3);
    expect([...titles(graph.incoming), ...titles(graph.hiddenIn)].sort()).toEqual(names.sort());
  });

  it('孤立页面返回空图', async () => {
    const index = await build({ 'questions/孤儿.md': page(''), 'questions/别人.md': page('') });
    const graph = buildLocalGraph(index, 'questions/孤儿.md');
    expect(graph).toEqual({ incoming: [], outgoing: [], hiddenIn: [], hiddenOut: [] });
  });

  it('索引里没有的页面返回空图，不报错', async () => {
    const index = await build({ 'questions/孤儿.md': page('') });
    expect(buildLocalGraph(index, 'CLAUDE.md').outgoing).toEqual([]);
  });
});

describe('buildLocalGraph · 输出页', () => {
  const FILES = {
    'concepts/折现率.md': page(''),
    '输出/一篇文章.md': '正文引了 [[折现率]]。\n',
  };

  it('被输出引用的概念页：入链侧出现那篇输出，kind 是正文链接', async () => {
    const index = await build(FILES);
    const graph = buildLocalGraph(index, 'concepts/折现率.md');
    expect(titles(graph.incoming)).toEqual(['一篇文章']);
    expect(kindOf(graph.incoming, '一篇文章')).toBe('link');
  });

  it('以输出页为中心：正文链到的页面全在出链侧', async () => {
    const index = await build(FILES);
    const graph = buildLocalGraph(index, '输出/一篇文章.md');
    expect(titles(graph.outgoing)).toEqual(['折现率']);
  });
});
