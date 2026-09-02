import { describe, it, expect } from 'vitest';
import {
  buildStarGraph,
  citedRels,
  clipTitle,
  neighborsOf,
  parseCitedBlocks,
  recallData,
  CLUE_PER_NODE,
  EDGE_PAD,
  RING1_MAX,
  RING1_R,
  RING2_MAX,
  RING2_SPAN,
  STAR_H,
  STAR_KIND_LABEL,
  type StarGraph,
} from '../cluePanelGraph';
import { RELATION_KINDS } from '../localGraph';
import { buildNameIndex } from '../pageView';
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
    '    - 配角概念',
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

/** 引用 n 页的输出 + 那 n 页本身：铺满内圈用 */
function wideFiles(n: number): Record<string, string> {
  const files: Record<string, string> = {
    [OUT]: Array.from({ length: n }, (_, i) => `[[素材${i}]]`).join('、'),
  };
  for (let i = 0; i < n; i += 1) files[`concepts/素材${i}.md`] = page('');
  return files;
}

const build = (files: Record<string, string> = FILES) => buildWikiIndex(memoryPorts(files));

const titles = (nodes: Array<{ page: { title: string } }>) => nodes.map(n => n.page.title);

const nodeOf = (graph: StarGraph, title: string) =>
  graph.nodes.find(n => n.page.title === title && n.overflow === undefined)!;

const ringTitles = (graph: StarGraph, ring: 0 | 1 | 2) =>
  titles(graph.nodes.filter(n => n.ring === ring && n.overflow === undefined));

const SIZE = { w: 300, h: STAR_H };
const state = (stack: string[], active: string | null = null, sel: string | null = null) =>
  ({ stack, active, sel });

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
    expect(titles(neighborsOf(index, CORE, 2))).toEqual(['对立概念', '前置概念']);
  });
});

describe('buildStarGraph 根态', () => {
  it('圆心是本篇，内圈是已引用的那些页', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT]), SIZE);
    expect(ringTitles(graph, 0)).toEqual(['文章']);
    expect(ringTitles(graph, 1)).toEqual(['核心概念', '配角概念']);
    expect(nodeOf(graph, '核心概念').cited).toBe(true);
    expect(nodeOf(graph, '核心概念').kind).toBe('link');
    // 内圈才有标签，外圈只是点
    expect(nodeOf(graph, '核心概念').label).toBe('核心概念');
  });

  it('内圈均分一整圈，坐标落在半径上', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT]), SIZE);
    const angles = graph.nodes.filter(n => n.ring === 1).map(n => n.angle);
    expect(angles).toEqual([0, 180]);
    const first = nodeOf(graph, '核心概念');
    expect(first.x).toBeCloseTo(SIZE.w / 2 + RING1_R);
    expect(first.y).toBeCloseTo(STAR_H / 2);
  });

  it('每个内圈节点都从圆心牵一条边，走过的那条打光晕', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT], CORE, CORE), SIZE);
    expect(graph.edges.filter(e => e.from === OUT)).toHaveLength(2);
    expect(graph.edges.find(e => e.to === CORE)!.halo).toBe(true);
    expect(graph.edges.find(e => e.to === SIDE)!.halo).toBe(false);
  });

  it('内圈超过上限：最后一位换成「+N」，其余进溢出列表', async () => {
    const index = await build(wideFiles(11));
    const graph = buildStarGraph(index, OUT, state([OUT]), SIZE);
    const ring1 = graph.nodes.filter(n => n.ring === 1);
    expect(ring1).toHaveLength(RING1_MAX);
    expect(ring1.filter(n => n.overflow === undefined)).toHaveLength(RING1_MAX - 1);
    expect(ring1[ring1.length - 1].overflow).toBe(11 - (RING1_MAX - 1));
    expect(graph.overflowRing1.map(p => p.title)).toEqual(['素材7', '素材8', '素材9', '素材10']);
  });

  it('没有 active 就没有外圈', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT]), SIZE);
    expect(graph.nodes.filter(n => n.ring === 2)).toEqual([]);
  });
});

describe('buildStarGraph 外圈', () => {
  it('只长 active 那一位的邻居，本篇不算', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT], CORE, CORE), SIZE);
    // 配角概念既在内圈（本篇引过）又在外圈（核心概念的邻居）：同一页两处出现是对的，
    // 它确实同时是这两层关系
    expect(ringTitles(graph, 2).sort()).toEqual(['对立概念', '实体甲', '前置概念', '邻近概念', '配角概念'].sort());
    // 本篇只当圆心，不当任何人的线索
    expect(graph.nodes.filter(n => n.ring !== 0 && n.page.rel === OUT)).toHaveLength(0);
    expect(nodeOf(graph, '对立概念').conflict).toBe(true);
    expect(nodeOf(graph, '对立概念').label).toBeNull();
  });

  it('铺在 active 角度两侧的扇形里', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT], CORE, CORE), SIZE);
    const base = nodeOf(graph, '核心概念').angle;
    for (const n of graph.nodes.filter(n => n.ring === 2)) {
      expect(Math.abs(n.angle - base)).toBeLessThanOrEqual(RING2_SPAN / 2 + 1e-9);
    }
  });

  it('只有一个邻居时正对 active', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT], SIDE, SIDE), SIZE);
    // 配角概念只被核心概念 related 到，一跳外只剩它一个
    expect(ringTitles(graph, 2)).toEqual(['核心概念']);
    const active = graph.nodes.find(n => n.ring === 1 && n.page.rel === SIDE)!;
    expect(graph.nodes.find(n => n.ring === 2)!.angle).toBe(active.angle);
  });

  it('外圈超过上限同样折成「+N」', async () => {
    const files = wideFiles(2);
    files['concepts/素材0.md'] = page([
      'relations:',
      '  related:',
      ...Array.from({ length: 8 }, (_, i) => `    - 邻居${i}`),
    ].join('\n'));
    for (let i = 0; i < 8; i += 1) files[`concepts/邻居${i}.md`] = page('');
    const index = await build(files);
    const graph = buildStarGraph(index, OUT, state([OUT], 'concepts/素材0.md'), SIZE);
    const ring2 = graph.nodes.filter(n => n.ring === 2);
    expect(ring2).toHaveLength(RING2_MAX);
    expect(ring2[ring2.length - 1].overflow).toBe(8 - (RING2_MAX - 1));
    expect(graph.overflowRing2).toHaveLength(8 - (RING2_MAX - 1));
  });

  it('active → sel 那条边打光晕', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT], CORE, CONFLICT), SIZE);
    const halos = graph.edges.filter(e => e.halo);
    expect(halos.map(e => `${e.from}->${e.to}`)).toEqual([`${OUT}->${CORE}`, `${CORE}->${CONFLICT}`]);
  });
});

describe('buildStarGraph 下钻', () => {
  it('圆心换人，内圈是它的邻居，已引用的标出来', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT, CORE]), SIZE);
    expect(ringTitles(graph, 0)).toEqual(['核心概念']);
    expect(ringTitles(graph, 1)).toContain('配角概念');
    expect(nodeOf(graph, '配角概念').cited).toBe(true);
    expect(nodeOf(graph, '对立概念').cited).toBe(false);
    expect(nodeOf(graph, '对立概念').kind).toBe('conflict');
  });

  it('本篇与栈上走过的页不再出现', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT, CORE, CONFLICT]), SIZE);
    const rels = graph.nodes.filter(n => n.ring !== 0).map(n => n.page.rel);
    expect(rels).not.toContain(OUT);
    expect(rels).not.toContain(CORE);
    expect(rels).not.toContain(CONFLICT);
    expect(titles(graph.nodes.filter(n => n.ring === 1))).toEqual(['远方概念']);
  });

  it('圆心页不在索引里就是一张空图', async () => {
    const index = await build();
    expect(buildStarGraph(index, OUT, state(['输出/没这篇.md']), SIZE).nodes).toEqual([]);
  });
});

describe('buildStarGraph 坐标', () => {
  it('节点一个都不出界', async () => {
    const index = await build();
    const graph = buildStarGraph(index, OUT, state([OUT], CORE, CORE), { w: 200, h: STAR_H });
    for (const n of graph.nodes.filter(n => n.ring !== 0)) {
      expect(n.x).toBeGreaterThanOrEqual(EDGE_PAD);
      expect(n.x).toBeLessThanOrEqual(200 - EDGE_PAD);
      expect(n.y).toBeGreaterThanOrEqual(EDGE_PAD);
      expect(n.y).toBeLessThanOrEqual(STAR_H - EDGE_PAD);
    }
  });
});

describe('recallData', () => {
  it('引没引、几个邻居、引的是哪一段', async () => {
    const index = await build();
    const blocks = new Map([[CORE, ['k3f9a2']]]);
    const hit = recallData(index, OUT, CORE, blocks)!;
    expect(hit.page.title).toBe('核心概念');
    expect(hit.cited).toBe(true);
    expect(hit.blockId).toBe('k3f9a2');
    expect(titles(hit.neighbors)).not.toContain('文章');

    const cold = recallData(index, OUT, CONFLICT, blocks)!;
    expect(cold.cited).toBe(false);
    expect(cold.blockId).toBeNull();
  });

  it('没选中、或页面不在索引里都是 null', async () => {
    const index = await build();
    expect(recallData(index, OUT, null, new Map())).toBeNull();
    expect(recallData(index, OUT, 'concepts/没这页.md', new Map())).toBeNull();
  });
});

describe('parseCitedBlocks', () => {
  it('抽出正文里的出处角标：rel → 块 id，按出现顺序去重', async () => {
    const index = await build();
    const names = buildNameIndex(index);
    const markdown = '先 [[核心概念#^k3f9a2]]，再 [[核心概念#^k3f9a2]]，又 [[核心概念#^ab12cd]]，还有 [[配角概念]] 与 [[没这页#^zz99aa]]。';
    const blocks = parseCitedBlocks(markdown, names);
    expect(blocks.get(CORE)).toEqual(['k3f9a2', 'ab12cd']);
    expect(blocks.has(SIDE)).toBe(false);
    expect(blocks.size).toBe(1);
  });
});

describe('STAR_KIND_LABEL', () => {
  it('五种关系都有中文文案，一个磁盘键名都不露', () => {
    expect(RELATION_KINDS.map(k => STAR_KIND_LABEL[k])).toEqual(['父级', '相关', '依赖', '冲突', '链接']);
    for (const label of Object.values(STAR_KIND_LABEL)) expect(label).toMatch(/^[\u4e00-\u9fa5]+$/);
  });
});

describe('clipTitle', () => {
  it('超长才截，省略号占最后一位', () => {
    expect(clipTitle('流畅性错觉')).toBe('流畅性错觉');
    expect(clipTitle('学习程度判断偏差', 6)).toBe('学习程度判…');
  });
});
