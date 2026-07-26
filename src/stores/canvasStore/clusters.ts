/** canvasStore/clusters.ts — 簇位置/标题/结论/板块/折叠态 + 删整簇（落库 + 同步内存）。 */
import * as svc from '@/services/canvasService';
import type { CanvasEdge } from '@/services/canvasService';
import type { CanvasSlice, CanvasStore } from './types';

type ClustersSlice = Pick<CanvasStore,
  | 'updateClusterPosition' | 'updateClusterTitle' | 'updateClusterHeadline'
  | 'insertCardSection' | 'setClusterExpanded' | 'setClusterCollapsed' | 'removeCluster'>;

export const createClustersSlice: CanvasSlice<ClustersSlice> = (set, get) => ({
  updateClusterPosition: async (clusterId, x, y, locked = true) => {
    // 难点2 写侧：project 镜头坐标写 canvas_layout（绝对），book 镜头写列；内存更新两镜头一致
    const scope = get().scope;
    if (scope?.kind === 'project') await svc.upsertLayout(scope, 'cluster', clusterId, x, y, locked);
    else await svc.updateClusterPosition(clusterId, x, y, locked);
    set(state => ({
      clusters: state.clusters.map(c =>
        c.id === clusterId ? { ...c, positionX: x, positionY: y, positionLocked: locked } : c),
    }));
  },

  updateClusterTitle: async (clusterId, title) => {
    const next = title.trim() || null;
    await svc.updateClusterTitle(clusterId, title);
    set(state => ({
      clusters: state.clusters.map(c => c.id === clusterId ? { ...c, title: next } : c),
      // BEV-174：用户改了新簇主题 → 视为已接受，撤掉「新」标
      ...(state.recentClusterId === clusterId ? { recentClusterId: null } : {}),
    }));
  },

  updateClusterHeadline: async (clusterId, headline) => {
    const next = headline.trim() || null;
    await svc.updateClusterHeadline(clusterId, headline);
    set(state => ({
      clusters: state.clusters.map(c => c.id === clusterId ? { ...c, headline: next } : c),
    }));
  },

  insertCardSection: async (node, reorder) => {
    await svc.insertNode(node);
    await svc.updateNodeOrderIndexes(reorder);
    const shift = new Map(reorder.map(p => [p.id, p.orderIndex]));
    set(state => ({
      nodes: [
        ...state.nodes.map(n => (shift.has(n.id) ? { ...n, orderIndex: shift.get(n.id)! } : n)),
        node,
      ],
    }));
  },

  // 结论卡折叠态：先落库再乐观更新。簇尺寸随 cardExpanded 变 → 触发岛布局重排（同岛其他卡顺移）。
  setClusterExpanded: async (clusterId, expanded) => {
    await svc.updateClusterExpanded(clusterId, expanded);
    set(state => ({
      clusters: state.clusters.map(c => c.id === clusterId ? { ...c, cardExpanded: expanded } : c),
    }));
  },

  // 树折叠态：先落库再乐观更新。collapsed=true 时子簇全隐藏 → 岛布局重排。
  setClusterCollapsed: async (clusterId, collapsed) => {
    await svc.updateClusterCollapsed(clusterId, collapsed);
    set(state => ({
      clusters: state.clusters.map(c => c.id === clusterId ? { ...c, collapsed } : c),
    }));
  },

  removeCluster: async (clusterId) => {
    await svc.deleteCluster(clusterId);
    set(state => {
      const nodeIds = new Set(state.nodes.filter(n => n.clusterId === clusterId).map(n => n.id));
      // 端点命中即删：簇内节点为端点（kind=node）、或该簇本身为端点（kind=cluster，BEV-154）
      const hits = (kind: CanvasEdge['sourceKind'], id: string) =>
        (kind === 'node' && nodeIds.has(id)) || (kind === 'cluster' && id === clusterId);
      const clusters = state.clusters.filter(c => c.id !== clusterId);
      // 空岛回收（与 svc.deleteCluster 同规则的内存镜像）：删掉的若是岛里最后一张卡，该岛已空 →
      // 从内存移除，否则残留一个「0 簇」空壳岛直到下次重载。
      const removedIslandId = state.clusters.find(c => c.id === clusterId)?.islandId ?? null;
      const islandNowEmpty = removedIslandId != null && !clusters.some(c => c.islandId === removedIslandId);
      return {
        clusters,
        nodes: state.nodes.filter(n => n.clusterId !== clusterId),
        edges: state.edges.filter(e =>
          !hits(e.sourceKind, e.sourceNodeId) && !hits(e.targetKind, e.targetNodeId)),
        ...(islandNowEmpty ? { islands: state.islands.filter(i => i.id !== removedIslandId) } : {}),
        ...(state.recentClusterId === clusterId ? { recentClusterId: null } : {}),
      };
    });
  },

});
