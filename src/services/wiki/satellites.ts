import type { GraphPositions, RelationMap, RelationMapNodeType } from './relationMapTypes';

/** 槽位角度（度）：0 = 正右，顺时针为正，围绕原文图形中心排开 */
const SLOT_ANGLES = [-60, -20, 20, -100, -140, 60, -180, 100];
const INNER_RADIUS = 20;
const OUTER_RADIUS = 34;

/**
 * 内容总结与摘录只出自一篇原文：它们不是自由节点，贴在原文旁边画成小卫星。
 * 返回卫星 nodeId → 它的原文 nodeId（取 kind 'book' 的关系；没有原文的不算卫星）
 */
export function satelliteBookOf(graph: RelationMap): Map<string, string> {
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const result = new Map<string, string>();
  for (const edge of graph.edges) {
    for (const relation of edge.relations) {
      if (relation.kind !== 'book' || result.has(relation.source)) continue;
      const type = types.get(relation.source);
      if ((type === 'source' || type === 'excerpt') && types.get(relation.target) === 'book') result.set(relation.source, relation.target);
    }
  }
  return result;
}

/**
 * 卫星的派生坐标（只含卫星）。同一篇原文的卫星按「内容总结在前，摘录按标题排序在后」占槽位：
 * 前 8 个半径 20，从第 9 个起半径 34、角度同序循环；原文没有坐标时卫星也没有。
 * 坐标与节点一样以图形中心下方 8px 为准，所以卫星坐标 = 原文坐标 + 槽位偏移。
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
    list.sort((a, b) => (a.type === b.type ? 0 : a.type === 'source' ? -1 : 1) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    list.forEach((node, i) => {
      const angle = SLOT_ANGLES[i % SLOT_ANGLES.length] * Math.PI / 180;
      const radius = i < SLOT_ANGLES.length ? INNER_RADIUS : OUTER_RADIUS;
      result[node.id] = { x: origin.x + Math.cos(angle) * radius, y: origin.y + Math.sin(angle) * radius };
    });
  }
  return result;
}

/**
 * 文字按缩放分层：原文始终显示，主题总结 ≥0.45，概念 / 实体 ≥0.8，卫星 ≥1.3；悬停或聚焦由调用处覆盖。
 * 找不到原文、没贴成卫星的内容总结按主题总结算，摘录按概念算
 */
export function labelVisibleAt(type: RelationMapNodeType, scale: number, satellite: boolean): boolean {
  if (satellite) return scale >= 1.3;
  switch (type) {
    case 'output':
    case 'source': return scale >= 0.45;
    case 'concept':
    case 'entity':
    case 'excerpt': return scale >= 0.8;
    default: return true;
  }
}
