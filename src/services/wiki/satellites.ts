import type { GraphPositions, RelationMap, RelationMapNodeType } from './relationMapTypes';

/**
 * 卫星排在原文胶囊正下方一行（原文画成 22 高的白色胶囊后，绕着图形一圈的槽位会被胶囊盖住）：
 * 第一行离中心 18（胶囊下沿 11 + 留 4 + 小点半径），点距 9、一行最多 8 个居中排开，再多往下一行。
 */
const ROW_OFFSET = 18;
const DOT_GAP = 9;
const PER_ROW = 8;

/**
 * 摘录只出自一篇原文：它不是自由节点，贴在原文旁边画成小卫星。
 * 返回卫星 nodeId → 它的原文 nodeId（取 kind 'book' 的关系；没有原文的不算卫星）
 */
export function satelliteBookOf(graph: RelationMap): Map<string, string> {
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const result = new Map<string, string>();
  for (const edge of graph.edges) {
    for (const relation of edge.relations) {
      if (relation.kind !== 'book' || result.has(relation.source)) continue;
      const type = types.get(relation.source);
      if (type === 'excerpt' && types.get(relation.target) === 'book') result.set(relation.source, relation.target);
    }
  }
  return result;
}

/**
 * 卫星的派生坐标（只含卫星）。同一篇原文的卫星按标题排序，在原文胶囊下方从左到右排成行（每行最多 8 个、居中）；
 * 原文没有坐标时卫星也没有。坐标与节点一样以图形中心下方 8px 为准，所以卫星坐标 = 原文坐标 + 偏移。
 */
export function satellitePositions(graph: RelationMap, positions: GraphPositions): GraphPositions {
  const books = satelliteBookOf(graph);
  const groups = new Map<string, typeof graph.nodes>();
  for (const node of graph.nodes) {
    const book = books.get(node.id);
    if (!book || !positions[book]) continue;
    const list = groups.get(book);
    if (list) list.push(node); else groups.set(book, [node]);
  }
  const result: GraphPositions = {};
  for (const [book, list] of groups) {
    const origin = positions[book];
    list.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    list.forEach((node, i) => {
      const row = Math.floor(i / PER_ROW);
      const inRow = Math.min(PER_ROW, list.length - row * PER_ROW);
      const col = i % PER_ROW;
      result[node.id] = { x: origin.x + (col - (inRow - 1) / 2) * DOT_GAP, y: origin.y + ROW_OFFSET + row * DOT_GAP };
    });
  }
  return result;
}

/**
 * 文字按缩放分层：原文始终显示，主题总结 ≥0.5，卫星 ≥1.3；
 * 概念 / 实体 / 摘录默认不出字——悬停、被点亮的邻居、聚焦区域内、未归类软区里由调用处覆盖
 */
export function labelVisibleAt(type: RelationMapNodeType, scale: number, satellite: boolean): boolean {
  if (satellite) return scale >= 1.3;
  switch (type) {
    case 'book': return true;
    case 'output': return scale >= 0.5;
    default: return false;
  }
}
