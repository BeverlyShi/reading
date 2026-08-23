/**
 * canvasStore/_legacyDragPlan.ts — 临时过渡：老画布（岛/簇/节点）留在 store 里的拖动落子
 * 与批量删除快照所需的类型与纯函数。
 *
 * 原文件是 components/ConversationCanvas/canvasDragApplyPlan.ts 与 canvasBatchDelete.ts，
 * 随画布目录清理（批 1）删除；structure.ts 反向依赖它们，故把最小必要部分搬进 store 目录，
 * 让 store 自洽。批 2 随 canvasStore 整体删除。
 */
import { clusterOrder } from '@/services/canvas/order';
import type { CanvasCluster, CanvasEdge, CanvasIsland, CanvasNode } from '@/services/canvasService';

/** 拖动落子执行计划（原 canvasDragApplyPlan.ts）。 */
export interface DropPlan {
  /** 重新指定父簇 */
  reparent: Array<{ clusterId: string; parentClusterId: string | null }>;
  /** 跨岛时重新指定岛 */
  reassignIsland: Array<{ clusterId: string; islandId: string | null }>;
  /** 调整排序键 */
  sortKeys: Array<{ clusterId: string; sortKey: number }>;
  /** 源是单簇岛且落进别的簇时删源岛 */
  deleteSourceIslandId: string | null;
  /** 游离卡落空白时的移动目标位置 */
  moveIslandTo: { islandId: string; x: number; y: number } | null;
  /** 岛内普通簇拖出岛盒子 → 弹出成独立岛（落点坐标） */
  ejectToNewIsland?: { clusterId: string; x: number; y: number } | null;
  /** 落为子级且目标簇处于折叠态时自动展开 */
  expandClusterId?: string | null;
}

/**
 * 快照接口（原 canvasBatchDelete.ts）：包含将被删除的岛及其全部内容（簇/节点/边）。
 */
export interface BatchDeleteSnapshot {
  /** 被删除的全部岛 */
  islands: CanvasIsland[];
  /** 被删除的全部簇（含子簇；父簇优先于子簇排列，恢复时按序插入） */
  clusters: CanvasCluster[];
  /** 被删除的全部节点 */
  nodes: CanvasNode[];
  /** 端点任一侧属于被删节点的边（去重） */
  edges: CanvasEdge[];
  /** 待逐个删除的顶层簇 id（按遍历序） */
  topLevelClusterIds: string[];
}

/**
 * 从岛集合出发，沿 islandId 递归收集该岛的全部簇（含嵌套）；
 * 返回拍平的簇列表，父簇优先于子簇排列（DFS pre-order）。
 */
function collectClustersByIsland(
  islandId: string,
  clusters: CanvasCluster[],
  visited = new Set<string>(),
): CanvasCluster[] {
  const result: CanvasCluster[] = [];

  const topLevel = clusters.filter(c => c.islandId === islandId && !c.parentClusterId)
    .sort(clusterOrder);

  for (const cluster of topLevel) {
    if (visited.has(cluster.id)) continue;
    visited.add(cluster.id);
    result.push(cluster);
    result.push(...collectChildClusters(cluster.id, clusters, visited));
  }

  return result;
}

/** 递归收集某簇的所有直接和间接子簇（DFS pre-order）。 */
function collectChildClusters(
  parentId: string,
  clusters: CanvasCluster[],
  visited: Set<string>,
): CanvasCluster[] {
  const result: CanvasCluster[] = [];
  const children = clusters.filter(c => c.parentClusterId === parentId)
    .sort(clusterOrder);

  for (const child of children) {
    if (visited.has(child.id)) continue;
    visited.add(child.id);
    result.push(child);
    result.push(...collectChildClusters(child.id, clusters, visited));
  }

  return result;
}

/**
 * 构建批量删除快照：从选中的岛 id 集合出发，收集全部被删内容。
 */
export function collectBatchDeleteSnapshot(
  islandIds: string[],
  state: { islands: CanvasIsland[]; clusters: CanvasCluster[]; nodes: CanvasNode[]; edges: CanvasEdge[] },
): BatchDeleteSnapshot {
  const islandMap = new Map(state.islands.map(i => [i.id, i]));

  // 1) 收集将被删的岛
  const islands: CanvasIsland[] = [];
  for (const id of islandIds) {
    const island = islandMap.get(id);
    if (island) islands.push(island);
  }

  // 2) 收集全部被删簇（从各岛沿 islandId）
  const clusters: CanvasCluster[] = [];
  const deletedClusterIds = new Set<string>();
  const visited = new Set<string>();

  for (const id of islandIds) {
    const islandClusters = collectClustersByIsland(id, state.clusters, visited);
    for (const cluster of islandClusters) {
      deletedClusterIds.add(cluster.id);
    }
    clusters.push(...islandClusters);
  }

  // 3) 收集全部被删节点
  const nodes: CanvasNode[] = [];
  const deletedNodeIds = new Set<string>();
  for (const node of state.nodes) {
    if (node.clusterId && deletedClusterIds.has(node.clusterId)) {
      nodes.push(node);
      deletedNodeIds.add(node.id);
    }
  }

  // 4) 收集相关边（端点任一侧属于被删节点的边）
  const edges: CanvasEdge[] = [];
  const seenEdgeIds = new Set<string>();
  for (const edge of state.edges) {
    if (seenEdgeIds.has(edge.id)) continue;

    const sourceHit = edge.sourceKind === 'node' && deletedNodeIds.has(edge.sourceNodeId)
                   || edge.sourceKind === 'cluster' && deletedClusterIds.has(edge.sourceNodeId);
    const targetHit = edge.targetKind === 'node' && deletedNodeIds.has(edge.targetNodeId)
                   || edge.targetKind === 'cluster' && deletedClusterIds.has(edge.targetNodeId);

    if (sourceHit || targetHit) {
      edges.push(edge);
      seenEdgeIds.add(edge.id);
    }
  }

  // 5) 逐个顶层簇待删（按拍平序）
  const topLevelClusterIds: string[] = [];
  for (const cluster of clusters) {
    if (!cluster.parentClusterId) topLevelClusterIds.push(cluster.id);
  }

  return { islands, clusters, nodes, edges, topLevelClusterIds };
}
