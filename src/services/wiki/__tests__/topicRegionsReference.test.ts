// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mapPlacement, regionAssignment, topicMembers } from '../topicRegions';
import type { RelationMap, RelationMapRelation } from '../relationMapTypes';

const node = (id: string, type: string) => ({ id, type, title: id, summary: '', available: true, outputCitations: 0 });
const graph = (nodes: Array<[string, string]>, relations: RelationMapRelation[]): RelationMap => ({
  nodes: nodes.map(([id, type]) => node(id, type)),
  edges: relations.map((r, i) => ({ id: String(i), source: r.source, target: r.target, relations: [r] })),
} as unknown as RelationMap);

const A = 'page:A/主题.md';
const B = 'page:B/主题.md';
const nodes: Array<[string, string]> = [[A, 'question'], [B, 'question'], ['book:x', 'book'], ['page:A/x 摘录.md', 'excerpt']];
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

  it('真的同时收进两个主题的老数据，照旧停在区域之间', () => {
    const both = graph(nodes, [stored, { source: B, target: 'book:x', kind: 'includes' }]);
    expect(regionAssignment(both).has('book:x')).toBe(false);
    expect(mapPlacement(both).get('book:x')).toEqual({ kind: 'between' });
  });
});
