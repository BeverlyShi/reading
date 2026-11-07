import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum,
} from 'd3-force';
import { GRAPH_NODE_GAP } from './graphNodeMetrics';
import type { GraphPoint, GraphPositions } from './relationMapTypes';
import { orphanZoneRect, regionAnchor, topicRegionRect } from './topicRegions';

export interface KnowledgeLayoutInput {
  /**
   * 要摆的节点（不含主题、不含卫星），口径来自 mapPlacement：cluster = 归属的主题 id；
   * unclassified = 收进「未归类」网格。没有 cluster（或 cluster 不在 clusters 里）的一律进未归类网格
   */
  nodes: Array<{ id: string; width: number; height: number; cluster?: string; unclassified?: boolean }>;
  /** 全部主题（含没有成员的空主题），id = 主题节点 id */
  clusters: Array<{ id: string }>;
  /** 节点之间 / 节点与主题之间 / 主题之间的边（调用方已过滤掉卫星相关的边） */
  edges: Array<{ source: string; target: string }>;
  /** 上次保存的坐标：节点 id → 点，主题 id → 它的区域中心（空间记忆） */
  positions: GraphPositions;
}

type LayoutNode = KnowledgeLayoutInput['nodes'][number];
type Edge = { source: string; target: string };
interface Box { x: number; y: number; width: number; height: number }
interface SimNode extends SimulationNodeDatum { id: string; width: number; height: number; anchorX: number; anchorY: number }
/** 流式排版里的一张卡：x / y 是排好后的左上角 */
interface Card { width: number; height: number; x: number; y: number }
interface Row { top: number; bottom: number; right: number }

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** 流式排版：同一行相邻两张卡的水平间距 */
export const COLUMN_GAP = 48;
/** 流式排版：上一行底到下一行顶的距离 */
export const ROW_GAP = 72;
/** 目标行宽的下限；实际按全部卡片面积取 16:10 偏宽 */
export const MIN_ROW_WIDTH = 1100;
const ROW_AREA_FACTOR = 1.8;
const ORPHAN_COLUMNS = 6;
/** 按老坐标排序时，顶边相差不到这么多算同一行 */
const SAME_ROW_TOLERANCE = 1;
/** 簇内力导的轮数：成员多的大簇按比例少跑几轮（冷却更快），保住 1000 节点 2s 内 */
const clusterTicks = (count: number) => Math.round(Math.min(300, Math.max(80, 300 * 200 / count)));

function centroid(points: GraphPoint[]): GraphPoint | null {
  if (!points.length) return null;
  return {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
}

function adjacency(edges: Edge[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const { source, target } of edges) {
    result.set(source, [...result.get(source) ?? [], target]);
    result.set(target, [...result.get(target) ?? [], source]);
  }
  return result;
}

/**
 * 簇内布局：成员的相对坐标。有保存坐标的成员按它们相对质心的偏移钉住不动，只摆新成员；
 * 返回的相对坐标以老成员质心为原点（没有老成员就以 0 为原点），origin 是老成员质心的绝对位置
 */
function layoutCluster(members: LayoutNode[], links: Edge[], positions: GraphPositions) {
  const saved = members.filter(n => positions[n.id]);
  const origin = centroid(saved.map(n => positions[n.id]));
  const rel = new Map<string, GraphPoint>(saved.map(n => [n.id, {
    x: positions[n.id].x - origin!.x, y: positions[n.id].y - origin!.y,
  }]));
  if (saved.length === members.length) return { rel, origin };
  if (members.length === 1) return { rel: new Map([[members[0].id, { x: 0, y: 0 }]]), origin };
  const neighbors = adjacency(links);
  const spread = saved.length ? Math.max(...[...rel.values()].map(p => Math.hypot(p.x, p.y))) + 80 : 0;
  const simNodes: SimNode[] = members.map((node, i) => {
    const fixed = rel.get(node.id);
    if (fixed) return { ...node, x: fixed.x, y: fixed.y, fx: fixed.x, fy: fixed.y, anchorX: 0, anchorY: 0 };
    const near = centroid((neighbors.get(node.id) ?? []).flatMap(id => rel.get(id) ?? []));
    const base = near ?? { x: 0, y: 0 };
    const distance = near ? 60 : spread + 40 * Math.sqrt(i + 1);
    const angle = i * GOLDEN_ANGLE;
    return {
      id: node.id, width: node.width, height: node.height,
      x: base.x + Math.cos(angle) * distance, y: base.y + Math.sin(angle) * distance, anchorX: 0, anchorY: 0,
    };
  });
  const sim = forceSimulation(simNodes)
    .force('link', forceLink<SimNode, SimulationLinkDatum<SimNode>>(links.map(e => ({ ...e }))).id(n => n.id).distance(110).strength(0.4))
    .force('charge', forceManyBody().strength(-150).distanceMax(500))
    .force('collide', forceCollide<SimNode>().radius(n => Math.hypot(n.width, n.height) / 2 + GRAPH_NODE_GAP / 2).iterations(1))
    .force('x', forceX<SimNode>(0).strength(0.06))
    .force('y', forceY<SimNode>(0).strength(0.06))
    .stop();
  const ticks = clusterTicks(members.length);
  sim.alphaDecay(1 - Math.pow(sim.alphaMin(), 1 / ticks)).tick(ticks);
  return { rel: new Map(simNodes.map(n => [n.id, rel.get(n.id) ?? { x: n.x!, y: n.y! }])), origin };
}

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 无空间记忆时的簇顺序：从成员最多的簇开始，每次挑与已排簇跨簇边最多的（并列取成员多的，再并列取 id 字典序）；
 * 一个连通块排完就从剩下成员最多的再起一块；完全没有跨簇边的按成员数降序、id 排在最后
 */
function connectivityOrder(ids: string[], size: (id: string) => number, cross: Map<string, Map<string, number>>): string[] {
  const byWeight = (a: string, b: string) => size(b) - size(a) || compareIds(a, b);
  const linked = ids.filter(id => cross.get(id)?.size).sort(byWeight);
  const lonely = ids.filter(id => !cross.get(id)?.size).sort(byWeight);
  const score = new Map(linked.map(id => [id, 0]));
  const order: string[] = [];
  while (score.size) {
    let best = '';
    let bestScore = -1;
    for (const id of linked) {
      const s = score.get(id);
      if (s !== undefined && s > bestScore) { best = id; bestScore = s; }
    }
    order.push(best);
    score.delete(best);
    for (const [other, count] of cross.get(best)!) {
      const s = score.get(other);
      if (s !== undefined) score.set(other, s + count);
    }
  }
  return [...order, ...lonely];
}

/**
 * 行列流式排版：按顺序往当前行放，放不下就换行（单张比行宽还宽的独占一行）；
 * 行内顶对齐、相邻隔 COLUMN_GAP，行间隔 ROW_GAP，每行从 x = 0 开始，第一行 y = 0
 */
function flow(cards: Card[]): Row[] {
  const area = cards.reduce((sum, c) => sum + c.width * c.height, 0);
  const rowWidth = Math.max(MIN_ROW_WIDTH, Math.sqrt(area * ROW_AREA_FACTOR));
  const rows: Row[] = [];
  let row: Row | null = null;
  let x = 0;
  for (const card of cards) {
    if (!row || x + card.width > rowWidth) {
      const top: number = row ? row.bottom + ROW_GAP : 0;
      row = { top, bottom: top, right: 0 };
      rows.push(row);
      x = 0;
    }
    card.x = x;
    card.y = row.top;
    row.bottom = Math.max(row.bottom, row.top + card.height);
    row.right = x + card.width;
    x += card.width + COLUMN_GAP;
  }
  return rows;
}

/**
 * 两级布局：先在每个主题簇里单独摆成员，再把每个簇当刚性矩形做行列流式排版（「未归类」软区是流里最后一张卡）。
 * 不归任何主题的节点都在「未归类」网格里。返回每个节点与每个主题的坐标；主题的坐标 = 它的区域矩形中心
 */
export function calculateKnowledgeLayout({ nodes: rawNodes, clusters: rawClusters, edges: rawEdges, positions }: KnowledgeLayoutInput): GraphPositions {
  const clusterIds = [...new Set(rawClusters.map(c => c.id))];
  const clusterSet = new Set(clusterIds);
  const seen = new Set<string>();
  const nodes = rawNodes.filter(n => !clusterSet.has(n.id) && !seen.has(n.id) && !!seen.add(n.id));
  if (!nodes.length && !clusterIds.length) return {};

  const nodeById = new Map(nodes.map(n => [n.id, n]));
  /** 每个 id 落在哪个簇：成员 → 归属主题；主题 → 自己 */
  const clusterOf = new Map<string, string>(clusterIds.map(id => [id, id]));
  for (const n of nodes) if (n.cluster && clusterSet.has(n.cluster)) clusterOf.set(n.id, n.cluster);
  const known = (id: string) => nodeById.has(id) || clusterSet.has(id);
  const edges = rawEdges.filter(e => e.source !== e.target && known(e.source) && known(e.target));
  const neighbors = adjacency(edges);

  // 第一步：簇内布局
  const membersOf = new Map<string, LayoutNode[]>(clusterIds.map(id => [id, []]));
  for (const n of nodes) {
    const c = clusterOf.get(n.id);
    if (c) membersOf.get(c)!.push(n);
  }
  const packs = new Map(clusterIds.map(id => {
    const members = membersOf.get(id)!;
    const memberIds = new Set(members.map(n => n.id));
    const links = edges.filter(e => memberIds.has(e.source) && memberIds.has(e.target));
    const { rel } = layoutCluster(members, links, positions);
    const rect = topicRegionRect([...rel.values()], { x: 0, y: 0 });
    const card: Card = { width: rect.width, height: rect.height, x: 0, y: 0 };
    return [id, { rel, rect, card }];
  }));

  // 第二步：流式排版。先定簇的顺序
  const cross = new Map<string, Map<string, number>>();
  for (const e of edges) {
    const a = clusterOf.get(e.source), b = clusterOf.get(e.target);
    if (!a || !b || a === b) continue;
    for (const [p, q] of [[a, b], [b, a]]) {
      const row = cross.get(p) ?? new Map<string, number>();
      row.set(q, (row.get(q) ?? 0) + 1);
      cross.set(p, row);
    }
  }
  const size = (id: string) => membersOf.get(id)!.length;
  const remembered = clusterIds.filter(id => positions[id]);
  let order: string[];
  if (clusterIds.length && remembered.length * 2 >= clusterIds.length) {
    // 空间记忆：按上次的区域矩形先顶边（同一行顶对齐）后 x 排，新簇追加在末尾
    const oldTop = new Map(remembered.map(id => [id, topicRegionRect(
      membersOf.get(id)!.flatMap(n => positions[n.id] ?? []),
      positions[id],
    ).y]));
    const old = [...remembered].sort((a, b) => {
      const dy = oldTop.get(a)! - oldTop.get(b)!;
      if (Math.abs(dy) > SAME_ROW_TOLERANCE) return dy;
      return positions[a].x - positions[b].x || compareIds(a, b);
    });
    const oldSet = new Set(old);
    order = [...old, ...connectivityOrder(clusterIds.filter(id => !oldSet.has(id)), size, cross)];
  } else {
    order = connectivityOrder(clusterIds, size, cross);
  }

  // 不归任何主题的节点先排网格，围成「未归类」卡，作为流里的最后一张。
  // 互相连着的挨在一起：按未归类节点之间的连通块分组，块按块内第一个节点的输入顺序排，块内按广度优先
  const loose = nodes.filter(n => !clusterOf.has(n.id));
  const looseIds = new Set(loose.map(n => n.id));
  const orphans: LayoutNode[] = [];
  const queued = new Set<string>();
  for (const start of loose) {
    if (queued.has(start.id)) continue;
    queued.add(start.id);
    const queue = [start.id];
    while (queue.length) {
      const id = queue.shift()!;
      orphans.push(nodeById.get(id)!);
      for (const next of neighbors.get(id) ?? []) {
        if (looseIds.has(next) && !queued.has(next)) { queued.add(next); queue.push(next); }
      }
    }
  }
  let orphanGrid: GraphPoint[] = [];
  let orphanZone: Box | null = null;
  let orphanCard: Card | null = null;
  if (orphans.length) {
    const columns = Math.min(ORPHAN_COLUMNS, orphans.length);
    const cellWidth = Math.max(...orphans.map(n => n.width)) + GRAPH_NODE_GAP;
    const cellHeight = Math.max(...orphans.map(n => n.height)) + GRAPH_NODE_GAP;
    orphanGrid = orphans.map((_, i) => ({ x: (i % columns) * cellWidth, y: Math.floor(i / columns) * cellHeight }));
    orphanZone = orphanZoneRect(orphanGrid)!;
    orphanCard = { width: orphanZone.width, height: orphanZone.height, x: 0, y: 0 };
  }
  flow([...order.map(id => packs.get(id)!.card), ...(orphanCard ? [orphanCard] : [])]);

  const result: GraphPositions = {};
  for (const id of clusterIds) {
    const { rel, rect, card } = packs.get(id)!;
    const dx = card.x - rect.x, dy = card.y - rect.y;
    const points: GraphPoint[] = [];
    for (const [memberId, r] of rel) {
      const point = { x: r.x + dx, y: r.y + dy };
      result[memberId] = point;
      points.push(point);
    }
    // 主题坐标存落点而不是矩形中心：空主题（或成员被筛掉时）按落点画最小框，框顶才和同一行对齐
    result[id] = regionAnchor(topicRegionRect(points, regionAnchor(card)));
  }
  if (orphanCard && orphanZone) {
    const dx = orphanCard.x - orphanZone.x, dy = orphanCard.y - orphanZone.y;
    orphans.forEach((n, i) => { result[n.id] = { x: orphanGrid[i].x + dx, y: orphanGrid[i].y + dy }; });
  }
  return result;
}
