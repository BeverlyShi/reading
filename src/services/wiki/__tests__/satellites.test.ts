import { describe, expect, it } from 'vitest';
import { buildRelationMap } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';
import type { RelationMap, RelationMapNode, RelationMapNodeType } from '../relationMapTypes';
import { labelVisibleAt, satelliteBookOf, satellitePositions } from '../satellites';

const node = (id: string, type: RelationMapNodeType, title = id): RelationMapNode => ({ id, type, title, summary: '', available: true, outputCitations: 0 });
const book = (source: string, target: string) => ({ id: `${source}>${target}`, source, target, conflict: false, relations: [{ source, target, kind: 'book' as const }] });

/** 一本书挂 n 个摘录 + 1 个内容总结；摘录标题倒序给出，用来检查按标题排序 */
function withExcerpts(n: number): RelationMap {
  const excerpts = Array.from({ length: n }, (_, i) => node(`page:excerpts/${i}.md`, 'excerpt', `摘录${String(n - i).padStart(2, '0')}`));
  return {
    nodes: [node('book:b', 'book'), ...excerpts, node('page:sources/s.md', 'source', '总结')],
    edges: [...excerpts.map(e => book(e.id, 'book:b')), book('page:sources/s.md', 'book:b')],
  };
}

const offsetOf = (graph: RelationMap, id: string) => {
  const p = satellitePositions(graph, { 'book:b': { x: 100, y: 200 } })[id];
  // 正左方 atan2 可能给 180，统一写成 -180
  const angle = Math.round(Math.atan2(p.y - 200, p.x - 100) * 180 / Math.PI);
  return { angle: angle === 180 ? -180 : angle, radius: Math.round(Math.hypot(p.x - 100, p.y - 200) * 1000) / 1000 };
};

describe('satelliteBookOf', () => {
  it('内容总结与摘录按 book 关系挂到原文；概念、没有原文的总结、只在正文链接书的都不算', async () => {
    const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
    const files: Record<string, string> = {
      'sources/有书.md': page('book_id: b1'),
      'sources/无书.md': page(),
      'excerpts/摘.md': page('book_id: b1'),
      'concepts/概念.md': page('book_ids: [b1]'),
      'sources/只链接.md': page('', '[[book:b1]]'),
    };
    const graph = buildRelationMap(await buildWikiIndex({
      listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
      readFile: async rel => files[rel] ?? '',
    }), [{ id: 'b1', title: '书一' }]);
    expect([...satelliteBookOf(graph)].sort()).toEqual([
      ['page:excerpts/摘.md', 'book:b1'],
      ['page:sources/有书.md', 'book:b1'],
    ]);
  });
});

describe('satellitePositions', () => {
  it('内容总结占第一个槽位，摘录按标题排序在后；角度顺时针、半径 20', () => {
    const graph = withExcerpts(3);
    expect(offsetOf(graph, 'page:sources/s.md')).toEqual({ angle: -60, radius: 20 });
    // 标题 摘录03/02/01 分别是 0/1/2 号：按标题排 01(2) → 02(1) → 03(0)
    expect(offsetOf(graph, 'page:excerpts/2.md')).toEqual({ angle: -20, radius: 20 });
    expect(offsetOf(graph, 'page:excerpts/1.md')).toEqual({ angle: 20, radius: 20 });
    expect(offsetOf(graph, 'page:excerpts/0.md')).toEqual({ angle: -100, radius: 20 });
  });

  it('八个槽位依次排开，第 9 个起半径 34、角度同序循环', () => {
    const graph = withExcerpts(10);
    const positions = satellitePositions(graph, { 'book:b': { x: 100, y: 200 } });
    const ordered = Object.keys(positions).map(id => ({ id, ...offsetOf(graph, id) })).sort((a, b) => a.radius - b.radius);
    expect(ordered).toHaveLength(11);
    const inner = ordered.filter(item => item.radius === 20).map(item => item.angle);
    expect(inner.sort((a, b) => a - b)).toEqual([-180, -140, -100, -60, -20, 20, 60, 100]);
    expect(offsetOf(graph, 'page:sources/s.md')).toEqual({ angle: -60, radius: 20 });
    // 第 9、10、11 个：摘录08、09、10 → 序号 2、1、0
    expect(offsetOf(graph, 'page:excerpts/2.md')).toEqual({ angle: -60, radius: 34 });
    expect(offsetOf(graph, 'page:excerpts/1.md')).toEqual({ angle: -20, radius: 34 });
    expect(offsetOf(graph, 'page:excerpts/0.md')).toEqual({ angle: 20, radius: 34 });
  });

  it('原文没有坐标时卫星也没有坐标；结果只含卫星', () => {
    const graph = withExcerpts(1);
    expect(satellitePositions(graph, {})).toEqual({});
    expect(Object.keys(satellitePositions(graph, { 'book:b': { x: 0, y: 0 }, 'page:other': { x: 9, y: 9 } })).sort()).toEqual(['page:excerpts/0.md', 'page:sources/s.md']);
  });
});

describe('labelVisibleAt', () => {
  it('原文始终出字，主题总结 ≥0.75，概念 / 实体 / 摘录默认不出字，卫星 ≥1.3', () => {
    expect(labelVisibleAt('book', 0.15, false)).toBe(true);
    expect(labelVisibleAt('output', 0.74, false)).toBe(false);
    expect(labelVisibleAt('output', 0.75, false)).toBe(true);
    for (const type of ['concept', 'entity', 'excerpt'] as const) {
      expect(labelVisibleAt(type, 0.8, false)).toBe(false);
      expect(labelVisibleAt(type, 3, false)).toBe(false);
    }
    for (const type of ['source', 'excerpt'] as const) {
      expect(labelVisibleAt(type, 1.29, true)).toBe(false);
      expect(labelVisibleAt(type, 1.3, true)).toBe(true);
    }
  });
});
