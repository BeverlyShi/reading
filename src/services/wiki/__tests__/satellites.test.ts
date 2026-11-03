// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildRelationMap } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';
import type { RelationMap, RelationMapNode, RelationMapNodeType } from '../relationMapTypes';
import { labelVisibleAt, satelliteBookOf, satellitePositions } from '../satellites';

const node = (id: string, type: RelationMapNodeType, title = id): RelationMapNode => ({ id, type, title, summary: '', available: true, outputCitations: 0 });
const book = (source: string, target: string) => ({ id: `${source}>${target}`, source, target, conflict: false, relations: [{ source, target, kind: 'book' as const }] });

/** 一本书挂 n 个摘录；摘录标题倒序给出，用来检查按标题排序 */
function withExcerpts(n: number): RelationMap {
  const excerpts = Array.from({ length: n }, (_, i) => node(`page:excerpts/${i}.md`, 'excerpt', `摘录${String(n - i).padStart(2, '0')}`));
  return {
    nodes: [node('book:b', 'book'), ...excerpts],
    edges: excerpts.map(e => book(e.id, 'book:b')),
  };
}

describe('satelliteBookOf', () => {
  it('摘录按 book 关系挂到原文；概念、没有原文的摘录、只在正文链接书的总结都不算', async () => {
    const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
    const files: Record<string, string> = {
      'excerpts/无书.md': page(),
      'excerpts/摘.md': page('book_id: b1'),
      'concepts/概念.md': page('book_ids: [b1]'),
      '输出/只链接.md': page('', '[[book:b1]]'),
    };
    const graph = buildRelationMap(await buildWikiIndex({
      listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
      readFile: async rel => files[rel] ?? '',
    }), [{ id: 'b1', title: '书一' }]);
    expect([...satelliteBookOf(graph)].sort()).toEqual([
      ['page:excerpts/摘.md', 'book:b1'],
    ]);
  });
});

describe('satellitePositions', () => {
  it('摘录按标题排序，在原文胶囊正下方一行居中排开：离中心 18、点距 9', () => {
    const graph = withExcerpts(3);
    const p = satellitePositions(graph, { 'book:b': { x: 100, y: 200 } });
    // 标题 摘录03/02/01 分别是 0/1/2 号：按标题排 01(2) → 02(1) → 03(0)
    expect(p['page:excerpts/2.md']).toEqual({ x: 91, y: 218 });
    expect(p['page:excerpts/1.md']).toEqual({ x: 100, y: 218 });
    expect(p['page:excerpts/0.md']).toEqual({ x: 109, y: 218 });
  });

  it('一行最多 8 个，第 9 个起换到下一行、同样居中', () => {
    const graph = withExcerpts(10);
    const positions = satellitePositions(graph, { 'book:b': { x: 100, y: 200 } });
    const ys = Object.values(positions).map(p => p.y);
    expect(ys.filter(y => y === 218)).toHaveLength(8);
    expect(ys.filter(y => y === 227)).toHaveLength(2);
    // 第 9、10 个：摘录09、10 → 序号 1、0，第二行两个居中
    expect(positions['page:excerpts/1.md']).toEqual({ x: 95.5, y: 227 });
    expect(positions['page:excerpts/0.md']).toEqual({ x: 104.5, y: 227 });
  });

  it('原文没有坐标时卫星也没有坐标；结果只含卫星', () => {
    const graph = withExcerpts(1);
    expect(satellitePositions(graph, {})).toEqual({});
    expect(Object.keys(satellitePositions(graph, { 'book:b': { x: 0, y: 0 }, 'page:other': { x: 9, y: 9 } })).sort()).toEqual(['page:excerpts/0.md']);
  });
});

describe('labelVisibleAt', () => {
  it('原文始终出字，主题总结 ≥0.5，概念 / 实体 / 摘录默认不出字，卫星 ≥1.3', () => {
    expect(labelVisibleAt('book', 0.15, false)).toBe(true);
    expect(labelVisibleAt('output', 0.49, false)).toBe(false);
    expect(labelVisibleAt('output', 0.5, false)).toBe(true);
    for (const type of ['concept', 'entity', 'excerpt'] as const) {
      expect(labelVisibleAt(type, 0.8, false)).toBe(false);
      expect(labelVisibleAt(type, 3, false)).toBe(false);
    }
    expect(labelVisibleAt('excerpt', 1.29, true)).toBe(false);
    expect(labelVisibleAt('excerpt', 1.3, true)).toBe(true);
  });
});
