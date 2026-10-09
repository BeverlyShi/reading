import { describe, expect, it } from 'vitest';
import { calculateKnowledgeLayout, type KnowledgeLayoutInput } from '../knowledgeMapLayout';
import type { GraphPositions } from '../relationMapTypes';
import { REGION_GAP, orphanZoneRect, rectsIntersect, topicRegionRect, type RegionRect } from '../topicRegions';

type Node = KnowledgeLayoutInput['nodes'][number];
const node = (id: string, extra: Partial<Node> = {}): Node => ({ id, width: 96, height: 52, ...extra });

/** 按输出坐标、用画图同一个公式算每个主题的区域 */
function rectsOf(input: KnowledgeLayoutInput, result: GraphPositions): Map<string, RegionRect> {
  return new Map(input.clusters.map(c => [c.id, topicRegionRect(
    input.nodes.filter(n => n.cluster === c.id).map(n => result[n.id]),
    result[c.id],
  )]));
}

function expectDisjoint(rects: RegionRect[]) {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      expect(rectsIntersect(rects[i], rects[j], REGION_GAP), `区域 ${i} 与 ${j} 相交或间距不足`).toBe(false);
    }
  }
}

/** 自由节点的格子与区域不相交（含中心点不在区域内） */
const overlaps = (n: Node, p: { x: number; y: number }, r: RegionRect) =>
  rectsIntersect({ x: p.x - n.width / 2, y: p.y - n.height / 2, width: n.width, height: n.height }, r);

function sample(): KnowledgeLayoutInput {
  const nodes = [
    ...['a1', 'a2', 'a3'].map(id => node(id, { cluster: 'A' })),
    ...['b1', 'b2', 'b3', 'b4'].map(id => node(id, { cluster: 'B' })),
    ...['c1', 'c2', 'c3', 'c4', 'c5'].map(id => node(id, { cluster: 'C', width: 28, height: 28 })),
    node('free1'), node('free2', { width: 28, height: 28 }),
    ...['o1', 'o2', 'o3'].map(id => node(id, { orphan: true })),
  ];
  const edges = [
    { source: 'a1', target: 'a2' }, { source: 'a2', target: 'a3' },
    { source: 'b1', target: 'b2' }, { source: 'b3', target: 'b4' },
    { source: 'c1', target: 'c2' }, { source: 'c2', target: 'c3' }, { source: 'c4', target: 'c5' },
    { source: 'A', target: 'a1' }, { source: 'B', target: 'b1' },
    { source: 'a3', target: 'b2' }, { source: 'b4', target: 'C' }, { source: 'A', target: 'B' },
    { source: 'free1', target: 'a1' }, { source: 'free1', target: 'c1' },
    { source: 'free2', target: 'B' }, { source: 'free2', target: 'free1' },
  ];
  return { nodes, clusters: [{ id: 'A' }, { id: 'B' }, { id: 'C' }], edges, positions: {} };
}

describe('整库地图两级布局', () => {
  it('区域两两不相交且留足间距，自由节点在区域外，未归类软区不压区域，主题坐标是区域中心', () => {
    const input = sample();
    const result = calculateKnowledgeLayout(input);
    const rects = rectsOf(input, result);
    expectDisjoint([...rects.values()]);
    for (const [id, rect] of rects) {
      expect(result[id].x).toBeCloseTo(rect.x + rect.width / 2, 6);
      expect(result[id].y).toBeCloseTo(rect.y + rect.height / 2, 6);
    }
    for (const n of input.nodes.filter(n => n.id.startsWith('free'))) {
      for (const rect of rects.values()) expect(overlaps(n, result[n.id], rect)).toBe(false);
    }
    const zone = orphanZoneRect(['o1', 'o2', 'o3'].map(id => result[id]))!;
    for (const rect of rects.values()) expect(rectsIntersect(zone, rect)).toBe(false);
    expect(Object.keys(result).sort()).toEqual([...input.nodes.map(n => n.id), 'A', 'B', 'C'].sort());
  });

  it('空主题也有最小尺寸的区域，且与其他区域不相交', () => {
    const input: KnowledgeLayoutInput = {
      nodes: ['a1', 'a2'].map(id => node(id, { cluster: 'A' })),
      clusters: [{ id: 'A' }, { id: 'E1' }, { id: 'E2' }],
      edges: [{ source: 'E1', target: 'a1' }],
      positions: {},
    };
    const result = calculateKnowledgeLayout(input);
    expect(result.E1).toBeDefined();
    expect(result.E2).toBeDefined();
    expectDisjoint([...rectsOf(input, result).values()]);
  });

  it('空间记忆：老成员簇内相对位置不变，新增主题时老主题的排列顺序不变', () => {
    const first = sample();
    const before = calculateKnowledgeLayout(first);
    const next: KnowledgeLayoutInput = {
      ...first,
      nodes: [...first.nodes, node('a4', { cluster: 'A' }), node('d1', { cluster: 'D' }), node('d2', { cluster: 'D' })],
      clusters: [...first.clusters, { id: 'D' }],
      edges: [...first.edges, { source: 'a4', target: 'a1' }, { source: 'd1', target: 'b1' }],
      positions: before,
    };
    const after = calculateKnowledgeLayout(next);
    const diff = (r: GraphPositions, p: string, q: string) => ({ x: r[p].x - r[q].x, y: r[p].y - r[q].y });
    for (const [p, q] of [['a1', 'a3'], ['b1', 'b4'], ['c2', 'c5']]) {
      expect(diff(after, p, q).x).toBeCloseTo(diff(before, p, q).x, 6);
      expect(diff(after, p, q).y).toBeCloseTo(diff(before, p, q).y, 6);
    }
    const order = (r: GraphPositions, axis: 'x' | 'y') => ['A', 'B', 'C'].sort((p, q) => r[p][axis] - r[q][axis]);
    expect(order(after, 'x')).toEqual(order(before, 'x'));
    expect(order(after, 'y')).toEqual(order(before, 'y'));
    expectDisjoint([...rectsOf(next, after).values()]);

    // 什么都没变就原样返回
    const again = calculateKnowledgeLayout({ ...next, positions: after });
    for (const id of Object.keys(after)) {
      expect(again[id].x).toBeCloseTo(after[id].x, 6);
      expect(again[id].y).toBeCloseTo(after[id].y, 6);
    }
  });

  it('任意数据：300 个节点 / 20 个主题 / 稠密关联，坐标有限、可重复、区域不相交', () => {
    let seed = 42;
    const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const clusters = Array.from({ length: 20 }, (_, i) => ({ id: `t:${i}` }));
    const nodes = Array.from({ length: 300 }, (_, i) => {
      const roll = rand();
      const small = rand() < 0.4;
      return node(`p:${i}`, {
        ...(small ? { width: 28, height: 28 } : {}),
        ...(roll < 0.75 ? { cluster: `t:${Math.floor(rand() * 20)}` } : roll < 0.9 ? {} : { orphan: true }),
      });
    });
    const linkable = [...nodes.filter(n => !n.orphan).map(n => n.id), ...clusters.map(c => c.id)];
    const edges = Array.from({ length: 900 }, () => ({
      source: linkable[Math.floor(rand() * linkable.length)], target: linkable[Math.floor(rand() * linkable.length)],
    }));
    const input: KnowledgeLayoutInput = { nodes, clusters, edges, positions: {} };
    const result = calculateKnowledgeLayout(input);
    expect(Object.keys(result)).toHaveLength(320);
    for (const point of Object.values(result)) expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    expect(calculateKnowledgeLayout(input)).toEqual(result);
    const rects = [...rectsOf(input, result).values()];
    expectDisjoint(rects);
    for (const n of nodes.filter(n => !n.cluster && !n.orphan)) {
      for (const rect of rects) expect(overlaps(n, result[n.id], rect)).toBe(false);
    }
    const zone = orphanZoneRect(nodes.filter(n => n.orphan).map(n => result[n.id]))!;
    for (const rect of rects) expect(rectsIntersect(zone, rect)).toBe(false);
  });

  it('没有节点返回空；悬空边不影响布局', () => {
    expect(calculateKnowledgeLayout({ nodes: [], clusters: [], edges: [], positions: {} })).toEqual({});
    const base: KnowledgeLayoutInput = {
      nodes: [node('a1', { cluster: 'A' }), node('a2', { cluster: 'A' }), node('f'), node('o', { orphan: true })],
      clusters: [{ id: 'A' }],
      edges: [{ source: 'a1', target: 'a2' }, { source: 'f', target: 'a1' }],
      positions: {},
    };
    const dangling = { ...base, edges: [...base.edges, { source: 'a1', target: 'missing' }, { source: 'ghost', target: 'A' }] };
    expect(calculateKnowledgeLayout(dangling)).toEqual(calculateKnowledgeLayout(base));
  });
});
