// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mapPlacement, regionAssignment, strayMembers, topicMembers } from '../topicRegions';
import type { RelationMap, RelationMapRelation } from '../relationMapTypes';

/** 第三项是 home（文件实际存放的主题）；主题节点带 page.rel，新老布局按它分 */
const node = (id: string, type: string, home?: string) => ({
  id, type, title: id, summary: '', available: true, outputCitations: 0,
  ...(type === 'question' ? { page: { rel: id.slice('page:'.length) } } : {}), ...(home ? { home } : {}),
});
const graph = (nodes: Array<[string, string, string?]>, relations: RelationMapRelation[]): RelationMap => ({
  nodes: nodes.map(([id, type, home]) => node(id, type, home)),
  edges: relations.map((r, i) => ({ id: String(i), source: r.source, target: r.target, relations: [r] })),
} as unknown as RelationMap);

const A = 'page:A/主题.md';
const B = 'page:B/主题.md';
const nodes: Array<[string, string, string?]> = [[A, 'question'], [B, 'question'], ['book:x', 'book', A], ['page:A/x 摘录.md', 'excerpt', A]];
const stored = { source: A, target: 'book:x', kind: 'includes' as const };
const excerpt = { source: 'page:A/x 摘录.md', target: 'book:x', kind: 'book' as const };

describe('地图上被替身引用的文件', () => {
  const g = graph(nodes, [stored, { source: B, target: 'book:x', kind: 'includes', reference: true }, excerpt]);

  it('摆在存放它的主题里，摘录跟着走', () => {
    expect(regionAssignment(g).get('book:x')).toBe(A);
    expect(regionAssignment(g).get('page:A/x 摘录.md')).toBe(A);
    expect(mapPlacement(g).get('book:x')).toEqual({ kind: 'member', topic: A });
  });

  it('引用它的主题的列表里仍然有它', () => {
    expect(topicMembers(g).get(B)?.has('book:x')).toBe(true);
  });

  it('没有 home 时新布局主题的收录线不算归属：进未归类', () => {
    const loose = graph([[A, 'question'], [B, 'question'], ['book:x', 'book']], [stored]);
    expect(regionAssignment(loose).has('book:x')).toBe(false);
    expect(mapPlacement(loose).get('book:x')).toEqual({ kind: 'unclassified' });
  });

  it('真的同时收进两个老布局主题的老数据：不再停在区域之间，进未归类', () => {
    const LA = 'page:questions/A.md', LB = 'page:questions/B.md';
    const both = graph([[LA, 'question'], [LB, 'question'], ['book:x', 'book']], [
      { source: LA, target: 'book:x', kind: 'includes' }, { source: LB, target: 'book:x', kind: 'includes' },
    ]);
    expect(regionAssignment(both).has('book:x')).toBe(false);
    expect(mapPlacement(both).get('book:x')).toEqual({ kind: 'unclassified' });
  });
});

describe('strayMembers', () => {
  const member = (id: string, cluster = 'T') => ({ id, cluster });
  const p = (x: number, y: number) => ({ x, y });

  it('认出把主题框撑大的那个节点（实际数据：4 个挨着，1 个离开约 1300）', () => {
    const nodes = ['a', 'b', 'c', 'd', 'far'].map(id => member(id));
    expect(strayMembers(nodes, { a: p(949, 2504), b: p(834, 2524), c: p(798, 2412), d: p(849, 2640), far: p(1841, 1690) })).toEqual(['far']);
  });

  it('成员本来就铺得开时不算跑丢', () => {
    const nodes = ['a', 'b', 'c', 'd'].map(id => member(id));
    expect(strayMembers(nodes, { a: p(174, 168), b: p(700, 66), c: p(347, 145), d: p(68, 218) })).toEqual([]);
    expect(strayMembers(nodes, { a: p(0, 0), b: p(800, 0), c: p(1600, 0), d: p(2400, 0) })).toEqual([]);
  });

  it('两个成员隔得太远，留 id 靠前的；只有一个成员、没有坐标、不属于主题的都不管', () => {
    expect(strayMembers([member('b'), member('a')], { a: p(0, 0), b: p(2000, 0) })).toEqual(['b']);
    expect(strayMembers([member('a')], { a: p(5000, 5000) })).toEqual([]);
    expect(strayMembers([member('a'), member('b')], { a: p(0, 0) })).toEqual([]);
    expect(strayMembers([{ id: 'a' }, { id: 'b' }], { a: p(0, 0), b: p(5000, 0) })).toEqual([]);
  });

  it('不同主题分开算', () => {
    expect(strayMembers([member('a', 'T1'), member('b', 'T2')], { a: p(0, 0), b: p(5000, 0) })).toEqual([]);
  });
});
