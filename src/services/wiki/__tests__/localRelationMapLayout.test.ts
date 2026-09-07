import { describe, expect, it } from 'vitest';
import { layoutLocalRelationMap } from '../localRelationMapLayout';
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, GRAPH_NODE_GAP } from '../graphNodeMetrics';
import type { RelationMap, RelationMapNode } from '../relationMapTypes';

const centerId = 'page:questions/center.md';
const makeNode = (id: string): RelationMapNode => ({ id, type: 'concept', title: id, summary: '', available: true, outputCitations: 0 });
function star(count: number): RelationMap {
  const nodes = [makeNode(centerId), ...Array.from({ length: count }, (_, i) => makeNode(`page:concepts/${String(i).padStart(2, '0')}.md`))];
  return { nodes, edges: nodes.slice(1).map(node => ({ id: node.id, source: centerId, target: node.id, conflict: false, relations: [{ source: centerId, target: node.id, kind: 'link' as const }] })) };
}

describe('localRelationMapLayout', () => {
  it.each([240, 368, 560])('在 %i px 宽固定高度内，节点标签不越界、不碰撞，省略数准确', width => {
    const layout = layoutLocalRelationMap(star(30), centerId, width);
    expect(layout.positions[centerId]).toEqual({ x: width / 2, y: 165 });
    expect(layout.nodes.length).toBeGreaterThan(1);
    expect(layout.nodes.length).toBeLessThanOrEqual(21);
    expect(layout.hiddenCount).toBe(31 - layout.nodes.length);
    const points = Object.values(layout.positions);
    for (const [i, point] of points.entries()) {
      expect(point.x).toBeGreaterThanOrEqual(GRAPH_NODE_WIDTH / 2);
      expect(point.x).toBeLessThanOrEqual(width - GRAPH_NODE_WIDTH / 2);
      expect(point.y).toBeGreaterThanOrEqual(GRAPH_NODE_HEIGHT / 2);
      expect(point.y).toBeLessThanOrEqual(330 - GRAPH_NODE_HEIGHT / 2);
      for (const other of points.slice(i + 1)) {
        expect(Math.abs(point.x - other.x) >= GRAPH_NODE_WIDTH + GRAPH_NODE_GAP - 0.001 || Math.abs(point.y - other.y) >= GRAPH_NODE_HEIGHT + GRAPH_NODE_GAP - 0.001).toBe(true);
      }
    }
  });

  it('相同中心、数据与尺寸产生相同坐标，不改全图原对象', () => {
    const graph = star(15);
    const original = structuredClone(graph);
    expect(layoutLocalRelationMap(graph, centerId, 368)).toEqual(layoutLocalRelationMap(graph, centerId, 368));
    expect(graph).toEqual(original);
  });

  it('中心固定，即使它不在节点数组首位', () => {
    const graph = star(4);
    graph.nodes.reverse();
    expect(layoutLocalRelationMap(graph, centerId, 368).positions[centerId]).toEqual({ x: 184, y: 165 });
  });

  it('减少容量仍将来源与原书成组保留或省略', () => {
    const graph = star(12);
    for (const [i, node] of graph.nodes.slice(1).entries()) {
      node.type = 'source';
      const book = { ...makeNode(`book:${i}`), type: 'book' as const, bookId: String(i) };
      graph.nodes.push(book);
      graph.edges.push({ id: `book-edge:${i}`, source: node.id, target: book.id, conflict: false, relations: [{ source: node.id, target: book.id, kind: 'book' }] });
    }
    const layout = layoutLocalRelationMap(graph, centerId, 240);
    for (const edge of graph.edges.filter(edge => edge.relations[0].kind === 'book')) {
      expect(layout.nodes.some(node => node.id === edge.source)).toBe(layout.nodes.some(node => node.id === edge.target));
    }
  });
});
