import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from './graphNodeMetrics';
import type { GraphPoint, RelationMap } from './relationMapTypes';
import { satelliteBookOf } from './satellites';

/** 区域四边在成员外接框之外再留的边距（地图改版：区域贴着内容） */
export const REGION_PADDING = 20;
/** 区域顶部给主题名留的一条带：成员不会顶到标题 */
export const REGION_TITLE_BAND = 20;
export const REGION_MIN_WIDTH = 200;
export const REGION_MIN_HEIGHT = 120;
/** 区域圆角 */
export const REGION_RADIUS = 12;
/** 相邻区域之间至少留的空隙：布局与「区域不相交」验收都按它 */
export const REGION_GAP = 40;

/**
 * 每个节点所属的主题。单一归属、只看页头（正文引用不算）：
 * 原文看主题页头 book_ids，总结 / 概念 / 实体看它们页头的 topic（两样都是主题 → 它的 includes 线），
 * 被别的主题引用的仍落在它自己所属主题的区域，没有主题的原文 / 概念 / 实体不进任何区域；
 * 摘录跟着它的原文走。
 */
export function nodeTopics(graph: RelationMap): Map<string, string[]> {
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const relations = graph.edges.flatMap(edge => edge.relations);
  const result = new Map<string, string[]>();
  const add = (nodeId: string, topicId: string) => {
    const list = result.get(nodeId);
    if (!list) result.set(nodeId, [topicId]);
    else if (!list.includes(topicId)) list.push(topicId);
  };

  for (const topic of graph.nodes) {
    if (topic.type !== 'question') continue;
    const books = new Set<string>();
    const owned = new Set<string>();
    for (const relation of relations) {
      if (relation.source !== topic.id) continue;
      const target = types.get(relation.target);
      if (relation.kind !== 'includes') continue;
      if (target === 'book') books.add(relation.target);
      if (target === 'output' || target === 'concept' || target === 'entity') owned.add(relation.target);
    }
    for (const id of [...books, ...owned]) add(id, topic.id);
    // 摘录（页头 book_id → 书的 book 边）跟着它的原文走
    for (const relation of relations) {
      if (relation.kind === 'book' && books.has(relation.target) && types.get(relation.source) === 'excerpt') add(relation.source, topic.id);
    }
  }
  return result;
}

/** 主题 → 区域成员（nodeTopics 反过来） */
export function topicMembers(graph: RelationMap): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const node of graph.nodes) if (node.type === 'question') result.set(node.id, new Set());
  for (const [nodeId, topics] of nodeTopics(graph)) {
    for (const topicId of topics) result.get(topicId)?.add(nodeId);
  }
  return result;
}

export interface RegionRect { x: number; y: number; width: number; height: number; rx: number }

/**
 * 每个节点被画进哪个主题区域：只与一个主题有关才有归属（任何类型，含跟着原文走的卫星）；
 * 与多个主题有关的（同时收进两个主题的原文、跨主题概念…）停在区域之间，由引用线连到各自的区域。
 * 替身不算在内：文件存放在一个主题、别的主题只是引用，就摆在存放它的主题里，引用它的主题画一条线连过来。
 * 摘录跟着原文走。这是地图画区域、算布局用的口径；列表那边的 topicMembers 仍按语义给全部成员
 */
export function regionAssignment(graph: RelationMap): Map<string, string> {
  const relations = graph.edges.flatMap(edge => edge.relations);
  const refOnly = new Set(relations.filter(r => r.kind === 'includes' && r.reference).map(r => `${r.source}\0${r.target}`));
  const bookOfExcerpt = new Map(relations.filter(r => r.kind === 'book').map(r => [r.source, r.target]));
  const ownTopics = (nodeId: string, topics: string[]) => {
    const target = bookOfExcerpt.get(nodeId) ?? nodeId;
    return topics.filter(topic => !refOnly.has(`${topic}\0${target}`));
  };
  const result = new Map<string, string>();
  for (const [nodeId, topics] of nodeTopics(graph)) {
    const own = ownTopics(nodeId, topics);
    if (own.length === 1) result.set(nodeId, own[0]);
  }
  return result;
}

/**
 * 孤立节点：不属于任何主题、也没有和别的内容相连的非主题节点。原文和它的卫星算一体：
 * 只连着自己的卫星不算相连，卫星连出去的线算原文的。卫星本身不算孤立——它跟着原文走。地图把它们收进右下角的「未归类」软区
 */
export function orphanNodes(graph: RelationMap): Set<string> {
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const satellites = satelliteBookOf(graph);
  const topics = nodeTopics(graph);
  const linked = new Set<string>();
  // 卫星贴在原文身上：它连出去的线算原文的线
  const owner = (id: string) => satellites.get(id) ?? id;
  for (const edge of graph.edges) {
    if (types.get(edge.source) === 'question' || types.get(edge.target) === 'question') continue;
    const a = owner(edge.source), b = owner(edge.target);
    if (a === b) continue;
    linked.add(a);
    linked.add(b);
  }
  const result = new Set<string>();
  for (const node of graph.nodes) {
    if (node.type === 'question' || satellites.has(node.id) || topics.has(node.id) || linked.has(node.id)) continue;
    result.add(node.id);
  }
  return result;
}

/**
 * 地图上每个节点摆在哪：member = 主题区域成员；near = 没有主题、但只和一个主题有引用关系，贴在那个主题框外侧；
 * between = 和多个主题有关，停在框与框之间；unclassified = 和任何主题都没有引用关系，收进「未归类」框
 */
export type Placement = { kind: 'member'; topic: string } | { kind: 'near'; topic: string } | { kind: 'between' } | { kind: 'unclassified' };

/**
 * 覆盖全部非主题、非卫星节点（卫星跟着原文走）。没有成员身份的节点按它直接触到的主题分：
 * 边的另一端是主题 → 该主题，是成员 → 该成员的主题（卫星连出去的线算原文的）；一个 → near，多个 → between。
 * 一个主题都没直接触到的，在「无成员身份」节点之间按边求连通块，按整块触到的主题并集再分一次——
 * 「文档 → 无主题原文 → 主题」这种链条整串贴在主题旁边；整块都不碰主题的才算未归类
 */
export function mapPlacement(graph: RelationMap): Map<string, Placement> {
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const satellites = satelliteBookOf(graph);
  const topics = nodeTopics(graph);
  const assigned = regionAssignment(graph);
  const owner = (id: string) => satellites.get(id) ?? id;
  const loose = graph.nodes
    .filter(node => node.type !== 'question' && !satellites.has(node.id) && !assigned.has(node.id))
    .map(node => node.id);
  const looseSet = new Set(loose);

  // 无成员身份的节点 nodeTopics 要么为空、要么 ≥2（跨主题的原文 / 概念），先记进它触到的主题
  const touched = new Map<string, Set<string>>(loose.map(id => [id, new Set(topics.get(id))]));
  const links = new Map<string, string[]>(loose.map(id => [id, []]));
  for (const edge of graph.edges) {
    const a = owner(edge.source), b = owner(edge.target);
    if (a === b) continue;
    for (const [self, other] of [[a, b], [b, a]]) {
      const set = touched.get(self);
      if (!set) continue;
      const topic = types.get(other) === 'question' ? other : assigned.get(other);
      if (topic) set.add(topic);
      else if (looseSet.has(other)) links.get(self)!.push(other);
    }
  }

  const result = new Map<string, Placement>();
  const byTopics = (set: Set<string>): Placement => set.size === 0 ? { kind: 'unclassified' }
    : set.size === 1 ? { kind: 'near', topic: [...set][0] } : { kind: 'between' };
  for (const node of graph.nodes) {
    if (node.type === 'question' || satellites.has(node.id)) continue;
    const topic = assigned.get(node.id);
    if (topic) result.set(node.id, { kind: 'member', topic });
  }
  const seen = new Set<string>();
  for (const start of loose) {
    if (seen.has(start)) continue;
    const block: string[] = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.shift()!;
      block.push(id);
      for (const next of links.get(id)!) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
    const union = new Set(block.flatMap(id => [...touched.get(id)!]));
    for (const id of block) result.set(id, byTopics(touched.get(id)!.size ? touched.get(id)! : union));
  }
  return result;
}

/** 离其他成员多远算跑丢了：这个距离以上、且远超成员之间的正常间距（中位数的 3 倍） */
const STRAY_MIN_DISTANCE = 600;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 跑丢的主题成员：保存的坐标远离同主题的其他成员。主题框要包住全部成员，一个跑丢的节点就能把框撑得很大，
 * 而簇内布局会钉住有坐标的成员，它自己回不来。调用方丢掉这些坐标，让布局当新成员重摆。
 * 两个成员隔得太远时分不出谁跑丢了，留 id 靠前的那个
 */
export function strayMembers(nodes: ReadonlyArray<{ id: string; cluster?: string }>, positions: Record<string, GraphPoint>): string[] {
  const clusters = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.cluster || !positions[node.id]) continue;
    clusters.set(node.cluster, [...clusters.get(node.cluster) ?? [], node.id]);
  }
  const strays: string[] = [];
  for (const ids of clusters.values()) {
    if (ids.length < 2) continue;
    const x = median(ids.map(id => positions[id].x));
    const y = median(ids.map(id => positions[id].y));
    const distance = new Map(ids.map(id => [id, Math.hypot(positions[id].x - x, positions[id].y - y)]));
    const limit = Math.max(STRAY_MIN_DISTANCE, 3 * median([...distance.values()]));
    const far = ids.filter(id => distance.get(id)! > limit);
    if (ids.length === 2 && Math.hypot(positions[ids[0]].x - positions[ids[1]].x, positions[ids[0]].y - positions[ids[1]].y) > 2 * STRAY_MIN_DISTANCE) {
      strays.push([...ids].sort()[1]);
    } else if (far.length < ids.length) {
      strays.push(...far);
    }
  }
  return strays;
}

/**
 * 一块区域矩形对应的「主题落点」：主题自己的坐标存这个点，`topicRegionRect([], 落点)` 画出来的最小框正好就是这块矩形的位置
 * （框顶多留标题带，所以落点在矩形中心偏下 REGION_TITLE_BAND / 2，不是矩形中心——存中心的话每倒一手框就往上偏 10）
 */
export function regionAnchor(rect: { x: number; y: number; width: number; height: number }): GraphPoint {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 + REGION_TITLE_BAND / 2 };
}

/** 「未归类」软区：孤立节点外接框加边距；没有孤立节点就没有这块 */
export function orphanZoneRect(points: GraphPoint[]): RegionRect | null {
  return points.length ? topicRegionRect(points, points[0]) : null;
}

/**
 * 区域矩形：成员节点框（以坐标为中心的整格节点）的外接框再加边距（顶上多留一条标题带），
 * 不足最小尺寸时以中心撑开；没有成员就以主题自己的坐标为中心
 */
export function topicRegionRect(points: GraphPoint[], anchor: GraphPoint): RegionRect {
  const all = points.length ? points : [anchor];
  let left = Math.min(...all.map(p => p.x)) - GRAPH_NODE_WIDTH / 2 - REGION_PADDING;
  let right = Math.max(...all.map(p => p.x)) + GRAPH_NODE_WIDTH / 2 + REGION_PADDING;
  let top = Math.min(...all.map(p => p.y)) - GRAPH_NODE_HEIGHT / 2 - REGION_PADDING - REGION_TITLE_BAND;
  let bottom = Math.max(...all.map(p => p.y)) + GRAPH_NODE_HEIGHT / 2 + REGION_PADDING;
  if (right - left < REGION_MIN_WIDTH) {
    const cx = (left + right) / 2;
    left = cx - REGION_MIN_WIDTH / 2;
    right = cx + REGION_MIN_WIDTH / 2;
  }
  if (bottom - top < REGION_MIN_HEIGHT) {
    const cy = (top + bottom) / 2;
    top = cy - REGION_MIN_HEIGHT / 2;
    bottom = cy + REGION_MIN_HEIGHT / 2;
  }
  const width = right - left, height = bottom - top;
  return { x: left, y: top, width, height, rx: Math.min(REGION_RADIUS, width / 2, height / 2) };
}

/**
 * 区域边框上离 point 最近的点（按直角矩形算，圆角不管）：引用主题的线画到这里。
 * 点在矩形外就夹进矩形；点在里面就投到最近的那条边上。
 */
export function nearestPointOnRect(point: GraphPoint, rect: { x: number; y: number; width: number; height: number }): GraphPoint {
  const left = rect.x, right = rect.x + rect.width, top = rect.y, bottom = rect.y + rect.height;
  const x = Math.max(left, Math.min(point.x, right));
  const y = Math.max(top, Math.min(point.y, bottom));
  if (x !== point.x || y !== point.y) return { x, y };
  const gaps = [point.x - left, right - point.x, point.y - top, bottom - point.y];
  const nearest = gaps.indexOf(Math.min(...gaps));
  if (nearest === 0) return { x: left, y: point.y };
  if (nearest === 1) return { x: right, y: point.y };
  if (nearest === 2) return { x: point.x, y: top };
  return { x: point.x, y: bottom };
}

/** 两个矩形之间的空隙小于 gap（含互相压住）就算相交；正好隔 gap 不算 */
export function rectsIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  gap = 0,
): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap
    && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}
