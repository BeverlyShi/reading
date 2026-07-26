/** canvasStore/islands.ts — 群岛：分组/命名/落位/换岛/建空簇/笔记卡/框选成簇（落库 + 同步内存/重读）。 */
import * as svc from '@/services/canvasService';
import type { CanvasIsland } from '@/services/canvasService';
import { regroupIslands as svcRegroupIslands } from '@/services/islandGroupingService';
import type { CanvasSlice, CanvasStore } from './types';

type IslandsSlice = Pick<CanvasStore,
  | 'regroupIslands' | 'restoreIslandSnapshot' | 'updateIslandTitle' | 'updateIslandPosition'
  | 'assignClusterToIsland' | 'deleteIsland' | 'createEmptyCluster' | 'createNoteIsland' | 'formIslandFromNotes'>;

export const createIslandsSlice: CanvasSlice<IslandsSlice> = (set, get) => ({
  regroupIslands: async () => {
    const scope = get().scope;
    if (!scope) return;
    await svcRegroupIslands(scope);
    await get().loadScope(scope); // 重读对齐：islands + 簇 island_id 都变了
  },

  restoreIslandSnapshot: async (islands, assignments) => {
    const scope = get().scope;
    if (!scope) return;
    const keep = new Set(islands.map(i => i.id));
    // 1) 删整理新建的岛（deleteIsland 顺带把其簇 island_id 置空）；保留岛（pin/手改名）本就没被整理动过
    for (const isl of get().islands) {
      if (!keep.has(isl.id)) await svc.deleteIsland(isl.id);
    }
    // 2) 被整理删掉的旧岛按快照原样重建（id 是 randomUUID、重插不冲突；名/位置/锁全保留）
    const alive = new Set(get().islands.filter(i => keep.has(i.id)).map(i => i.id));
    for (const isl of islands) {
      if (!alive.has(isl.id)) await svc.insertIsland(isl);
    }
    // 3) 顶层簇归属恢复（含 null=未分组）。整理后才新落的簇不在快照内：其岛若被删则自然回未分组
    for (const [clusterId, islandId] of assignments) {
      await svc.assignClusterToIsland(clusterId, islandId);
    }
    await get().loadScope(scope); // 重读对齐（与 regroupIslands 同款收口）
  },

  updateIslandTitle: async (islandId, title) => {
    // BEV-277 / T4：画布双击改岛名 = 用户手改 → 置锁，此后自动「勤升级」永不覆盖
    await svc.renameIslandByUser(islandId, title);
    set(state => ({
      islands: state.islands.map(i => i.id === islandId ? { ...i, title: title.trim(), titleLocked: true } : i),
    }));
  },

  updateIslandPosition: async (islandId, x, y, locked = true) => {
    await svc.updateIslandPosition(islandId, x, y, locked);
    set(state => ({
      islands: state.islands.map(i => i.id === islandId ? { ...i, positionX: x, positionY: y, positionLocked: locked } : i),
    }));
  },

  assignClusterToIsland: async (clusterId, islandId) => {
    await svc.assignClusterToIsland(clusterId, islandId);
    set(state => ({
      clusters: state.clusters.map(c => c.id === clusterId ? { ...c, islandId } : c),
    }));
  },

  deleteIsland: async (islandId) => {
    await svc.deleteIsland(islandId);
    set(state => ({
      islands: state.islands.filter(i => i.id !== islandId),
      clusters: state.clusters.map(c => c.islandId === islandId ? { ...c, islandId: null } : c),
    }));
  },

  // 旧 formCluster（BEV-153 框选成簇，作用于游离节点）已随公民统一退役——
  // 框选按新模型（合并单卡簇）另行实施。

  createEmptyCluster: async (cluster, pos) => {
    const scope = get().scope;
    if (!scope) throw new Error('画布范围未就绪，无法新建簇');
    // 空簇行 + 专属单簇岛一次落库；岛按用户落点钉住（不被下次整理打散）
    await svc.insertCluster(cluster, [], []);
    const island = await svc.createIslandForCluster(scope, cluster.id, cluster.title || '未命名', {
      x: pos.x, y: pos.y, positionLocked: true,
    });
    set(state => ({
      clusters: [...state.clusters, { ...cluster, islandId: island.id }],
      islands: [...state.islands, island],
    }));
    return island;
  },

  createNoteIsland: async (cluster, node, pos) => {
    const scope = get().scope;
    if (!scope) throw new Error('画布范围未就绪，无法新建节点');
    // 公民统一：卡住进单卡簇、簇住进隐形单簇岛；岛不锁定（沿解散拍板：整理可收编、拖动即钉住）
    await svc.insertCluster(cluster, [node], []);
    const island = await svc.createIslandForCluster(scope, cluster.id, cluster.title || '未命名', {
      x: pos.x, y: pos.y, positionLocked: false,
    });
    set(state => ({
      clusters: [...state.clusters, { ...cluster, islandId: island.id }],
      nodes: [...state.nodes, node],
      islands: [...state.islands, island],
    }));
  },

  formIslandFromNotes: async (noteClusterIds, pos) => {
    const scope = get().scope;
    if (!scope || noteClusterIds.length < 2) return null;
    const island: CanvasIsland = {
      id: crypto.randomUUID(),
      bookId: scope.kind === 'book' ? scope.id : null,
      projectId: scope.kind === 'project' ? scope.id : null,
      title: '新分组', // 空名兜底（框选定稿：有内容的簇不能蒸发）；命名由调用方 autoEditIslandId 触发
      titleLocked: false,
      positionX: pos.x, positionY: pos.y,
      positionLocked: true, // 用户手动动作产生的岛按落点钉住
      createdAt: Date.now(),
    };
    try {
      await svc.insertIsland(island);
      for (let i = 0; i < noteClusterIds.length; i++) {
        await svc.assignClusterToIsland(noteClusterIds[i], island.id);
        await svc.updateClusterSortKey(noteClusterIds[i], i + 1);
      }
      // 收编后旧单簇岛全空 → 清理（与拖动落子同一套口径）
      await svc.deleteEmptyIslands(scope).catch(e => console.warn('[canvas] 清理空岛失败:', e));
      await get().loadScope(scope);
      return island.id;
    } catch (e) {
      console.error('[canvas] 框选成簇失败:', e);
      try { await get().loadScope(scope); } catch { /* 重读对齐失败不吞主错误 */ }
      return null;
    }
  },

});
