/**
 * canvasStore/outlineEdit.ts — 用户手编大纲的写路径（大纲 2.0 · 阶段 3b）
 *
 * 与 ChangeSet 执行器（Agent 侧）共用同一批落库原语与同一个版本时钟：
 *  - 改陈述走 `applyOutlineChangeOp({kind:'rewrite_node'})`（簇 title 镜像节点 label，单事务），
 *    再补一笔 `updateClusterTitle` 把 user_edited 立起来 —— 执行器是 AI 路径不留痕，用户路径必须留；
 *  - 移动 / 调序走 `setClusterPlacement` / `updateClusterSortKey` / `updateIslandOrderIndex`；
 *  - 新增走 `applyOutlineChangeOp({kind:'create_node'})`（1 簇 + 1 节点 + nodeKind + 陈述句）。
 * 每个结构性写入后 `bumpOutlineVersion` +1：Agent 的 basedOnVersion 校验据此感知用户改动。
 *
 * 内存镜像：全部就地 set（不重读整镜头）——写的都是单行字段，重读一次画布代价远大于收益。
 * 非 Tauri 下 svc 各写函数是 no-op，内存镜像照样走完，故 UI 与测试行为一致。
 */
import * as svc from '@/services/canvasService';
import type { CanvasCluster, CanvasIsland, CanvasNode } from '@/services/canvasService';
import { syncClaimEmbeddings } from '@/services/canvas/claimEmbedding';
import type { CanvasSlice, CanvasStore } from './types';

type OutlineEditSlice = Pick<CanvasStore,
  | 'renameOutlineNode' | 'renameOutlineChapter' | 'createOutlineNode'
  | 'reorderOutlineNode' | 'moveOutlineNodeToChapter' | 'moveOutlineNodeToInbox'
  | 'reorderOutlineChapter'>;

/** 同级兄弟（顶层簇按「同一个岛」，子簇按「同一个父簇」），已按大纲顺序排好。 */
function siblingsOf(clusters: CanvasCluster[], target: CanvasCluster): CanvasCluster[] {
  const same = target.parentClusterId != null
    ? clusters.filter(c => c.parentClusterId === target.parentClusterId)
    : clusters.filter(c => c.parentClusterId == null && (c.islandId ?? null) === (target.islandId ?? null));
  return same.slice().sort(svc.clusterOrder);
}

/** 上移 / 下移后的新序号：插到「越过的那位」的另一侧（两位之间取中点，见 orderKeyBetween）。 */
function nextKeyForMove(
  keys: number[],
  index: number,
  direction: 'up' | 'down',
  between: (prev: number | null, next: number | null) => number,
): number | null {
  if (direction === 'up') {
    if (index <= 0) return null;
    return between(index >= 2 ? keys[index - 2] : null, keys[index - 1]);
  }
  if (index >= keys.length - 1) return null;
  return between(keys[index + 1], index + 2 < keys.length ? keys[index + 2] : null);
}

export const createOutlineEditSlice: CanvasSlice<OutlineEditSlice> = (set, get) => {
  /** 大纲版本号 +1（研究主题镜头才有 projects 行；单书镜头没有大纲，静默跳过）。 */
  const bump = async () => {
    const scope = get().scope;
    if (scope?.kind !== 'project') return;
    await svc.bumpOutlineVersion(scope.id).catch(e => console.warn('[outline] 版本号自增失败:', e));
  };

  /** 某岛末尾的下一个 sort_key（新增 / 跨章移入都排在章末）。 */
  const appendSortKey = (islandId: string | null): number => {
    const tops = get().clusters
      .filter(c => c.parentClusterId == null && (c.islandId ?? null) === islandId)
      .sort(svc.clusterOrder);
    const last = tops.length > 0 ? svc.clusterOrderKey(tops[tops.length - 1]) : null;
    return svc.sortKeyBetween(last, null);
  };

  /** 落库 + 内存：把一个顶层簇挂到某个岛的末尾（跨章移动 / 移入待整理区共用）。 */
  const placeAtChapterEnd = async (clusterId: string, islandId: string | null) => {
    const cluster = get().clusters.find(c => c.id === clusterId);
    if (!cluster) return;
    const sortKey = appendSortKey(islandId);
    await svc.setClusterPlacement(clusterId, { parentClusterId: null, islandId, sortKey });
    set(state => ({
      clusters: state.clusters.map(c =>
        c.id === clusterId ? { ...c, parentClusterId: null, islandId, sortKey } : c),
    }));
    await bump();
  };

  return {
    renameOutlineNode: async (clusterId, text) => {
      const t = text.trim();
      if (!t) return;
      // 陈述句只有一处事实：簇 title；节点 label 是它的镜像（一簇一节点的新形态才镜像，
      // 存量多节点旧卡只改簇标题——镜像规则在 Rust 单事务里，这里不重复判断）。
      await svc.applyOutlineChangeOp({ kind: 'rewrite_node', clusterId, title: t, label: t });
      // 用户改的要留痕（AI 整合重写据 user_edited 保护用户改动）；同双击卡头改名的既有路径。
      await svc.updateClusterTitle(clusterId, t);
      // 观点向量跟着陈述走（与执行器 rewrite_node 同口径）：懒回填只补缺失不补过期，
      // 这里不刷，查重召回就长期用旧句子。失败静默，下次召回换来的只是精度损失。
      const edited = get().clusters.find(c => c.id === clusterId);
      if ((edited?.nodeKind ?? 'claim') !== 'question') void syncClaimEmbeddings([{ id: clusterId, text: t }]);
      set(state => {
        const own = state.nodes.filter(n => n.clusterId === clusterId);
        const mirror = own.length === 1 ? own[0].id : null;
        return {
          clusters: state.clusters.map(c => c.id === clusterId ? { ...c, title: t, userEdited: true } : c),
          nodes: mirror ? state.nodes.map(n => n.id === mirror ? { ...n, label: t } : n) : state.nodes,
        };
      });
      await bump();
    },

    renameOutlineChapter: async (islandId, title) => {
      const t = title.trim();
      if (!t) return;
      await get().updateIslandTitle(islandId, t); // 内含 renameIslandByUser（置 title_locked）
      await bump();
    },

    createOutlineNode: async ({ islandId, nodeKind, text }) => {
      const scope = get().scope;
      if (scope?.kind !== 'project') return null; // 大纲只在研究主题镜头存在
      const t = text.trim();
      if (!t) return null;
      const clusterId = crypto.randomUUID();
      const nodeId = crypto.randomUUID();
      const createdAt = Date.now();
      const sortKey = appendSortKey(islandId);
      await svc.applyOutlineChangeOp({
        kind: 'create_node',
        topicId: scope.id, clusterId, nodeId, text, nodeKind,
        islandId, parentClusterId: null, sortKey,
        sourceMessageId: null, extraSourceMessageIds: [], createdAt,
      });
      // 共享的 Rust create_node 是 AI 路径、不留用户痕迹；这里是用户亲手建的，必须补一笔
      // user_edited——否则 Agent 后续改写它会被算成低风险，用户痕迹保护形同虚设。
      await svc.updateClusterTitle(clusterId, t);
      // 用户手建的观点也要入召回池（与执行器 create_claim 同口径；问题不入池）
      if (nodeKind !== 'question') void syncClaimEmbeddings([{ id: clusterId, text: t }]);
      // 内存镜像与 Rust 那条 INSERT 逐字段对齐（archetype='card' 才走统一卡片渲染）
      const cluster: CanvasCluster = {
        id: clusterId, bookId: null, projectId: scope.id,
        sourceBookId: null, sourceMessageId: null, sourceQuote: null,
        title: t, clusterSource: 'ai', archetype: 'card', userEdited: true,
        parentClusterId: null, islandId, sortKey, nodeKind,
        positionX: 0, positionY: 0, positionLocked: false, createdAt,
      };
      const node: CanvasNode = {
        id: nodeId, bookId: null, projectId: scope.id, clusterId,
        label: t, detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        birthBatchId: clusterId,
        positionX: 0, positionY: 0, positionLocked: false, createdAt,
      };
      set(state => ({ clusters: [...state.clusters, cluster], nodes: [...state.nodes, node] }));
      await bump();
      return clusterId;
    },

    reorderOutlineNode: async (clusterId, direction) => {
      const state = get();
      const target = state.clusters.find(c => c.id === clusterId);
      if (!target) return;
      const siblings = siblingsOf(state.clusters, target);
      const index = siblings.findIndex(c => c.id === clusterId);
      const keys = siblings.map(svc.clusterOrderKey);
      const sortKey = nextKeyForMove(keys, index, direction, svc.sortKeyBetween);
      if (sortKey == null) return; // 已在首 / 末位
      await svc.updateClusterSortKey(clusterId, sortKey);
      set(s => ({ clusters: s.clusters.map(c => c.id === clusterId ? { ...c, sortKey } : c) }));
      await bump();
    },

    moveOutlineNodeToChapter: async (clusterId, islandId) => {
      await placeAtChapterEnd(clusterId, islandId);
    },

    moveOutlineNodeToInbox: async (clusterId) => {
      const scope = get().scope;
      if (!scope) return;
      // 懒创建：第一次往待整理区放东西时才建哨兵岛（空哨兵岛既是噪音，也会被空岛回收清掉）。
      // 先查内存镜像：非 Tauri 下 ensureInboxIsland 读库恒空，连点两次会堆出两个内存 inbox 岛
      const island = get().islands.find(i => i.kind === 'inbox')
        ?? await svc.ensureInboxIsland(scope);
      set(state => (state.islands.some(i => i.id === island.id)
        ? {}
        : { islands: [...state.islands, island] }));
      await placeAtChapterEnd(clusterId, island.id);
    },

    reorderOutlineChapter: async (islandId, direction) => {
      const chapters = get().islands.filter(svc.isChapterIsland).slice().sort(svc.islandOrder);
      const index = chapters.findIndex(i => i.id === islandId);
      if (index < 0) return;
      const keys = chapters.map((i: CanvasIsland) => i.orderIndex ?? 0);
      const orderIndex = nextKeyForMove(keys, index, direction, svc.islandOrderBetween);
      if (orderIndex == null) return;
      await svc.updateIslandOrderIndex(islandId, orderIndex);
      set(state => ({ islands: state.islands.map(i => i.id === islandId ? { ...i, orderIndex } : i) }));
      await bump();
    },
  };
};
