/**
 * canvas/clusterSnapshot.ts — 簇快照：拍下「动作之前的样子」，撤销时按它写回。
 *
 * 拍快照（snapshotCluster）从内存画布读一个簇连节点带端点边；回滚（restoreClusterSnapshot）
 * 把这份快照重新写进画布。两头都不碰 UI 状态——删当前簇、清空岛、toast、React state
 * 由调用方（ChatPanel 的撤销流程）自己编排，本层只管纯数据。
 */

import type { CanvasCluster, CanvasNode, CanvasEdge } from './types';

// BEV-174：提炼即落地——取消对话内「试衣间草图」，提炼结果直接进画布。
// 一次「撤销此次」所需的内存快照（单槽，仅记最近一次提炼）：
// replaced 非空 = 这次提炼覆盖了同源消息的旧簇，撤销时把旧簇连节点带边复原；为空则撤销即净删新簇。
// 注意：快照只带 cluster.islandId 链，不带岛对象——原岛若已被「空岛回收」删掉，还原簇按未分组
// 渲染（useIslandLayout 对悬空 island_id 安全降级），撤销时复建原岛属后续增强、不在本层。
export type ClusterSnapshot = { cluster: CanvasCluster; nodes: CanvasNode[]; edges: CanvasEdge[] };

/** 拍快照的输入：内存画布的三张表（canvasStore 的 state 天然满足）。 */
export interface CanvasSnapshotSource {
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

/** 回滚要用的写入口（canvasStore 的 addCluster，注入进来以免本层依赖 store）。 */
export interface ClusterRestoreDeps {
  addCluster: (
    cluster: CanvasCluster, nodes: CanvasNode[], edges: CanvasEdge[], opts?: { markRecent?: boolean },
  ) => Promise<void>;
}

/** 给一个簇拍快照：簇本身 + 簇内节点 + 任一端落在该簇/簇内节点上的边。 */
export function snapshotCluster(st: CanvasSnapshotSource, cid: string): ClusterSnapshot {
  const cluster = st.clusters.find(c => c.id === cid)!;
  const nodes = st.nodes.filter(n => n.clusterId === cid);
  const nodeIds = new Set(nodes.map(n => n.id));
  const hit = (kind: CanvasEdge['sourceKind'], idv: string) =>
    (kind === 'node' && nodeIds.has(idv)) || (kind === 'cluster' && idv === cid);
  const edges = st.edges.filter(e => hit(e.sourceKind, e.sourceNodeId) || hit(e.targetKind, e.targetNodeId));
  return { cluster, nodes, edges };
}

/**
 * 按快照写回画布（连节点带边）。复原的簇不标「新」。
 * islandId：传入则覆盖快照里的岛——快照里的原岛可能已被 regroup 删掉，避免悬空引用。
 * 调用方需要先删掉当前那一份的，自己删（各处的容错纪律不同，不收进本层）。
 */
export async function restoreClusterSnapshot(
  snap: ClusterSnapshot, deps: ClusterRestoreDeps, opts: { islandId?: string | null } = {},
): Promise<void> {
  const cluster = opts.islandId !== undefined ? { ...snap.cluster, islandId: opts.islandId } : snap.cluster;
  await deps.addCluster(cluster, snap.nodes, snap.edges, { markRecent: false });
}
