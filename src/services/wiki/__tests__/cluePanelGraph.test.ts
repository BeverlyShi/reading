import { describe, it, expect } from 'vitest';
import {
  buildClueGraph,
  citedRels,
  CLUE_PER_NODE,
  focusList,
  neighborsOf,
  NODE_H,
  PAD,
  ROW,
  type ClueGraph,
} from '../cluePanelGraph';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '../wikiIndex';
import type { WikiEntry } from '../wikiService';

/** 内存 ports：喂一张 rel → 文件内容的表，不碰 Tauri */
function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

const OUT = '输出/文章.md';
const CORE = 'concepts/核心概念.md';
const SIDE = 'concepts/配角概念.md';
const CONFLICT = 'concepts/对立概念.md';

const FILES: Record<string, string> = {
  [OUT]: '开头引用 [[核心概念]]、[[配角概念]]，又提了一次 [[核心概念]]，还有 [[没这页]] 与 [[文章]] 自己。',
  [CORE]: page([
    'relations:',
    '  conflicts_with:',
    '    - 对立概念',
    '  depends_on:',
    '    - 前置概念',
    '  related:',
    '    - 邻近概念',
  ].join('\n'), '牵出 [[实体甲]]。'),
  [SIDE]: page(''),
  [CONFLICT]: page([
    'relations:',
    '  related:',
    '    - 远方概念',
  ].join('\n')),
  'concepts/前置概念.md': page(''),
  'concepts/邻近概念.md': page(''),
  'concepts/远方概念.md': page(''),
  'entities/实体甲.md': page(''),
};

const build = (files: Record<string, string> = FILES) => buildWikiIndex(memoryPorts(files));

const titles = (nodes: Array<{ page: { title: string } }>) => nodes.map(n => n.page.title);

const nodeOf = (graph: ClueGraph, title: string) =>
  graph.nodes.find(n => n.page.title === title)!;

describe('citedRels', () => {
  it('正文链接去重、去自身、悬空的不算', async () => {
    const index = await build();
    expect(citedRels(index, OUT)).toEqual([CORE, SIDE]);
  });

  it('页面不在索引里就没有引用', async () => {
    const index = await build();
    expect(citedRels(index, '输出/还没建的.md')).toEqual([]);
  });
});

describe('neighborsOf', () => {
  it('按关系强弱排，冲突在最前', async () => {
    const index = await build();
    const neighbors = neighborsOf(index, CORE);
    expect(titles(neighbors).slice(0, 3)).toEqual(['对立概念', '前置概念', '邻近概念']);
    expect(neighbors[0].kind).toBe('conflict');
  });

  it('exclude 的那一页不算邻居', async () => {
    const index = await build();
    // 输出引用了核心概念，所以核心概念的邻居里本来有这篇输出
    expect(titles(neighborsOf(index, CORE))).toContain('文章');
    expect(titles(neighborsOf(index, CORE, CLUE_PER_NODE, OUT))).not.toContain('文章');
  });

  it('超过 perNode 就截断，留最强的几个', async () => {
    const index = await build();
    const neighbors = neighborsOf(index, CORE, 2);
    expect(titles(neighbors)).toEqual(['对立概念', '前置概念']);
  });
});

describe('buildClueGraph', () => {
  const state = (focus: string | null, grown: string[] = []) => ({ focus, grown });
  const size = { w: 340 };

  it('焦点在 level 0，它的邻居在 level 1', async () => {
    const index = await build();
    const graph = buildClueGraph(index, citedRels(index, OUT), state(CORE), size, OUT);
    expect(nodeOf(graph, '核心概念').level).toBe(0);
    expect(nodeOf(graph, '核心概念').focused).toBe(true);
    expect(nodeOf(graph, '对立概念').level).toBe(1);
    expect(nodeOf(graph, '邻近概念').level).toBe(1);
    // 还没长开的候选不是 expanded，也没被引用过
    expect(nodeOf(graph, '对立概念').expanded).toBe(false);
    expect(nodeOf(graph, '对立概念').cited).toBe(false);
  });

  it('没给焦点就取第一个已引用页', async () => {
    const index = await build();
    const graph = buildClueGraph(index, citedRels(index, OUT), state(null), size, OUT);
    expect(nodeOf(graph, '核心概念').focused).toBe(true);
  });

  it('点开的候选再长一列，同一页只出现一次', async () => {
    const index = await build();
    const graph = buildClueGraph(index, citedRels(index, OUT), state(CORE, [CONFLICT]), size, OUT);
    expect(nodeOf(graph, '对立概念').expanded).toBe(true);
    expect(nodeOf(graph, '远方概念').level).toBe(2);
    // 对立概念的邻居里也有核心概念，但它已经在 level 0 占过位了
    expect(graph.nodes.filter(n => n.page.title === '核心概念')).toHaveLength(1);
  });

  it('生长路径上的边打 onPath，旁支不打', async () => {
    const index = await build();
    const graph = buildClueGraph(index, citedRels(index, OUT), state(CORE, [CONFLICT]), size, OUT);
    const edge = (to: string) => graph.edges.find(e => e.to === nodeOf(graph, to).page.rel)!;
    expect(edge('对立概念').onPath).toBe(true);
    expect(edge('对立概念').kind).toBe('conflict');
    expect(edge('远方概念').onPath).toBe(false);
    expect(edge('邻近概念').onPath).toBe(false);
  });

  it('同一列的节点上下不重叠，高度盖得住最低的那个', async () => {
    const index = await build();
    const graph = buildClueGraph(index, citedRels(index, OUT), state(CORE, [CONFLICT]), size, OUT);
    for (const level of [1, 2]) {
      const ys = graph.nodes.filter(n => n.level === level).map(n => n.y).sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i += 1) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(ROW);
    }
    expect(Math.min(...graph.nodes.map(n => n.y))).toBe(PAD);
    expect(graph.height).toBe(Math.max(...graph.nodes.map(n => n.y)) + NODE_H + PAD);
    // 列越靠右 x 越大
    expect(nodeOf(graph, '远方概念').x).toBeGreaterThan(nodeOf(graph, '对立概念').x);
  });

  it('正在写的这篇输出不出现在图里', async () => {
    const index = await build();
    const graph = buildClueGraph(index, citedRels(index, OUT), state(CORE), size, OUT);
    expect(graph.nodes.map(n => n.page.rel)).not.toContain(OUT);
  });

  it('一页都还没引用：空图', async () => {
    const index = await build();
    const graph = buildClueGraph(index, [], state(null), size, OUT);
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
  });
});

describe('focusList', () => {
  it('冲突排最前，已引用的标出来', async () => {
    const index = await build();
    const cited = new Set(citedRels(index, OUT));
    const list = focusList(index, CORE, cited, OUT);
    expect(list[0].page.title).toBe('对立概念');
    expect(list[0].kind).toBe('conflict');
    expect(list.every(item => item.cited === cited.has(item.page.rel))).toBe(true);
    // 不截断：核心概念的邻居一个不少
    expect(list.length).toBe(neighborsOf(index, CORE, Infinity, OUT).length);
    // 正在写的这篇输出不算线索
    expect(list.map(item => item.page.rel)).not.toContain(OUT);
  });

  it('没有焦点就是空列表', async () => {
    const index: WikiIndex = await build();
    expect(focusList(index, null, new Set(), OUT)).toEqual([]);
  });
});
