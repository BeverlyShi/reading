import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from './graphNodeMetrics';
import type { GraphPoint, RelationMap } from './relationMapTypes';

/** 区域四边在成员外接框之外再留的边距 */
const REGION_PADDING = 36;
const REGION_MIN_WIDTH = 160;
const REGION_MIN_HEIGHT = 112;
const REGION_MAX_RADIUS = 64;

/**
 * 每个节点所在 / 有关的主题。主题对原文与总结是「包含」：
 * 原文看主题页头 book_ids（主题 → 书的 book 边），挂主题的总结看 parent（主题 → 总结），
 * 内容总结与摘录跟着它的原文走；概念 / 实体不属于主题，「有关」由引用推算——
 * 主题的总结在正文里链接了它，或它出自主题收录的原文。概念 / 实体在这里给出全部有关的主题。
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
    const outputs = new Set<string>();
    for (const relation of relations) {
      if (relation.source !== topic.id) continue;
      if (relation.kind === 'book' && types.get(relation.target) === 'book') books.add(relation.target);
      if (relation.kind === 'parent' && types.get(relation.target) === 'output') outputs.add(relation.target);
    }
    for (const id of [...books, ...outputs]) add(id, topic.id);
    for (const relation of relations) {
      const type = types.get(relation.source);
      if (relation.kind === 'book' && books.has(relation.target) && type !== 'question') add(relation.source, topic.id);
      if (relation.kind === 'link' && outputs.has(relation.source)) {
        const target = types.get(relation.target);
        if (target === 'concept' || target === 'entity') add(relation.target, topic.id);
      }
    }
  }
  return result;
}

/** 主题 → 区域成员。概念 / 实体只与一个主题有关才算进去，与多个主题有关的停在区域之间 */
export function topicMembers(graph: RelationMap): Map<string, Set<string>> {
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const result = new Map<string, Set<string>>();
  for (const node of graph.nodes) if (node.type === 'question') result.set(node.id, new Set());
  for (const [nodeId, topics] of nodeTopics(graph)) {
    const type = types.get(nodeId);
    if ((type === 'concept' || type === 'entity') && topics.length !== 1) continue;
    for (const topicId of topics) result.get(topicId)?.add(nodeId);
  }
  return result;
}

/** 区域矩形：成员节点框（以坐标为中心的整格节点）的外接框再加边距，不足最小尺寸时以中心撑开；没有成员就以主题自己的坐标为中心 */
export function topicRegionRect(points: GraphPoint[], anchor: GraphPoint): { x: number; y: number; width: number; height: number; rx: number } {
  const all = points.length ? points : [anchor];
  let left = Math.min(...all.map(p => p.x)) - GRAPH_NODE_WIDTH / 2 - REGION_PADDING;
  let right = Math.max(...all.map(p => p.x)) + GRAPH_NODE_WIDTH / 2 + REGION_PADDING;
  let top = Math.min(...all.map(p => p.y)) - GRAPH_NODE_HEIGHT / 2 - REGION_PADDING;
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
  return { x: left, y: top, width, height, rx: Math.min(REGION_MAX_RADIUS, width / 2, height / 2) };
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
