/**
 * canvasNodeDelete.ts — 节点删除纯逻辑（零 React 依赖，可单测）
 *
 * 处理「删除簇（节点）」功能：删除指定簇及其内容，直接子簇提升到岛顶层沉底待归位。
 * 包含：快照构建、子簇提升计划生成、恢复逻辑。
 */

import { clusterOrder, clusterOrderKey } from '@/services/canvas/order';
import type { CanvasCluster, CanvasNode, CanvasEdge } from '@/services/canvasService';

/**
 * 节点删除快照：捕获被删簇及其数据、以及直接子簇状态。
 */
export interface NodeDeleteSnapshot {
  /** 被删簇的完整行数据 */
  cluster: CanvasCluster;
  /** 被删簇内的全部节点 */
  memberNodes: CanvasNode[];
  /** 端点涉及被删簇节点或簇本身的边 */
  touchingEdges: CanvasEdge[];
  /** 直接子簇的原始状态（仅保留还原所需字段） */
  childStates: Array<{
    id: string;
    islandId: string | null;
    parentClusterId: string | null;
    sortKey?: number | null;
  }>;
}

/**
 * 构建删除快照：捕获被删簇及其全部成员、牵涉边、直接子簇状态。
 *
 * @param cluster 被删簇
 * @param nodes 全部节点数组（用于过滤该簇的成员节点）
 * @param edges 全部边数组（用于过滤牵涉该簇的边）
 * @param clusters 全部簇数组（用于过滤直接子簇）
 */
export function buildNodeDeleteSnapshot(
  cluster: CanvasCluster,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  clusters: CanvasCluster[],
): NodeDeleteSnapshot {
  // 被删簇的全部成员节点
  const memberNodes = nodes.filter(n => n.clusterId === cluster.id);

  // 端点涉及该簇成员节点的边
  const memberNodeIds = new Set(memberNodes.map(n => n.id));
  const touchingEdges = edges.filter(e =>
    (e.sourceKind === 'node' && memberNodeIds.has(e.sourceNodeId ?? '')) ||
    (e.targetKind === 'node' && memberNodeIds.has(e.targetNodeId ?? '')) ||
    (e.sourceKind === 'cluster' && e.sourceNodeId === cluster.id) ||
    (e.targetKind === 'cluster' && e.targetNodeId === cluster.id)
  );

  // 直接子簇：parentClusterId == cluster.id
  const directChildren = clusters.filter(c => c.parentClusterId === cluster.id);
  const childStates = directChildren.map(c => ({
    id: c.id,
    islandId: c.islandId,
    parentClusterId: c.parentClusterId,
    sortKey: c.sortKey,
  }));

  return {
    cluster: { ...cluster },
    memberNodes,
    touchingEdges,
    childStates,
  };
}

/**
 * 子簇提升计划：计算直接子簇的新 sortKey（排在岛内顶层末尾，沉底待归位）。
 *
 * @param clusters 全部簇数组
 * @param deletedClusterId 被删簇 id
 * @param islandId 该簇所属岛的 id
 * @returns 提升计划数组：[{ id: 子簇id, newSortKey: 浮点数 }]
 */
export function planChildPromotion(
  clusters: CanvasCluster[],
  deletedClusterId: string,
  islandId: string,
): Array<{ id: string; newSortKey: number }> {
  // 获取直接子簇
  const directChildren = clusters.filter(c => c.parentClusterId === deletedClusterId);
  if (directChildren.length === 0) return [];

  // 排序键 orderKey = sortKey ?? createdAt；取岛内顶层（排除被删簇本身）最大 orderKey
  const topLevelClusters = clusters.filter(
    c => c.islandId === islandId && c.parentClusterId === null && c.id !== deletedClusterId,
  );
  let maxOrderKey = 0;
  for (const c of topLevelClusters) {
    // 共享比较器同口径：sortKey 缺失回退 createdAt（毫秒大数），
    // 否则沉底序号会小于 createdAt 兜底的簇、插到它前面
    const orderKey = clusterOrderKey(c);
    if (Number.isFinite(orderKey) && orderKey > maxOrderKey) maxOrderKey = orderKey;
  }

  // 直接子簇按原顺序（sortKey 优先、缺失回退 createdAt）
  const sorted = [...directChildren].sort(clusterOrder);

  // 计划：从 maxOrderKey + 1 起递增，防御非法 sortKey
  const plan: Array<{ id: string; newSortKey: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const newSortKey = maxOrderKey + 1 + i;
    if (Number.isFinite(newSortKey)) {
      plan.push({ id: sorted[i].id, newSortKey });
    }
  }

  return plan;
}

/**
 * 恢复计划：检查快照中哪些对象在当前系统中仍然存在。
 * 返回 { canRestore: bool, issues: string[] }。
 * 用于撤销时判断是否能完整恢复——丢失的子簇/节点/边不强制恢复，防止 data inconsistency。
 */
export interface RestorePlan {
  canRestore: boolean;
  skippedIds: Set<string>; // 消失的子簇 id
}

export function planDeleteRestore(snapshot: NodeDeleteSnapshot, currentClusters: CanvasCluster[]): RestorePlan {
  const currentIds = new Set(currentClusters.map(c => c.id));
  const skippedIds = new Set<string>();

  // 检查直接子簇是否还存在
  for (const state of snapshot.childStates) {
    if (!currentIds.has(state.id)) {
      skippedIds.add(state.id);
    }
  }

  return { canRestore: true, skippedIds };
}
