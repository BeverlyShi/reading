import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum,
} from 'd3-force';
import { GRAPH_NODE_GAP } from './graphNodeMetrics';
import type { GraphPoint, GraphPositions } from './relationMapTypes';
import { REGION_GAP, orphanZoneRect, rectsIntersect, topicRegionRect } from './topicRegions';

export interface KnowledgeLayoutInput {
  /** 要摆的节点（不含主题、不含卫星）。cluster = 归属的主题 id（regionAssignment 给的）；没有 = 自由节点；orphan = 孤立节点（orphanNodes 给的） */
  nodes: Array<{ id: string; width: number; height: number; cluster?: string; orphan?: boolean }>;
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
interface PackNode extends SimulationNodeDatum {
  id: string; width: number; height: number; homeX: number; homeY: number; saved: boolean;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** 推开时多留的一点，免得浮点误差让「正好隔 REGION_GAP」被判成相交 */
const EPSILON = 0.01;
const SEPARATE_ROUNDS = 200;
/** 簇内力导的轮数：成员多的大簇按比例少跑几轮（冷却更快），保住 1000 节点 2s 内 */
const clusterTicks = (count: number) => Math.round(Math.min(300, Math.max(80, 300 * 200 / count)));

function centroid(points: GraphPoint[]): GraphPoint | null {
  if (!points.length) return null;
  return {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
}

function settle(sim: { alphaMin(): number; alphaDecay(): number; tick(n: number): unknown }) {
  sim.tick(Math.ceil(Math.log(sim.alphaMin()) / Math.log(1 - sim.alphaDecay())));
}

function adjacency(edges: Edge[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const { source, target } of edges) {
    result.set(source, [...result.get(source) ?? [], target]);
    result.set(target, [...result.get(target) ?? [], source]);
  }
  return result;
}

const boxAt = (center: GraphPoint, width: number, height: number): Box =>
  ({ x: center.x - width / 2, y: center.y - height / 2, width, height });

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

/** 矩形之间的碰撞力：按中心与宽高算穿透，沿穿透小的那根轴把两块推开（含 REGION_GAP） */
function rectCollide(nodes: PackNode[]) {
  return (alpha: number) => {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        const dx = b.x! - a.x!, dy = b.y! - a.y!;
        const ox = (a.width + b.width) / 2 + REGION_GAP - Math.abs(dx);
        const oy = (a.height + b.height) / 2 + REGION_GAP - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        const aFixed = a.fx != null, bFixed = b.fx != null;
        if (aFixed && bFixed) continue;
        const shareA = aFixed ? 0 : bFixed ? 1 : 0.5;
        const shareB = 1 - shareA;
        const k = 0.5 + alpha * 0.5;
        if (ox < oy) {
          const s = dx === 0 ? 1 : Math.sign(dx);
          a.vx! -= s * ox * shareA * k;
          b.vx! += s * ox * shareB * k;
        } else {
          const s = dy === 0 ? 1 : Math.sign(dy);
          a.vy! -= s * oy * shareA * k;
          b.vy! += s * oy * shareB * k;
        }
      }
    }
  };
}

/**
 * 确定性去重叠：逐对检查（含 REGION_GAP），沿穿透最小的轴推开；前一半轮次老簇尽量不动、让新簇让位。
 * 200 轮还没理清就按横向扫描兜底：从左到右逐块右移到与纵向重合的已摆块之间留出 REGION_GAP，必然不相交
 */
function separate(packs: Array<{ x: number; y: number; width: number; height: number; saved: boolean }>) {
  for (let round = 0; round < SEPARATE_ROUNDS; round++) {
    let moved = false;
    const weighted = round < SEPARATE_ROUNDS / 2;
    for (let i = 0; i < packs.length; i++) {
      for (let j = i + 1; j < packs.length; j++) {
        const a = packs[i], b = packs[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const ox = (a.width + b.width) / 2 + REGION_GAP - Math.abs(dx);
        const oy = (a.height + b.height) / 2 + REGION_GAP - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const shareA = weighted && a.saved !== b.saved ? (a.saved ? 0 : 1) : 0.5;
        const shareB = 1 - shareA;
        if (ox < oy) {
          const s = dx === 0 ? 1 : Math.sign(dx);
          a.x -= s * (ox + EPSILON) * shareA;
          b.x += s * (ox + EPSILON) * shareB;
        } else {
          const s = dy === 0 ? 1 : Math.sign(dy);
          a.y -= s * (oy + EPSILON) * shareA;
          b.y += s * (oy + EPSILON) * shareB;
        }
      }
    }
    if (!moved) return;
  }
  const order = packs.map((_, i) => i).sort((i, j) => (packs[i].x - packs[i].width / 2) - (packs[j].x - packs[j].width / 2) || i - j);
  const placed: number[] = [];
  for (const i of order) {
    const a = packs[i];
    let left = a.x - a.width / 2;
    for (const j of placed) {
      const b = packs[j];
      if (Math.abs(b.y - a.y) < (a.height + b.height) / 2 + REGION_GAP) left = Math.max(left, b.x + b.width / 2 + REGION_GAP + EPSILON);
    }
    a.x = left + a.width / 2;
    placed.push(i);
  }
}

/** 新簇的初始落点：从 start 出发沿阿基米德螺线找第一个不压住已摆矩形（含 REGION_GAP）的位置 */
function spiralPlace(start: GraphPoint, width: number, height: number, placed: Box[]): GraphPoint {
  const step = Math.max(40, Math.min(width, height) / 2);
  let theta = 0;
  for (let k = 0; k < 200000; k++) {
    const r = step * theta / (2 * Math.PI);
    const point = { x: start.x + r * Math.cos(theta), y: start.y + r * Math.sin(theta) };
    const box = boxAt(point, width, height);
    if (!placed.some(b => rectsIntersect(box, b, REGION_GAP))) return point;
    theta += step / Math.max(r, step);
  }
  const bottom = Math.max(...placed.map(b => b.y + b.height));
  return { x: start.x, y: bottom + REGION_GAP + height / 2 + EPSILON };
}

/**
 * 把节点推出所有矩形：节点框（半宽 halfWidth、半高 halfHeight）与区域之间至少留 REGION_GAP / 2，
 * 压住哪块就沿最近的边出去；没压住返回 null
 */
function pushOut(point: GraphPoint, rects: Box[], halfWidth: number, halfHeight: number): GraphPoint | null {
  const padX = REGION_GAP / 2 + halfWidth, padY = REGION_GAP / 2 + halfHeight;
  for (const r of rects) {
    const left = r.x - padX, right = r.x + r.width + padX, top = r.y - padY, bottom = r.y + r.height + padY;
    if (point.x <= left || point.x >= right || point.y <= top || point.y >= bottom) continue;
    const gaps = [point.x - left, right - point.x, point.y - top, bottom - point.y];
    const nearest = gaps.indexOf(Math.min(...gaps));
    if (nearest === 0) return { x: left - EPSILON, y: point.y };
    if (nearest === 1) return { x: right + EPSILON, y: point.y };
    if (nearest === 2) return { x: point.x, y: top - EPSILON };
    return { x: point.x, y: bottom + EPSILON };
  }
  return null;
}

/**
 * 两级布局：先在每个主题簇里单独摆成员，再把每个簇当刚性矩形打包（两两至少隔 REGION_GAP），
 * 然后把跨主题的自由节点摆在区域之外、孤立节点排进右下角的「未归类」软区。
 * 返回每个节点与每个主题的坐标；主题的坐标 = 它的区域矩形中心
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
  const packs = clusterIds.map(id => {
    const members = membersOf.get(id)!;
    const memberIds = new Set(members.map(n => n.id));
    const links = edges.filter(e => memberIds.has(e.source) && memberIds.has(e.target));
    const { rel, origin } = layoutCluster(members, links, positions);
    const rect = topicRegionRect([...rel.values()], { x: 0, y: 0 });
    const offset = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const remembered = positions[id] ?? (origin ? { x: origin.x + offset.x, y: origin.y + offset.y } : null);
    return { id, rel, offset, width: rect.width, height: rect.height, remembered, x: 0, y: 0, saved: !!remembered };
  });

  // 第二步：簇打包。跨簇边按两端所属簇计数
  const crossCount = new Map<string, number>();
  for (const e of edges) {
    const a = clusterOf.get(e.source), b = clusterOf.get(e.target);
    if (!a || !b || a === b) continue;
    const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    crossCount.set(key, (crossCount.get(key) ?? 0) + 1);
  }
  const crossLinks = [...crossCount].map(([key, count]) => {
    const [source, target] = key.split('\u0000');
    return { source, target, count };
  });
  const crossNeighbors = adjacency(crossLinks);
  const packIndex = new Map(packs.map((p, i) => [p.id, i]));
  const placedBoxes: Box[] = [];
  const placedCenters = new Map<string, GraphPoint>();
  for (const p of packs) {
    if (!p.remembered) continue;
    p.x = p.remembered.x;
    p.y = p.remembered.y;
    placedBoxes.push(boxAt(p, p.width, p.height));
    placedCenters.set(p.id, p);
  }
  const fresh = packs.filter(p => !p.remembered)
    .sort((a, b) => b.width * b.height - a.width * a.height || packIndex.get(a.id)! - packIndex.get(b.id)!);
  for (const p of fresh) {
    const start = centroid((crossNeighbors.get(p.id) ?? []).flatMap(id => placedCenters.get(id) ?? []))
      ?? centroid([...placedCenters.values()]) ?? { x: 0, y: 0 };
    const point = spiralPlace(start, p.width, p.height, placedBoxes);
    p.x = point.x;
    p.y = point.y;
    placedBoxes.push(boxAt(point, p.width, p.height));
    placedCenters.set(p.id, point);
  }
  if (packs.length > 1) {
    const simPacks: PackNode[] = packs.map(p => ({
      id: p.id, width: p.width, height: p.height, saved: p.saved, homeX: p.x, homeY: p.y, x: p.x, y: p.y,
      ...(p.saved ? { fx: p.x, fy: p.y } : {}),
    }));
    const halfDiagonal = (n: PackNode) => Math.hypot(n.width, n.height) / 2;
    type PackLink = { source: string | PackNode; target: string | PackNode; count: number };
    const sim = forceSimulation(simPacks)
      .force('link', forceLink<PackNode, PackLink>(crossLinks.map(l => ({ ...l })))
        .id(n => n.id)
        .distance(l => halfDiagonal(l.source as PackNode) + halfDiagonal(l.target as PackNode) + REGION_GAP)
        .strength(l => 0.15 * Math.min(1, l.count / 3)))
      .force('collide', rectCollide(simPacks))
      .force('x', forceX<PackNode>(n => n.homeX).strength(0.05))
      .force('y', forceY<PackNode>(n => n.homeY).strength(0.05))
      .stop();
    settle(sim);
    simPacks.forEach((n, i) => { packs[i].x = n.x!; packs[i].y = n.y!; });
    separate(packs);
  }

  const result: GraphPositions = {};
  const clusterRects: Box[] = [];
  for (const p of packs) {
    const points: GraphPoint[] = [];
    for (const [id, r] of p.rel) {
      const point = { x: p.x + r.x - p.offset.x, y: p.y + r.y - p.offset.y };
      result[id] = point;
      points.push(point);
    }
    const rect = topicRegionRect(points, { x: p.x, y: p.y });
    result[p.id] = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    clusterRects.push(rect);
  }

  // 第三步：自由节点
  const free = nodes.filter(n => !clusterOf.has(n.id) && !n.orphan);
  if (free.length) {
    const freeIds = new Set(free.map(n => n.id));
    const anchorFrom = (id: string, fallback: Map<string, GraphPoint>) => centroid((neighbors.get(id) ?? []).flatMap(other => {
      const c = clusterOf.get(other);
      if (c) return [result[c]];
      if (freeIds.has(other)) return positions[other] ?? fallback.get(other) ?? [];
      return [];
    }));
    const firstPass = new Map<string, GraphPoint>();
    for (const n of free) {
      const anchor = anchorFrom(n.id, new Map());
      if (anchor) firstPass.set(n.id, anchor);
    }
    const everything = centroid(clusterRects.map(r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))) ?? { x: 0, y: 0 };
    const simFree: SimNode[] = free.map((n, i) => {
      const anchor = firstPass.get(n.id) ?? anchorFrom(n.id, firstPass) ?? everything;
      const saved = positions[n.id];
      const angle = i * GOLDEN_ANGLE;
      const start = saved ?? { x: anchor.x + Math.cos(angle) * 40, y: anchor.y + Math.sin(angle) * 40 };
      return {
        id: n.id, width: n.width, height: n.height, anchorX: anchor.x, anchorY: anchor.y, x: start.x, y: start.y,
        ...(saved ? { fx: saved.x, fy: saved.y } : {}),
      };
    });
    const outside = (alpha: number) => {
      for (const n of simFree) {
        if (n.fx != null) continue;
        const out = pushOut({ x: n.x! + n.vx!, y: n.y! + n.vy! }, clusterRects, n.width / 2, n.height / 2);
        if (!out) continue;
        n.vx! += (out.x - n.x! - n.vx!) * (0.5 + alpha * 0.5);
        n.vy! += (out.y - n.y! - n.vy!) * (0.5 + alpha * 0.5);
      }
    };
    const sim = forceSimulation(simFree)
      .force('x', forceX<SimNode>(n => n.anchorX).strength(0.1))
      .force('y', forceY<SimNode>(n => n.anchorY).strength(0.1))
      .force('collide', forceCollide<SimNode>().radius(n => Math.hypot(n.width, n.height) / 2 + GRAPH_NODE_GAP / 2).iterations(2))
      .force('outside', outside)
      .stop();
    settle(sim);
    const bounds = clusterRects.length ? {
      left: Math.min(...clusterRects.map(r => r.x)), right: Math.max(...clusterRects.map(r => r.x + r.width)),
      top: Math.min(...clusterRects.map(r => r.y)), bottom: Math.max(...clusterRects.map(r => r.y + r.height)),
    } : null;
    for (const n of simFree) {
      let point: GraphPoint = { x: n.x!, y: n.y! };
      for (let round = 0; round < 50; round++) {
        const out = pushOut(point, clusterRects, n.width / 2, n.height / 2);
        if (!out) break;
        point = out;
      }
      if (bounds && pushOut(point, clusterRects, n.width / 2, n.height / 2)) {
        const padX = REGION_GAP / 2 + n.width / 2 + EPSILON, padY = REGION_GAP / 2 + n.height / 2 + EPSILON;
        const exits = [
          { x: bounds.left - padX, y: point.y }, { x: bounds.right + padX, y: point.y },
          { x: point.x, y: bounds.top - padY }, { x: point.x, y: bounds.bottom + padY },
        ];
        const dist = exits.map(e => Math.hypot(e.x - point.x, e.y - point.y));
        point = exits[dist.indexOf(Math.min(...dist))];
      }
      result[n.id] = point;
    }
  }

  // 孤立节点：右下角「未归类」软区里排网格
  const orphans = nodes.filter(n => !clusterOf.has(n.id) && n.orphan);
  if (orphans.length) {
    const columns = Math.min(6, orphans.length);
    const cellWidth = Math.max(...orphans.map(n => n.width)) + GRAPH_NODE_GAP;
    const cellHeight = Math.max(...orphans.map(n => n.height)) + GRAPH_NODE_GAP;
    const grid = orphans.map((_, i) => ({ x: (i % columns) * cellWidth, y: Math.floor(i / columns) * cellHeight }));
    const zone = orphanZoneRect(grid)!;
    const obstacles: Box[] = [
      ...clusterRects,
      ...free.map(n => boxAt(result[n.id], n.width + GRAPH_NODE_GAP * 2, n.height + GRAPH_NODE_GAP * 2)),
    ];
    let dx = 0, dy = 0;
    if (obstacles.length) {
      dx = Math.max(...obstacles.map(b => b.x + b.width)) - (zone.x + zone.width);
      dy = Math.max(...obstacles.map(b => b.y + b.height)) - (zone.y + zone.height);
    }
    for (let round = 0; round <= obstacles.length; round++) {
      const moved = { ...zone, x: zone.x + dx, y: zone.y + dy };
      const hits = obstacles.filter(b => rectsIntersect(moved, b, REGION_GAP));
      if (!hits.length) break;
      dy = Math.max(...hits.map(b => b.y + b.height)) + REGION_GAP + EPSILON - zone.y;
    }
    orphans.forEach((n, i) => { result[n.id] = { x: grid[i].x + dx, y: grid[i].y + dy }; });
  }
  return result;
}
