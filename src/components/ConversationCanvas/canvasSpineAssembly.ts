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
import { UNASSIGNED_ISLAND } from './constants';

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
 * 计算每个簇的「有效」所属岛（裸岛 id，无 'island:' 前缀）。
 *
 * 顶层簇取自身 islandId（为空或不在 knownIslandIds 内则归 UNASSIGNED_ISLAND，
 * 与 useIslandLayout.clustersByIsland 同口径）；子簇沿 parentClusterId 继承顶层祖先的归属。
 * 用于拖岛时把位移扇出给同岛成员节点（canvasDragSync.ts）。
 *
 * @param clusters 全量簇（跨岛）
 * @param knownIslandIds 当前范围内真实存在的岛 id 集合（store 的 islands 列表）
 */
export function computeClusterIslandMap(
  clusters: CanvasCluster[],
  knownIslandIds: Set<string>,
): Map<string, string> {
  const childrenOf = new Map<string, CanvasCluster[]>();
  for (const c of clusters) {
    if (c.parentClusterId == null) continue;
    const arr = childrenOf.get(c.parentClusterId);
    if (arr) arr.push(c); else childrenOf.set(c.parentClusterId, [c]);
  }
  const result = new Map<string, string>();
  for (const top of clusters) {
    if (top.parentClusterId != null) continue;
    const islandId = top.islandId && knownIslandIds.has(top.islandId) ? top.islandId : UNASSIGNED_ISLAND;
    const stack: CanvasCluster[] = [top];
    const seen = new Set<string>(); // 防环（父子链正常应为树，防御异常数据成环）
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (seen.has(cur.id)) continue;
      seen.add(cur.id);
      result.set(cur.id, islandId);
      for (const ch of childrenOf.get(cur.id) ?? []) stack.push(ch);
    }
  }
  return result;
}

/**
 * 为树形岛的可见簇生成 treeStation 节点对象。
 *
 * @param islandLayout 岛布局数据（含 stations、hiddenCounts）
 * @param clusters 该岛全部簇（含后代）
 * @param clusterById 簇 id → CanvasCluster 映射（算真实深度用）
 * @param clusterIslandMap 簇 id → 裸岛 id（computeClusterIslandMap 预算好的 Map；拖岛扇出用，可选）
 * @returns RF 节点对象数组
 */
export function buildStationNodes(
  islandLayout: IslandLayout | null,
  clusters: CanvasCluster[],
  clusterById: Map<string, CanvasCluster>,
  clusterIslandMap?: Map<string, string>,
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

  // 真实深度：沿 parentClusterId 上溯到根（带防环守卫）
  const depthOf = (id: string): number => {
    let depth = 0;
    const seen = new Set<string>([id]);
    let cur = clusterById.get(id);
    while (cur?.parentClusterId && clusterById.has(cur.parentClusterId) && !seen.has(cur.parentClusterId)) {
      seen.add(cur.parentClusterId);
      cur = clusterById.get(cur.parentClusterId);
      depth += 1;
    }
    return depth;
  };

  // 为每个簇生成 station 节点
  for (const cluster of clusters) {
    const stationCenter = islandLayout.stations.get(cluNodeId(cluster.id));
    if (!stationCenter) continue;

    const hasChildren = (childrenOf.get(cluster.id) ?? []).length > 0;
    const depth = depthOf(cluster.id);

    // RF position 是左上角，而 stationCenter 是圆心 → 按「实际渲染尺寸」回退半径：
    // 容器站点 22/20（TreeStationNode 实心圆），叶簇小圆点 10（尺寸错配会导致圆心偏移）
    const diameter = hasChildren ? (depth === 0 ? 22 : 20) : 10;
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
      zIndex: 3,
      data: {
        clusterId: cluster.id,
        cluster,
        hasChildren,
        depth,
        islandId: clusterIslandMap?.get(cluster.id),
      },
    });
  }

  return nodes;
}

/**
 * 为树形岛生成父→子树枝边 + 一级站点主干边。
 *
 * 树枝边 target = 子站点（`station:${childClusterId}` + 't-left'）——站点节点对每个可见簇都生成，
 * target 必存在。不再需要 headByCluKey 卡头重定向（旧平铺逻辑的特例）。
 *
 * @param islandLayout 岛布局数据（含 links）
 * @param clusters 该岛全部簇
 * @returns RF 边对象数组
 */
export function buildSpineEdges(
  islandLayout: IslandLayout | null,
  clusters: CanvasCluster[],
): Edge[] {
  if (!islandLayout?.links) return [];

  const edges: Edge[] = [];
  const SPINE_STROKE = 'color-mix(in srgb, var(--canvas-accent) 28%, transparent)';

  // 父→子树枝边。islandLayout.links 只含「已布局（可见）」的父子对，折叠子树天然不在其中。
  // type: 'spineElbow' = 电梯井 elbow 曲线（垂直干道 → 水平拐入，替换 bezier 扇形）。
  // target 现已改为子站点，不再重定向到卡头。
  for (const [parentNodeId, childNodeId] of islandLayout.links) {
    const parentClusterId = parentNodeId.replace(/^clu:/, '');
    const childClusterId = childNodeId.replace(/^clu:/, '');

    edges.push({
      id: `spine:${parentClusterId}→${childClusterId}`,
      source: `station:${parentClusterId}`,
      sourceHandle: 's-bottom',
      target: `station:${childClusterId}`,
      targetHandle: 't-left',
      type: 'spineElbow',
      selectable: false, focusable: false, deletable: false,
      style: { stroke: SPINE_STROKE, strokeWidth: 2 },
      zIndex: 0,
      data: { isSpineEdge: true, parentClusterId, childClusterId },
    });
  }

  // 一级主干边：按与布局同一排序（sortKey ?? createdAt）连接相邻顶层站点。
  // 折叠的顶层簇站点仍然在画布上 → 主干不断链（折叠只影响子树，不影响干线）。
  // 注意：clusters 是全局簇列表（跨岛），主干必须按岛分组后组内相连，否则会画出跨岛长线。
  const orderKey = (c: CanvasCluster) => c.sortKey ?? c.createdAt;
  const topByIsland = new Map<string, CanvasCluster[]>();
  for (const c of clusters) {
    if (c.parentClusterId != null) continue;
    const key = c.islandId ?? '__none__';
    const arr = topByIsland.get(key);
    if (arr) arr.push(c); else topByIsland.set(key, [c]);
  }
  for (const topLevel of topByIsland.values()) {
    topLevel.sort((a, b) => orderKey(a) - orderKey(b) || a.createdAt - b.createdAt);
    for (let i = 0; i < topLevel.length - 1; i++) {
      const cur = topLevel[i].id;
      const next = topLevel[i + 1].id;
      edges.push({
        id: `spine-trunk:${cur}→${next}`,
        source: `station:${cur}`,
        sourceHandle: 's-bottom',
        target: `station:${next}`,
        targetHandle: 't-top',
        type: 'straight',
        selectable: false, focusable: false, deletable: false,
        style: { stroke: SPINE_STROKE, strokeWidth: 2 },
        zIndex: 0,
        data: { isSpineTrunk: true },
      });
    }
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

  // 从 edge.data 读簇 id 判定（'card' 簇的 target 已重定向到卡头节点 id，不能再解析 'clu:' 前缀）
  const d = edge.data as { parentClusterId?: string; childClusterId?: string } | undefined;
  if (d?.parentClusterId && d?.childClusterId
    && lineageIds.has(d.parentClusterId) && lineageIds.has(d.childClusterId)) {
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
