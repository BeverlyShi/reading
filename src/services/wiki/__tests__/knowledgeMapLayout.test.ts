// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GRAPH_NODE_GAP } from '../graphNodeMetrics';
import { COLUMN_GAP, MIN_ROW_WIDTH, ROW_GAP, calculateKnowledgeLayout, type KnowledgeLayoutInput } from '../knowledgeMapLayout';
import type { GraphPoint, GraphPositions } from '../relationMapTypes';
import { REGION_GAP, orphanZoneRect, rectsIntersect, topicRegionRect, type RegionRect, regionAnchor } from '../topicRegions';

type Node = KnowledgeLayoutInput['nodes'][number];
const node = (id: string, extra: Partial<Node> = {}): Node => ({ id, width: 96, height: 52, ...extra });
const members = (cluster: string, count: number, extra: Partial<Node> = {}) =>
  Array.from({ length: count }, (_, i) => node(`${cluster.toLowerCase()}${i + 1}`, { cluster, ...extra }));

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

const boxOf = (n: Node, p: GraphPoint) => ({ x: p.x - n.width / 2, y: p.y - n.height / 2, width: n.width, height: n.height });
/** 自由节点的格子与区域不相交（含中心点不在区域内） */
const overlaps = (n: Node, p: GraphPoint, r: RegionRect) => rectsIntersect(boxOf(n, p), r);

/** 把矩形按顶边分行（顶边相差不到 1 算同一行），行内按 x 排 */
function rowsOf<T extends { x: number; y: number }>(rects: T[]): T[][] {
  const rows: T[][] = [];
  for (const rect of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find(r => Math.abs(r[0].y - rect.y) < 1);
    if (row) row.push(rect);
    else rows.push([rect]);
  }
  rows.forEach(row => row.sort((a, b) => a.x - b.x));
  return rows;
}

/** 主题在流里的阅读顺序：先行后列 */
function readingOrder(input: KnowledgeLayoutInput, result: GraphPositions): string[] {
  const rects = rectsOf(input, result);
  return rowsOf([...rects].map(([id, r]) => ({ id, x: r.x, y: r.y }))).flat().map(r => r.id);
}

/** 自由节点（无主题、非未归类，贴靠主题或有邻居）与「未归类」里的节点（未归类 + 不贴靠也没有邻居的自由节点） */
function split(input: KnowledgeLayoutInput) {
  const linked = new Set(input.edges.filter(e => e.source !== e.target).flatMap(e => [e.source, e.target]));
  const loose = input.nodes.filter(n => !n.cluster);
  const unsorted = (n: Node) => !!n.unclassified || (!n.near && !linked.has(n.id));
  return { free: loose.filter(n => !unsorted(n)), unsorted: loose.filter(unsorted) };
}

/** 节点格子整个落在某条行间沟槽里：最上方、最下方，或相邻两行之间 */
function inGutter(box: { y: number; height: number }, cards: RegionRect[]): boolean {
  const rows = rowsOf(cards).map(row => ({ top: row[0].y, bottom: Math.max(...row.map(r => r.y + r.height)) }));
  if (box.y + box.height <= rows[0].top) return true;
  if (box.y >= rows[rows.length - 1].bottom) return true;
  return rows.slice(1).some((row, i) => box.y >= rows[i].bottom && box.y + box.height <= row.top);
}

function sample(): KnowledgeLayoutInput {
  const nodes = [
    ...['a1', 'a2', 'a3'].map(id => node(id, { cluster: 'A' })),
    ...['b1', 'b2', 'b3', 'b4'].map(id => node(id, { cluster: 'B' })),
    ...['c1', 'c2', 'c3', 'c4', 'c5'].map(id => node(id, { cluster: 'C', width: 28, height: 28 })),
    node('free1'), node('free2', { width: 28, height: 28 }),
    ...['o1', 'o2', 'o3'].map(id => node(id, { unclassified: true })),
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

/** 六个大小不一的主题、彼此不连 */
function sixClusters(): KnowledgeLayoutInput {
  const counts = { A: 1, B: 3, C: 6, D: 10, E: 15, F: 24 };
  const nodes = Object.entries(counts).flatMap(([id, count]) => members(id, count));
  const edges = nodes.slice(1).filter(n => n.id.endsWith('2') || n.id.endsWith('3'))
    .map(n => ({ source: n.id, target: `${n.cluster!.toLowerCase()}1` }));
  return { nodes, clusters: Object.keys(counts).map(id => ({ id })), edges, positions: {} };
}

describe('整库地图两级布局', () => {
  it('区域两两不相交且留足间距，自由节点在区域外，未归类软区不压区域，主题坐标是区域落点', () => {
    const input = sample();
    const result = calculateKnowledgeLayout(input);
    const rects = rectsOf(input, result);
    expectDisjoint([...rects.values()]);
    for (const [id, rect] of rects) {
      expect(result[id].x).toBeCloseTo(regionAnchor(rect).x, 6);
      expect(result[id].y).toBeCloseTo(regionAnchor(rect).y, 6);
    }
    for (const n of input.nodes.filter(n => n.id.startsWith('free'))) {
      for (const rect of rects.values()) expect(overlaps(n, result[n.id], rect)).toBe(false);
    }
    const zone = orphanZoneRect(['o1', 'o2', 'o3'].map(id => result[id]))!;
    for (const rect of rects.values()) expect(rectsIntersect(zone, rect, REGION_GAP)).toBe(false);
    expect(Object.keys(result).sort()).toEqual([...input.nodes.map(n => n.id), 'A', 'B', 'C'].sort());
  });

  it('流式排版：同一行顶对齐、列间距 48、行间距 72，整体不超过目标行宽', () => {
    const input = sixClusters();
    const result = calculateKnowledgeLayout(input);
    const rects = [...rectsOf(input, result).values()];
    expectDisjoint(rects);
    const rows = rowsOf(rects);
    expect(rows.length).toBeGreaterThan(1);
    expect(Math.min(...rects.map(r => r.y))).toBeCloseTo(0, 6);
    rows.forEach((row, i) => {
      expect(row[0].x).toBeCloseTo(0, 6);
      for (const rect of row) expect(rect.y).toBeCloseTo(row[0].y, 6);
      for (let j = 1; j < row.length; j++) expect(row[j].x - (row[j - 1].x + row[j - 1].width)).toBeCloseTo(COLUMN_GAP, 6);
      if (i > 0) expect(row[0].y - Math.max(...rows[i - 1].map(r => r.y + r.height))).toBeCloseTo(ROW_GAP, 6);
    });
    const target = Math.max(MIN_ROW_WIDTH, Math.sqrt(rects.reduce((sum, r) => sum + r.width * r.height, 0) * 1.8));
    for (const row of rows) {
      const right = row[row.length - 1].x + row[row.length - 1].width;
      if (row.length > 1) expect(right).toBeLessThanOrEqual(target + 1e-6);
    }
  });

  it('排序：没有空间记忆时按连通性贪心，没有跨簇边的按成员数排在最后', () => {
    const input: KnowledgeLayoutInput = {
      nodes: [...members('A', 5), ...members('B', 1), ...members('C', 2), ...members('D', 3), ...members('E', 4), ...members('F', 1)],
      clusters: ['F', 'E', 'D', 'C', 'B', 'A'].map(id => ({ id })),
      edges: [
        // A 最大先排；A 连 C、D 各一条，并列取成员多的 D；之后 C、B 各一条，并列取成员多的 C；再 B
        { source: 'a1', target: 'c1' }, { source: 'a2', target: 'd1' },
        { source: 'c1', target: 'b1' }, { source: 'c2', target: 'b1' }, { source: 'C', target: 'B' },
        { source: 'd2', target: 'b1' },
      ],
      positions: {},
    };
    expect(readingOrder(input, calculateKnowledgeLayout(input))).toEqual(['A', 'D', 'C', 'B', 'E', 'F']);
  });

  it('排序：有空间记忆时按老坐标先行后列，新主题追加在末尾', () => {
    const input: KnowledgeLayoutInput = {
      nodes: [node('p1', { cluster: 'P' }), node('q1', { cluster: 'Q' }), node('r1', { cluster: 'R' }), ...members('S', 8)],
      clusters: ['P', 'Q', 'R', 'S'].map(id => ({ id })),
      edges: [{ source: 's1', target: 'p1' }, { source: 's2', target: 'q1' }],
      positions: {
        P: { x: 500, y: 0 }, p1: { x: 500, y: 0 },
        Q: { x: 0, y: 0 }, q1: { x: 0, y: 0 },
        R: { x: 0, y: 400 }, r1: { x: 0, y: 400 },
      },
    };
    expect(readingOrder(input, calculateKnowledgeLayout(input))).toEqual(['Q', 'P', 'R', 'S']);
  });

  it('自由节点落在行间沟槽里、不压任何区域；同一条沟槽里的不重叠', () => {
    const input = sixClusters();
    input.nodes.push(node('x1'), node('x2'), node('x3', { width: 28, height: 28 }), node('y1'), node('o1', { unclassified: true }));
    input.edges.push(
      { source: 'x1', target: 'a1' }, { source: 'x1', target: 'f1' },
      { source: 'x2', target: 'a1' }, { source: 'x2', target: 'f1' },
      { source: 'x3', target: 'x1' }, { source: 'x3', target: 'D' },
      { source: 'y1', target: 'b2' }, { source: 'y1', target: 'e1' },
    );
    const result = calculateKnowledgeLayout(input);
    const zone = orphanZoneRect([result.o1])!;
    const cards = [...rectsOf(input, result).values(), zone];
    const { free } = split(input);
    expect(free.map(n => n.id)).toEqual(['x1', 'x2', 'x3', 'y1']);
    for (const n of free) {
      const box = boxOf(n, result[n.id]);
      expect(inGutter(box, cards), `${n.id} 不在沟槽里`).toBe(true);
      for (const card of cards) expect(rectsIntersect(box, card), `${n.id} 压住了区域`).toBe(false);
    }
    for (let i = 0; i < free.length; i++) {
      for (let j = i + 1; j < free.length; j++) {
        const a = free[i], b = free[j], pa = result[a.id], pb = result[b.id];
        if (Math.abs(pa.y - pb.y) >= (a.height + b.height) / 2) continue;
        expect(Math.abs(pa.x - pb.x)).toBeGreaterThanOrEqual((a.width + b.width) / 2 + GRAPH_NODE_GAP - 1e-6);
      }
    }
    // 连着同样两个主题的 x1、x2 同一条沟槽，被推开
    expect(result.x1.y).toBeCloseTo(result.x2.y, 6);

    // 沿用保存坐标：再跑一次原样
    const again = calculateKnowledgeLayout({ ...input, positions: result });
    for (const n of free) {
      expect(again[n.id].x).toBeCloseTo(result[n.id].x, 6);
      expect(again[n.id].y).toBeCloseTo(result[n.id].y, 6);
    }
  });

  it('「未归类」是流里最后一张卡：不压区域，孤立节点与没有邻居的自由节点都在里面', () => {
    const input = sixClusters();
    input.nodes.push(...['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7'].map(id => node(id, { unclassified: true })), node('lonely'));
    const result = calculateKnowledgeLayout(input);
    const rects = [...rectsOf(input, result).values()];
    const { unsorted } = split(input);
    expect(unsorted.map(n => n.id)).toContain('lonely');
    const zone = orphanZoneRect(unsorted.map(n => result[n.id]))!;
    for (const rect of rects) expect(rectsIntersect(zone, rect, REGION_GAP)).toBe(false);
    const rows = rowsOf([...rects, zone]);
    const last = rows[rows.length - 1];
    expect(last[last.length - 1]).toBe(zone);
    // 网格最多 6 列：第 7 个换到第二行
    expect(result.o7.y).toBeGreaterThan(result.o1.y);
    expect(result.o7.x).toBeCloseTo(result.o1.x, 6);
    for (const n of unsorted) {
      const p = result[n.id];
      expect(p.x > zone.x && p.x < zone.x + zone.width && p.y > zone.y && p.y < zone.y + zone.height).toBe(true);
    }
  });

  it('贴靠节点落在它主题框紧挨的上 / 下沟槽、横向对着框；主题框挪走后跟过去', () => {
    const input = sixClusters();
    input.nodes.push(node('nd1', { near: 'D' }), node('nd2', { near: 'D' }), node('ne1', { near: 'E' }));
    input.edges.push({ source: 'nd1', target: 'd1' }, { source: 'nd2', target: 'nd1' }, { source: 'ne1', target: 'a1' });
    const check = (layout: KnowledgeLayoutInput, result: GraphPositions) => {
      const rects = rectsOf(layout, result);
      const cards = [...rects.values()];
      const rows = rowsOf(cards).map(row => ({ top: row[0].y, bottom: Math.max(...row.map(r => r.y + r.height)), ids: row }));
      for (const id of ['nd1', 'nd2', 'ne1']) {
        const n = layout.nodes.find(x => x.id === id)!;
        const rect = rects.get(n.near!)!;
        const row = rows.findIndex(r => r.ids.includes(rect));
        const box = boxOf(n, result[id]);
        const above = box.y + box.height <= rows[row].top && (row === 0 || box.y >= rows[row - 1].bottom);
        const below = box.y >= rows[row].bottom && (row === rows.length - 1 || box.y + box.height <= rows[row + 1].top);
        expect(above || below, `${id} 不在 ${n.near} 紧挨的沟槽里`).toBe(true);
        expect(result[id].x).toBeGreaterThanOrEqual(rect.x - n.width);
        expect(result[id].x).toBeLessThanOrEqual(rect.x + rect.width + n.width);
        for (const card of cards) expect(rectsIntersect(box, card), `${id} 压住了区域`).toBe(false);
      }
    };
    const result = calculateKnowledgeLayout(input);
    check(input, result);

    // 老坐标还在原处，但主题被换到流的最前面（簇的顺序变了）：贴靠节点跟着主题框走
    const moved: GraphPositions = { ...result };
    for (const id of ['D', 'E']) delete moved[id];
    for (const n of input.nodes) if (n.cluster === 'D' || n.cluster === 'E') delete moved[n.id];
    const again = calculateKnowledgeLayout({ ...input, positions: moved });
    expect(again.D).not.toEqual(result.D);
    expect(again.nd1).not.toEqual(result.nd1);
    check(input, again);
  });

  it('未归类网格里同一连通块的节点挨在一起', () => {
    const input = sixClusters();
    input.nodes.push(...['u1', 'u2', 'u3', 'u4', 'u5'].map(id => node(id, { unclassified: true })));
    // u1—u4 一块、u2 单独、u3—u5 一块：网格顺序应是 u1 u4 u2 u3 u5
    input.edges.push({ source: 'u4', target: 'u1' }, { source: 'u5', target: 'u3' });
    const result = calculateKnowledgeLayout(input);
    const order = ['u1', 'u2', 'u3', 'u4', 'u5'].sort((a, b) => result[a].y - result[b].y || result[a].x - result[b].x);
    expect(order).toEqual(['u1', 'u4', 'u2', 'u3', 'u5']);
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

  it('空间记忆：老成员簇内相对位置不变，新增主题排在老主题之后', () => {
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
    expect(readingOrder(next, after)).toEqual([...readingOrder(first, before), 'D']);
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
        ...(roll < 0.7 ? { cluster: `t:${Math.floor(rand() * 20)}` } : roll < 0.8 ? { near: `t:${Math.floor(rand() * 20)}` } : roll < 0.9 ? {} : { unclassified: true }),
      });
    });
    const linkable = [...nodes.filter(n => !n.unclassified).map(n => n.id), ...clusters.map(c => c.id)];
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
    const { free, unsorted } = split(input);
    const zone = orphanZoneRect(unsorted.map(n => result[n.id]))!;
    for (const rect of rects) expect(rectsIntersect(zone, rect, REGION_GAP)).toBe(false);
    for (const n of free) {
      for (const card of [...rects, zone]) expect(overlaps(n, result[n.id], card)).toBe(false);
    }
  });

  it('没有节点返回空；悬空边不影响布局', () => {
    expect(calculateKnowledgeLayout({ nodes: [], clusters: [], edges: [], positions: {} })).toEqual({});
    const base: KnowledgeLayoutInput = {
      nodes: [node('a1', { cluster: 'A' }), node('a2', { cluster: 'A' }), node('f'), node('o', { unclassified: true })],
      clusters: [{ id: 'A' }],
      edges: [{ source: 'a1', target: 'a2' }, { source: 'f', target: 'a1' }],
      positions: {},
    };
    const dangling = { ...base, edges: [...base.edges, { source: 'a1', target: 'missing' }, { source: 'ghost', target: 'A' }] };
    expect(calculateKnowledgeLayout(dangling)).toEqual(calculateKnowledgeLayout(base));
  });
});
