/**
 * canvasStore.ts — 对话驱动画布（BEV-113 / C1 BEV-118）内存层
 *
 * 持有当前范围的 clusters / islands / nodes / edges，落库委托给 canvasService。
 * 动作实现按域拆到 canvasStore/*（signals/edges/clusters/islands/nodes/merge/structure，
 * 类型见 canvasStore/types），此处保留初始状态 + 核心生命周期（loadScope/loadCanvas/
 * addCluster/reset）并 spread 合并各切片。消费方仍从本文件取 useCanvasStore（路径不变）。
 */

import { create } from 'zustand';
import * as svc from '@/services/canvasService';
import { loadArticles } from '@/services/canvas/articles';
import type { CanvasStore } from './canvasStore/types';
import { createSignalsSlice } from './canvasStore/signals';
import { createEdgesSlice } from './canvasStore/edges';
import { createClustersSlice } from './canvasStore/clusters';
import { createIslandsSlice } from './canvasStore/islands';
import { createNodesSlice } from './canvasStore/nodes';
import { createMergeSlice } from './canvasStore/merge';
import { createStructureSlice } from './canvasStore/structure';
import { createOutlineEditSlice } from './canvasStore/outlineEdit';
import { createChangeMarksSlice } from './canvasStore/changeMarks';
import { createArticlesSlice } from './canvasStore/articles';

export type { CanvasStore } from './canvasStore/types';

export const useCanvasStore = create<CanvasStore>((set, get, api) => ({
  scope: null,
  clusters: [],
  islands: [],
  nodes: [],
  edges: [],
  mergeDups: {},
  pendingSuggestions: [],
  loading: false,
  pendingFocusClusterId: null,
  recentClusterId: null,
  pendingScrollMessageId: null,
  pendingFollowup: null,
  pendingAgentMessage: null,
  pendingCitationJump: null,
  dedupRunning: 0,
  canvasNotice: null,
  pendingPlacementIds: new Set<string>(),
  detailClusterId: null,
  setDetailClusterId: (clusterId) => set({ detailClusterId: clusterId }),
  activeClusterId: null,
  setActiveClusterId: (clusterId) => set({ activeClusterId: clusterId }),
  flashClusterIds: new Set(),
  changeMarkClusterIds: new Set<string>(),
  latestOutlineChange: null,
  outlineAgentRunning: 0,
  articles: [],
  loadScope: async (scope) => {
    const key = svc.scopeKey(scope);
    set({ loading: true, scope });
    // 加载前自愈：清掉本镜头存量「0 簇」空岛孤儿（删簇路径已就地回收，这里兜底老图 / 早期竞态遗留），
    // 使其不被 loadIslands 读出来渲染。失败不阻断加载（顶多空岛照旧显示，非致命）。
    // 有簇正在落位判定（pendingPlacementIds 非空）时让路：落位链正 insert 岛 / assign 簇，此刻清空岛
    // 可能误删「刚建、尚未挂簇」的新岛；待落位收尾后的干净加载再清（呼应 useIslandLayout 冷启动竞态防护）。
    if (get().pendingPlacementIds.size === 0) {
      await svc.deleteEmptyIslands(scope).catch(e => console.warn('[canvas] 清理空岛失败:', e));
    }
    // 产出物只有研究主题才有（生成文章的范围就是大纲）：book 镜头连读都不读，直接置空
    const [data, loadedIslands, mergeDups, pendingSuggestions, articles] = await Promise.all([
      svc.loadScope(scope), svc.loadIslands(scope), svc.loadMergeDupBlocks(scope), svc.loadPendingSuggestions(scope),
      scope.kind === 'project' ? loadArticles(scope.id) : Promise.resolve([]),
    ]);
    // 大纲 2.0：章节顺序事实源 = order_index。存量岛（order_index 为空）在此按现坐标序补写一次，
    // 补写后顺序与翻转前一模一样；幂等（全部已有值时零写入）。失败不阻断加载（顺序退回坐标兜底）。
    const islands = await svc.ensureIslandOrder(scope, loadedIslands)
      .catch(e => { console.warn('[canvas] 补写章节顺序失败:', e); return loadedIslands; });
    // 防止并发切换（切书/切项目）时旧数据覆盖：只有仍是当前 scope（按 scope 键比对）才写入
    const cur = get().scope;
    if (cur && svc.scopeKey(cur) === key) {
      set({ clusters: data.clusters, islands, nodes: data.nodes, edges: data.edges, mergeDups, pendingSuggestions, articles, loading: false });
      // 大纲 2.0：Agent 变更标记随镜头一起回来（跨会话可恢复的那一半——重开画布仍看得见）。
      // 不 await：标记是装饰，读它不该拖慢画布上屏。
      void get().refreshChangeMarks();
    }
  },

  loadCanvas: async (bookId) => {
    await get().loadScope({ kind: 'book', id: bookId });
  },

  addCluster: async (cluster, nodes, edges, opts) => {
    await svc.insertCluster(cluster, nodes, edges);
    const markRecent = opts?.markRecent ?? true;
    set(state => ({
      clusters: [...state.clusters, cluster],
      nodes: [...state.nodes, ...nodes],
      edges: [...state.edges, ...edges],
      // 收口点：通知画布自动打开右栏并聚焦/高亮这个新簇
      pendingFocusClusterId: cluster.id,
      // BEV-174：打「新」标（虚线发光框 + 角标）；复原旧簇时 markRecent=false 不标
      recentClusterId: markRecent ? cluster.id : state.recentClusterId,
    }));
  },


  ...createSignalsSlice(set, get, api),
  ...createEdgesSlice(set, get, api),
  ...createClustersSlice(set, get, api),
  ...createIslandsSlice(set, get, api),
  ...createNodesSlice(set, get, api),
  ...createMergeSlice(set, get, api),
  ...createStructureSlice(set, get, api),
  ...createOutlineEditSlice(set, get, api),
  ...createChangeMarksSlice(set, get, api),
  ...createArticlesSlice(set, get, api),

  reset: () => set({ scope: null, clusters: [], islands: [], nodes: [], edges: [], mergeDups: {}, pendingSuggestions: [], pendingFocusClusterId: null, recentClusterId: null, pendingScrollMessageId: null, pendingFollowup: null, pendingAgentMessage: null, pendingCitationJump: null, dedupRunning: 0, canvasNotice: null, pendingPlacementIds: new Set(), detailClusterId: null, activeClusterId: null, flashClusterIds: new Set(), changeMarkClusterIds: new Set(), latestOutlineChange: null, outlineAgentRunning: 0, articles: [] }),
}));
