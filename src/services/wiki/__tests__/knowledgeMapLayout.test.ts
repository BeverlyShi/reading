import { describe, expect, it } from 'vitest';
import { calculateKnowledgeLayout } from '../knowledgeMapLayout';

const node = (id: string) => ({ id, width: 96, height: 40 });

describe('整库地图布局', () => {
  it('新增节点与关系均不移动已保存位置，新节点靠近已有邻居', () => {
    const positions = { a: { x: 500, y: 100 }, b: { x: -600, y: 20 } };
    const result = calculateKnowledgeLayout({ nodes: ['a', 'b', 'c'].map(node), edges: [{ source: 'a', target: 'c' }], positions });
    expect(result.a).toEqual(positions.a);
    expect(result.b).toEqual(positions.b);
    expect(Math.hypot(result.c.x - result.a.x, result.c.y - result.a.y)).toBeLessThan(300);
  });

  it('无邻居的新节点位于旧布局外围，悬空边不影响布局', () => {
    const positions = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } };
    const result = calculateKnowledgeLayout({ nodes: ['a', 'b', 'c'].map(node), edges: [{ source: 'a', target: 'missing' }], positions });
    expect(Math.hypot(result.c.x - 50, result.c.y)).toBeGreaterThan(140);
    expect(result.a).toEqual(positions.a);
  });

  it('300 个节点含密集关联与无邻居节点，坐标有限且可重复', () => {
    const nodes = Array.from({ length: 300 }, (_, i) => node(`p:${i}`));
    const edges = nodes.slice(1, 280).flatMap((n, i) => [
      { source: nodes[i].id, target: n.id },
      { source: nodes[Math.floor(i / 5)].id, target: n.id },
    ]);
    const input = { nodes, edges, positions: {} };
    const result = calculateKnowledgeLayout(input);
    expect(Object.keys(result)).toHaveLength(300);
    for (const point of Object.values(result)) {
      expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    }
    expect(calculateKnowledgeLayout(input)).toEqual(result);
    expect(edges[0].source).toBe('p:0');
  });
});
