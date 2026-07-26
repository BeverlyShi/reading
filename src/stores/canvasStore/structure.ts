/** canvasStore/structure.ts — 岛层级重构：解散/撤销、删节点行/撤销、批量删/恢复、卡片拖放落子（均带快照撤销）。 */
import * as svc from '@/services/canvasService';
import type { CanvasCluster } from '@/services/canvasService';
import { orderIslandClusters, buildScatterPositions, buildDisbandSnapshot, planRestore } from '../canvasDisband';
import { buildNodeDeleteSnapshot, planChildPromotion, planDeleteRestore, type NodeDeleteSnapshot } from '../canvasNodeDelete';
import { buildEjectSnapshot, collectSubtreeIds, type EjectSnapshot } from '../canvasEject';
import type { DropPlan } from '@/components/ConversationCanvas/canvasDragApplyPlan';
import { collectBatchDeleteSnapshot, type BatchDeleteSnapshot } from '@/components/ConversationCanvas/canvasBatchDelete';
import type { CanvasSlice, CanvasStore } from './types';

type StructureSlice = Pick<CanvasStore,
  | 'disbandIsland' | 'undoDisband' | 'deleteNodeRow' | 'undoNodeDelete'
  | 'batchDeleteIslands' | 'restoreBatchDelete' | 'applyCardDrop'
  | 'ejectClusterToNewIsland' | 'undoEject'>;

export const createStructureSlice: CanvasSlice<StructureSlice> = (set, get) => ({
  disbandIsland: async (islandId) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return {};

    const island = state.islands.find(i => i.id === islandId);
    if (!island) return {}; // 岛不存在

    const islandClusters = state.clusters.filter(c => c.islandId === islandId);
    if (islandClusters.length < 2) return null; // 簇总数<2 不拆

    // 声明在 try 外，以在 catch 中也能返回已建的新岛 id
    const newIslandIds: string[] = [];
    try {
      // 快照源岛及其簇状态
      const snapshot = buildDisbandSnapshot(island, state.clusters);

      // 树序拍平
      const ordered = orderIslandClusters(state.clusters, islandId);

      // 生成散落坐标（基于源岛位置）
      const positions = buildScatterPositions(island.positionX, island.positionY, ordered.length);

      // 树序逐 cluster：建新岛 → 搬簇 → 拍平层级
      for (let i = 0; i < ordered.length; i++) {
        const cluster = ordered[i];
        const pos = positions[i];

        // 建新岛（散落坐标、positionLocked=false、title=cluster.title）
        const newIsland = await svc.createIslandForCluster(scope, cluster.id, cluster.title || '未命名', {
          x: pos.x,
          y: pos.y,
          positionLocked: false,
        });
        newIslandIds.push(newIsland.id);

        // 清空 parent_cluster_id（拍平）
        await svc.updateClusterParent(cluster.id, null);

        // 设 sort_key=遍历序
        await svc.updateClusterSortKey(cluster.id, i);
      }

      // 删源岛
      await svc.deleteIsland(islandId);

      // 重读对齐
      await get().loadScope(scope);

      // 置 flash 集合（1600ms 脉冲）
      set(s => {
        const next = new Set(s.flashClusterIds ?? new Set());
        for (const cid of ordered.map(c => c.id)) next.add(cid);
        return { flashClusterIds: next };
      });
      setTimeout(() => {
        set(s => {
          const next = new Set(s.flashClusterIds ?? new Set());
          for (const cid of ordered.map(c => c.id)) next.delete(cid);
          return { flashClusterIds: next };
        });
      }, 1600);

      return { snapshot, movedCount: ordered.length, newIslandIds };
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.error('[canvas] 解散岛失败:', error);
      // Best-effort 重读对齐，避免 DB 已部分变更而内存镜像停留在旧状态
      try {
        if (scope) await get().loadScope(scope);
      } catch (loadErr) {
        console.warn('[canvas] 失败恢复时重读对齐失败:', loadErr);
      }
      // 失败也返回快照与新建岛 id，供撤销恢复
      return { snapshot: buildDisbandSnapshot(island, state.clusters), newIslandIds, error };
    }
  },

  undoDisband: async (snapshot, newIslandIds) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return { skippedCount: 0 };

    try {
      const plan = planRestore(snapshot, state.clusters);
      const newIds = new Set(newIslandIds);

      // 新建岛里若混进了快照外的 cluster，先置其 island_id=NULL
      for (const cluster of state.clusters) {
        if (newIds.has(cluster.islandId ?? '')) {
          const isInSnapshot = plan.restorable.some(s => s.id === cluster.id);
          if (!isInSnapshot) {
            await svc.assignClusterToIsland(cluster.id, null);
          }
        }
      }

      // 删全部新建岛
      for (const iid of newIslandIds) {
        await svc.deleteIsland(iid);
      }

      // 重建源岛整行（id/坐标/锁/名原样）
      await svc.insertIsland(snapshot.island);

      // 逐 cluster 恢复 island_id / parent_cluster_id / sort_key / collapsed
      for (const clusterState of plan.restorable) {
        await svc.assignClusterToIsland(clusterState.id, clusterState.islandId);
        await svc.updateClusterParent(clusterState.id, clusterState.parentClusterId);
        if (clusterState.sortKey != null) {
          await svc.updateClusterSortKey(clusterState.id, clusterState.sortKey);
        }
        // collapsed 在 setClusterCollapsed 里处理
        if (clusterState.collapsed) {
          await svc.updateClusterCollapsed(clusterState.id, true);
        }
      }

      // 重读对齐
      await get().loadScope(scope);

      return { skippedCount: plan.skippedIds.size };
    } catch (e) {
      console.error('[canvas] 撤销解散失败:', e);
      return { skippedCount: 0 };
    }
  },

  deleteNodeRow: async (clusterId) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return null;

    const cluster = state.clusters.find(c => c.id === clusterId);
    if (!cluster) return null; // 簇不存在

    // 获取该簇所属岛（authoritative islandId：沿 parent 链求解）
    const effectiveIslandId = (() => {
      let c: CanvasCluster | undefined = cluster;
      while (c) {
        if (c.islandId) return c.islandId;
        const parentId: string | null = c.parentClusterId;
        c = parentId ? state.clusters.find(x => x.id === parentId) : undefined;
      }
      return null;
    })();

    try {
      // 快照
      const snapshot = buildNodeDeleteSnapshot(cluster, state.nodes, state.edges, state.clusters);
      const childCount = snapshot.childStates.length;

      // 直接子簇提升计划
      const promotionPlan = planChildPromotion(state.clusters, clusterId, effectiveIslandId || '');

      // 逐个子簇：提升到岛顶层、沉底待归位
      for (const {id, newSortKey} of promotionPlan) {
        await svc.updateClusterParent(id, null);
        if (effectiveIslandId) {
          await svc.assignClusterToIsland(id, effectiveIslandId);
        }
        await svc.updateClusterSortKey(id, newSortKey);
      }

      // 删簇
      await svc.deleteCluster(clusterId);

      // 重读对齐
      await get().loadScope(scope);

      // 置 flash 集合（1600ms 脉冲）— 提升的子簇 id
      set(s => {
        const next = new Set(s.flashClusterIds ?? new Set());
        for (const {id} of promotionPlan) next.add(id);
        return { flashClusterIds: next };
      });
      setTimeout(() => {
        set(s => {
          const next = new Set(s.flashClusterIds ?? new Set());
          for (const {id} of promotionPlan) next.delete(id);
          return { flashClusterIds: next };
        });
      }, 1600);

      return { snapshot, childCount, error: undefined };
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.error('[canvas] 删除节点行失败:', error);
      // Best-effort 重读对齐
      try {
        if (scope) await get().loadScope(scope);
      } catch (loadErr) {
        console.warn('[canvas] 失败恢复时重读对齐失败:', loadErr);
      }
      return { snapshot: buildNodeDeleteSnapshot(cluster, state.nodes, state.edges, state.clusters), error };
    }
  },

  undoNodeDelete: async (snapshot: NodeDeleteSnapshot) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return { skippedCount: 0 };

    try {
      const plan = planDeleteRestore(snapshot, state.clusters);

      // 恢复被删簇及其成员节点、边
      // 先插入簇、节点、边
      await svc.insertCluster(snapshot.cluster, snapshot.memberNodes, snapshot.touchingEdges);

      // 恢复直接子簇的父级关系与排序（缺失则跳过）
      for (const childState of snapshot.childStates) {
        if (!plan.skippedIds.has(childState.id)) {
          await svc.updateClusterParent(childState.id, childState.parentClusterId);
          if (childState.islandId != null) {
            await svc.assignClusterToIsland(childState.id, childState.islandId);
          }
          if (childState.sortKey != null) {
            await svc.updateClusterSortKey(childState.id, childState.sortKey);
          }
        }
      }

      // 重读对齐
      await get().loadScope(scope);

      return { skippedCount: plan.skippedIds.size };
    } catch (e) {
      console.error('[canvas] 撤销删除节点行失败:', e);
      return { skippedCount: 0 };
    }
  },

  batchDeleteIslands: async (islandIds: string[]) => {
    const state = get();
    const scope = state.scope;
    if (!scope || islandIds.length === 0) return null;

    try {
      // 快照被删内容（岛/簇/子簇/卡/边）
      const snapshot = collectBatchDeleteSnapshot(islandIds, {
        islands: state.islands,
        clusters: state.clusters,
        nodes: state.nodes,
        edges: state.edges,
      });

      // deleteCluster 不级联删子簇 → 必须逐个删掉快照里的**全部**簇（含子簇），
      // 否则子簇成孤儿留库、重启后以容错顶层身份还魂。快照序为父在前子在后，
      // 倒序遍历=自下而上（先子后父），父簇删除时其岛回收判定才看得到干净现场。
      for (const cluster of [...snapshot.clusters].reverse()) {
        await svc.deleteCluster(cluster.id);
      }

      // 重读对齐（空岛回收由 deleteCluster 内自动处理）
      await get().loadScope(scope);

      return { snapshot, deletedCount: snapshot.islands.length, error: undefined };
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.error('[canvas] 批量删除岛失败:', error);
      // Best-effort 重读对齐
      try {
        if (scope) await get().loadScope(scope);
      } catch (loadErr) {
        console.warn('[canvas] 失败恢复时重读对齐失败:', loadErr);
      }
      return { snapshot: collectBatchDeleteSnapshot(islandIds, state), error };
    }
  },

  restoreBatchDelete: async (snapshot: BatchDeleteSnapshot) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return { skippedCount: 0 };

    try {
      // 1) 逐岛插入（若同 id 已存在需容错）
      for (const island of snapshot.islands) {
        const exists = state.islands.some(i => i.id === island.id);
        if (!exists) {
          await svc.insertIsland(island);
        }
      }

      // 2) 按快照顺序逐簇插入（父在前子在后），每簇带自己的成员节点与相关边。
      // 注意 insertCluster 是裸 INSERT（非幂等）——两端都在删除范围内的边会被两个簇同时匹配到，
      // 必须去重：每条边只随第一个匹配到的簇插入一次，否则主键冲突炸掉整个恢复流程。
      const nodeIdToCluster = new Map(snapshot.nodes.map(n => [n.id, n.clusterId]));
      const insertedEdgeIds = new Set<string>();

      for (const cluster of snapshot.clusters) {
        const clusterNodes = snapshot.nodes.filter(n => n.clusterId === cluster.id);
        // 收集该簇成员端点的所有边（包括跨界边的一端），跳过已随前面簇插入的
        const clusterEdges = snapshot.edges.filter(e => {
          if (insertedEdgeIds.has(e.id)) return false;
          const sourceInCluster = e.sourceKind === 'node' && nodeIdToCluster.get(e.sourceNodeId) === cluster.id;
          const targetInCluster = e.targetKind === 'node' && nodeIdToCluster.get(e.targetNodeId) === cluster.id;
          const sourceIsCluster = e.sourceKind === 'cluster' && e.sourceNodeId === cluster.id;
          const targetIsCluster = e.targetKind === 'cluster' && e.targetNodeId === cluster.id;
          return sourceInCluster || targetInCluster || sourceIsCluster || targetIsCluster;
        });
        for (const e of clusterEdges) insertedEdgeIds.add(e.id);

        await svc.insertCluster(cluster, clusterNodes, clusterEdges);
      }

      // 3) 重读对齐（确保内存与 DB 一致，包括跨界边）
      await get().loadScope(scope);

      return { skippedCount: 0 };
    } catch (e) {
      console.error('[canvas] 撤销批量删除失败:', e);
      return { skippedCount: 0 };
    }
  },

  applyCardDrop: async (plan: DropPlan, srcClusterId: string) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return null;

    const srcCluster = state.clusters.find(c => c.id === srcClusterId);
    if (!srcCluster) return null;

    try {
      // 1. Reparent（仅源簇）
      for (const { clusterId, parentClusterId } of plan.reparent) {
        await svc.updateClusterParent(clusterId, parentClusterId);
      }

      // 2. Reassign island（逐个簇）
      for (const { clusterId, islandId } of plan.reassignIsland) {
        await svc.assignClusterToIsland(clusterId, islandId);
      }

      // 3. Update sort keys
      for (const { clusterId, sortKey } of plan.sortKeys) {
        await svc.updateClusterSortKey(clusterId, sortKey);
      }

      // 4. 落为子级且目标折叠 → 自动展开（原型行为：卡不许「消失」进折叠子树）
      if (plan.expandClusterId) {
        await svc.updateClusterCollapsed(plan.expandClusterId, false);
      }

      // 5. Delete source island（若源是单簇岛）
      if (plan.deleteSourceIslandId) {
        await svc.deleteIsland(plan.deleteSourceIslandId);
      }

      // 6. Move island（游离卡落空白时）——拖动落位=隐式固定，防后续自动装箱把用户手放的卡挪走
      if (plan.moveIslandTo) {
        await svc.updateIslandPosition(plan.moveIslandTo.islandId, plan.moveIslandTo.x, plan.moveIslandTo.y, true);
      }

      // 7. 清理空岛
      await svc.deleteEmptyIslands(scope).catch(e => console.warn('[canvas] 清理空岛失败:', e));

      // 8. 重读对齐
      await get().loadScope(scope);

      // 返回目标标题供 toast 文案
      let targetTitle: string | undefined;
      const firstReparent = plan.reparent[0];
      if (firstReparent && typeof firstReparent.parentClusterId === 'string') {
        const targetCluster = state.clusters.find(c => c.id === firstReparent.parentClusterId);
        targetTitle = targetCluster?.title || undefined;
      }

      return { targetTitle };
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.error('[canvas] 卡片拖动落子失败:', error);
      // Best-effort 重读对齐
      try {
        if (scope) await get().loadScope(scope);
      } catch (loadErr) {
        console.warn('[canvas] 拖动落子失败恢复时重读对齐失败:', loadErr);
      }
      return null;
    }
  },

  ejectClusterToNewIsland: async (clusterId, pos) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return null;

    const cluster = state.clusters.find(c => c.id === clusterId);
    if (!cluster) return null;

    try {
      // 1. 源簇脱离父簇成为顶层（后代 parentClusterId 不变 → 整棵子树自动跟随）
      await svc.updateClusterParent(clusterId, null);

      // 2. 建新岛（落点钉住，不被下次自动整理挪走）；内部把源簇挂到新岛
      const newIsland = await svc.createIslandForCluster(scope, clusterId, cluster.title || '未命名', {
        x: pos.x, y: pos.y, positionLocked: true,
      });

      // 3. 快照（原挂载态从写库前的 cluster 读；源岛整行 + 新岛 id 供撤销）
      const snapshot = buildEjectSnapshot(cluster, state.islands, newIsland.id);

      // 4. 新岛内唯一顶层，sortKey 归零
      await svc.updateClusterSortKey(clusterId, 0);

      // 5. 铁律：后代 island_id 恒为 null（顺手治愈历史残留）
      const subtreeIds = collectSubtreeIds(clusterId, state.clusters);
      for (const id of subtreeIds) {
        if (id === clusterId) continue;
        const desc = state.clusters.find(c => c.id === id);
        if (desc?.islandId != null) await svc.assignClusterToIsland(id, null);
      }

      // 6. 源岛若因此清空 → 回收
      await svc.deleteEmptyIslands(scope).catch(e => console.warn('[canvas] 清理空岛失败:', e));

      // 7. 重读对齐
      await get().loadScope(scope);

      // 8. flash 脉冲（1600ms）— 弹出的源簇
      set(s => {
        const next = new Set(s.flashClusterIds ?? new Set());
        next.add(clusterId);
        return { flashClusterIds: next };
      });
      setTimeout(() => {
        set(s => {
          const next = new Set(s.flashClusterIds ?? new Set());
          next.delete(clusterId);
          return { flashClusterIds: next };
        });
      }, 1600);

      return { snapshot };
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.error('[canvas] 弹出为独立节点失败:', error);
      // Best-effort 重读对齐，避免 DB 已部分变更而内存镜像停留在旧状态
      try {
        if (scope) await get().loadScope(scope);
      } catch (loadErr) {
        console.warn('[canvas] 失败恢复时重读对齐失败:', loadErr);
      }
      return { error };
    }
  },

  undoEject: async (snapshot: EjectSnapshot) => {
    const state = get();
    const scope = state.scope;
    if (!scope) return { skipped: false };

    // 源簇已消失（被删等）→ 无从恢复，跳过
    if (!state.clusters.some(c => c.id === snapshot.clusterId)) {
      return { skipped: true };
    }

    try {
      // 1. 删弹出新建的岛（其成员簇 island_id 随之解绑）
      await svc.deleteIsland(snapshot.newIslandId);

      // 2. 源岛若已被空岛回收 → 原样重建（仅原顶层簇场景 prevIslandId 非空）
      if (snapshot.prevIslandId && snapshot.sourceIsland) {
        const stillThere = state.islands.some(i => i.id === snapshot.prevIslandId);
        if (!stillThere) await svc.insertIsland(snapshot.sourceIsland);
      }

      // 3. 还原源簇原挂载：父簇 + 岛 + 排序（后代 parentClusterId 全程未动，自动跟回）
      await svc.updateClusterParent(snapshot.clusterId, snapshot.prevParentClusterId);
      await svc.assignClusterToIsland(snapshot.clusterId, snapshot.prevIslandId);
      if (snapshot.prevSortKey != null) {
        await svc.updateClusterSortKey(snapshot.clusterId, snapshot.prevSortKey);
      }

      // 4. 清理可能残留的空岛 + 重读对齐
      await svc.deleteEmptyIslands(scope).catch(e => console.warn('[canvas] 清理空岛失败:', e));
      await get().loadScope(scope);

      return { skipped: false };
    } catch (e) {
      console.error('[canvas] 撤销弹出失败:', e);
      try {
        if (scope) await get().loadScope(scope);
      } catch (loadErr) {
        console.warn('[canvas] 撤销弹出失败恢复时重读对齐失败:', loadErr);
      }
      return { skipped: false };
    }
  },

});
