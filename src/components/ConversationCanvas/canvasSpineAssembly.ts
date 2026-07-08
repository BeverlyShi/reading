/**
 * canvasSpineAssembly.ts — 树形干支脉络的 RF 节点/边装配（BEV-305）
 *
 * 纯函数层：从布局数据、簇数据、拓扑关系生成 React Flow 节点/边对象。
 * 零 Hook、零副作用，便于单测与复用。
 */

import type { Node, Edge } from '@xyflow/react';
import type { CanvasCluster } from '../../services/canvasService';
import type { IslandLayout } from './canvasIslands';
import { cluNodeId } from './canvasTree';

/**
 * 收集簇的祖先链（沿 parentClusterId 上溯到根）。
 * 用于血缘高亮、展开/折叠检查等。
 */
export function collectLineage(
  clusterId: string,
  clusterById: Map<string, CanvasCluster>,
): Set<string> {
  const lineage = new Set<string>();
  let cur: string | null = clusterId;
  const seen = new Set<string>();
  while (cur != null && !seen.has(cur)) {
    seen.add(cur);
    lineage.add(cur);
    const cluster = clusterById.get(cur);
    const nextCur: string | null = cluster?.parentClusterId ?? null;
    cur = nextCur && clusterById.has(nextCur) ? nextCur : null;
  }
  return lineage;
}

/**
 * 为树形岛的可见簇生成 treeStation 节点对象。
 *
 * @param islandLayout 岛布局数据（含 stations、hiddenCounts）
 * @param clusters 该岛全部簇（含后代）
 * @param _clusterById 簇 id → CanvasCluster 映射（保留用于将来扩展）
 * @returns RF 节点对象数组
 */
export function buildStationNodes(
  islandLayout: IslandLayout | null,
  clusters: CanvasCluster[],
  _clusterById: Map<string, CanvasCluster>,
): Node[] {
  if (!islandLayout?.stations) return [];

  const nodes: Node[] = [];
  const childrenOf = new Map<string, CanvasCluster[]>();

  // 构建子簇映射
  for (const c of clusters) {
    if (c.parentClusterId != null) {
      const arr = childrenOf.get(c.parentClusterId);
      if (arr) arr.push(c);
      else childrenOf.set(c.parentClusterId, [c]);
    }
  }

  // 为每个簇生成 station 节点
  for (const cluster of clusters) {
    const stationCenter = islandLayout.stations.get(cluNodeId(cluster.id));
    if (!stationCenter) continue;

    const hasChildren = (childrenOf.get(cluster.id) ?? []).length > 0;
    const depth = cluster.parentClusterId == null ? 0 : 1; // 简化：仅二级

    // RF position 是左上角，而 stationCenter 是圆心，所以需要减去半径
    const diameter = depth === 0 ? 22 : 20;
    const radius = diameter / 2;
    const rfPosition = {
      x: stationCenter.x - radius,
      y: stationCenter.y - radius,
    };

    nodes.push({
      id: `station:${cluster.id}`,
      type: 'treeStation',
      position: rfPosition,
      draggable: false,
      selectable: false,
      data: {
        clusterId: cluster.id,
        cluster,
        hasChildren,
        depth,
      },
    });
  }

  return nodes;
}

/**
 * 为树形岛生成父→子树枝边 + 一级站点主干边。
 *
 * @param islandLayout 岛布局数据（含 links）
 * @param clusters 该岛全部簇
 * @param _clusterById 簇 id → CanvasCluster 映射（保留用于将来扩展）
 * @returns RF 边对象数组
 */
export function buildSpineEdges(
  islandLayout: IslandLayout | null,
  clusters: CanvasCluster[],
  _clusterById: Map<string, CanvasCluster>,
): Edge[] {
  if (!islandLayout?.links) return [];

  const edges: Edge[] = [];
  const collapsedIds = new Set(clusters.filter(c => c.collapsed).map(c => c.id));
  const topLevel = new Map<string, CanvasCluster>(); // 一级簇列表（顺序）

  // 收集一级簇
  for (const c of clusters) {
    if (c.parentClusterId == null) {
      topLevel.set(c.id, c);
    }
  }

  // 父→子树枝边（islandLayout.links 已过滤折叠的后代）
  for (const [parentNodeId, childNodeId] of islandLayout.links) {
    // islandLayout.links 的 id 已带 cluNodeId 前缀（'clu:...'），需要剥离以查询 collapsed 状态
    const parentClusterId = parentNodeId.replace(/^clu:/, '');
    const childClusterId = childNodeId.replace(/^clu:/, '');

    if (collapsedIds.has(parentClusterId)) continue; // 折叠簇的连线不生成

    const parentNode = `station:${parentClusterId}`;
    const childNode = childNodeId; // 已是 cluNodeId 格式

    edges.push({
      id: `spine:${parentClusterId}→${childClusterId}`,
      source: parentNode,
      sourceHandle: 's-bottom', // 站点下方出
      target: childNode,
      targetHandle: 't-top', // 卡头上方入
      type: 'bezier',
      style: {
        stroke: 'color-mix(in srgb, var(--canvas-accent) 28%, transparent)',
        strokeWidth: 2,
      },
      markerEnd: undefined,
      data: { isSpineEdge: true },
    });
  }

  // 一级站点主干边（顶层相邻簇间连线）
  const topLevelIds = Array.from(topLevel.keys());
  for (let i = 0; i < topLevelIds.length - 1; i++) {
    const cur = topLevelIds[i];
    const next = topLevelIds[i + 1];
    if (collapsedIds.has(cur) || collapsedIds.has(next)) continue;

    edges.push({
      id: `spine-trunk:${cur}→${next}`,
      source: `station:${cur}`,
      sourceHandle: 's-bottom', // 当前站点下方出
      target: `station:${next}`,
      targetHandle: 't-top', // 下一站点上方入
      type: 'straight',
      style: {
        stroke: 'color-mix(in srgb, var(--canvas-accent) 28%, transparent)',
        strokeWidth: 2,
      },
      markerEnd: undefined,
      data: { isSpineTrunk: true },
    });
  }

  return edges;
}

/**
 * 应用血缘高亮到边（用于 C4 高亮效果）。
 */
export function applyLineageHighlightToEdge(
  edge: Edge,
  lineageIds: Set<string> | null | undefined,
): Edge {
  if (!lineageIds) return edge;

  // 检查两端是否在血缘链上
  const sourceInLineage = edge.source.startsWith('station:')
    ? lineageIds.has(edge.source.replace('station:', ''))
    : false;
  const targetInLineage = edge.target.startsWith('clu:')
    ? lineageIds.has(edge.target.replace('clu:', ''))
    : false;

  if (sourceInLineage && targetInLineage) {
    return {
      ...edge,
      style: {
        ...edge.style,
        stroke: 'color-mix(in srgb, var(--canvas-accent) 70%, transparent)',
        strokeWidth: 2.5,
      },
    };
  }

  return edge;
}
