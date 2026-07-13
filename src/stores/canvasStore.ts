/**
 * canvasStore.ts — 对话驱动画布（BEV-113 / C1 BEV-118）内存层
 *
 * 持有当前书的 clusters / nodes / edges，落库委托给 canvasService。
 * C1：loadCanvas + addCluster；C2-S2（BEV-123）：updateClusterPosition / updateNodePosition / removeCluster。
 */

import { create } from 'zustand';
import * as svc from '@/services/canvasService';
import type { CanvasCluster, CanvasIsland, CanvasNode, CanvasEdge, CanvasScope, MergeSuggestion } from '@/services/canvasService';
import { regroupIslands as svcRegroupIslands } from '@/services/islandGroupingService';
import type { Citation } from '@/services/aiChatService';
import { orderIslandClusters, buildScatterPositions, buildDisbandSnapshot, planRestore } from './canvasDisband';
import { buildNodeDeleteSnapshot, planChildPromotion, planDeleteRestore, type NodeDeleteSnapshot } from './canvasNodeDelete';
import type { DropPlan } from '@/components/ConversationCanvas/canvasDragApplyPlan';
import { collectBatchDeleteSnapshot, type BatchDeleteSnapshot } from '@/components/ConversationCanvas/canvasBatchDelete';

interface CanvasStore {
  /** 当前画布范围（BEV-157 / A-3）：book 镜头=单书，project 镜头=项目全景。null=未载入 */
  scope: CanvasScope | null;
  clusters: CanvasCluster[];
  /** 岛（BEV-271 群岛模型）：随 loadScope 一并载入，islandMode 渲染软轮廓用 */
  islands: CanvasIsland[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** 已应用合并的副卡重复积木下标（BEV-204 折叠融合渲染用）：new_node_id → 下标数组 */
  mergeDups: Record<string, number[]>;
  /** 待处理的合并建议（BEV-204-B 评审面 / 侧面标记用） */
  pendingSuggestions: MergeSuggestion[];
  loading: boolean;
  /** 刚添加、待画布聚焦/高亮的簇 id（S3b：对话 → 画布即时反馈）。由消费方 fitView 后 consumeFocus 清空 */
  pendingFocusClusterId: string | null;
  /** BEV-174 落地聚焦：刚提炼落地、画布上打「新」标 + 虚线发光框的簇 id。
   *  用户编辑该簇 / 下一次提炼 / 切书即清（与对话侧「撤销此次」同生命周期）。 */
  recentClusterId: string | null;
  /** 待左栏对话滚动定位的消息 id（S3 BEV-130：画布富节点「来自对话」→ 对话）。ChatPanel 消费后 consumeScrollToMessage 清空 */
  pendingScrollMessageId: string | null;
  /** 待左栏对话发起「深入追问」的锚点（S5 BEV-132：画布节点「深入追问」→ 对话）。ChatPanel 消费后 consumeFollowup 清空 */
  pendingFollowup: { nodeId: string; label: string } | null;
  /** BEV-244：待嵌入阅读面板执行的「进原书这一处」引用跳转。ReaderPage ready 后消费并清空。 */
  pendingCitationJump: Citation | null;
  /** BEV-207：正在跑去重的并发数（>0 时画布顶部出「正在识别重复…」状态条）。自动/手动两条流程共用，用计数避免并发误关。 */
  dedupRunning: number;
  /** BEV-277/T7：正在落位判定的簇 id 集合（精确到簇）。群岛模式下这些簇卡片显示「识别中」loading，
   *  暂存分组标题相应显示「识别中」而非「未分组」。判定结束（落地或出错）即移除。 */
  pendingPlacementIds: Set<string>;
  /** BEV-295：子话题详情面板正在阅读的簇 id（null=未打开）。提升到 store 供左栏大纲收敛为该簇子树、
   *  并驱动面板换内容（面板在画布层、大纲在页面左栏，跨组件共享此信号）。 */
  detailClusterId: string | null;
  /** 打开/切换/关闭子话题详情（传 null 关闭）。 */
  setDetailClusterId: (clusterId: string | null) => void;
  /** BEV-295：当前「活跃簇」= 详情面板打开的簇 ?? 画布选中的簇。左栏大纲据此高亮当前所在节点。
   *  由画布层用 effect 同步（detailClusterId ?? selectedClusterId）。 */
  activeClusterId: string | null;
  setActiveClusterId: (clusterId: string | null) => void;
  /** BEV-333：解散后需要脉冲高亮的 cluster id 集合（1600ms 后自动清空）。useCanvasNodes 装配卡头时附加 flash class */
  flashClusterIds: Set<string>;

  /** 载入某个范围（book|project）的画布数据 */
  loadScope: (scope: CanvasScope) => Promise<void>;
  /** 载入某本书的画布数据（薄封装，内部走 book 镜头；保留供现有消费方使用） */
  loadCanvas: (bookId: string) => Promise<void>;
  /** 原子写入一个簇及其节点、簇内边，并更新内存。
   *  opts.markRecent=false：不打「新」标（BEV-174「撤销此次」复原旧簇时用，复原的旧簇不该再被当作新内容）。 */
  addCluster: (cluster: CanvasCluster, nodes: CanvasNode[], edges: CanvasEdge[], opts?: { markRecent?: boolean }) => Promise<void>;
  /** 写入一条边（C3 跨簇手动连线 / BEV-154 簇连线）：落库 + 同步内存 */
  addEdge: (edge: CanvasEdge) => Promise<void>;
  /** 删除一条边（BEV-154 点选连线删除）：落库 + 同步内存 */
  removeEdge: (edgeId: string) => Promise<void>;
  /** 改一条边的关系类型/标签（BEV-154 点选连线改关系）：落库 + 同步内存 */
  updateEdgeRelation: (edgeId: string, relationshipType: CanvasEdge['relationshipType'], relationshipLabel: string | null) => Promise<void>;
  /** 翻边（BEV-213）：节点移动后改连线两端锚点边：落库 + 同步内存 */
  updateEdgeHandles: (edgeId: string, sourceHandle: string | null, targetHandle: string | null) => Promise<void>;
  /** 消费聚焦信号：画布完成 fitView/高亮后清空，避免重复触发 */
  consumeFocus: () => void;
  /** 请求画布平移聚焦到某簇（大纲点击等外部入口触发；画布 useCanvasViewport 消费后 consumeFocus 清空） */
  requestFocusCluster: (clusterId: string) => void;
  /** 清除「新」标（BEV-174：对话侧撤销令牌失效 / 切书时同步清画布角标与虚线框） */
  clearRecentCluster: () => void;
  /** 画布侧请求左栏对话滚动定位到某条消息（富节点「来自对话」入口触发） */
  requestScrollToMessage: (messageId: string) => void;
  /** 消费滚动定位信号：ChatPanel 滚动完成后清空 */
  consumeScrollToMessage: () => void;
  /** 画布侧请求左栏对话从某节点发起追问（节点「深入追问」入口触发，携带 label 作上下文与 chip 展示） */
  requestFollowup: (nodeId: string, label: string) => void;
  /** 消费追问信号：ChatPanel 接入锚点态后清空 */
  consumeFollowup: () => void;
  /** 请求嵌入阅读面板跳转到引用原文处（BEV-244 进原书这一处）。ReaderPage ready 后消费 */
  requestCitationJump: (citation: Citation) => void;
  /** 消费引用跳转信号：ReaderPage 跳转后清空 */
  consumeCitationJump: () => void;
  /** 更新簇整体位置（拖整簇 / 自动摆放）：落库 + 同步内存 */
  updateClusterPosition: (clusterId: string, x: number, y: number, locked?: boolean) => Promise<void>;
  /** 改簇主题标题（BEV-153 双击簇标题手改）：落库 + 同步内存 */
  updateClusterTitle: (clusterId: string, title: string) => Promise<void>;
  /** 改结论卡一句话结论（BEV-294 / PR6 编辑态）：落库 + 同步内存 */
  updateClusterHeadline: (clusterId: string, headline: string) => Promise<void>;
  /** 结论卡编辑态插入板块（BEV-294 / PR6）：插入新节点 + 后续板块 orderIndex 顺延，落库 + 同步内存 */
  insertCardSection: (node: CanvasNode, reorder: Array<{ id: string; orderIndex: number }>) => Promise<void>;
  /** 结论卡折叠态（岛模式原地展开/收起）：落库 + 同步内存，尺寸变化触发布局重排 */
  setClusterExpanded: (clusterId: string, expanded: boolean) => Promise<void>;
  /** 树折叠态（岛内多级簇干支脉络）：折叠 → 子树隐藏；落库 + 同步内存 */
  setClusterCollapsed: (clusterId: string, collapsed: boolean) => Promise<void>;
  /** 重新分组成岛（BEV-272/274）：跑 LLM/兜底分组并落库，再重读对齐 islands + 簇 island_id */
  regroupIslands: () => Promise<void>;
  /** 撤销整理（PR2）：按整理前快照回滚——删整理新建的岛、原样重建被删的旧岛（id/名/位置/锁不变）、
   *  恢复顶层簇归属（null=未分组），最后 loadScope 重读对齐。快照由调用方（useIslandLayout）在整理前采集 */
  restoreIslandSnapshot: (islands: CanvasIsland[], assignments: Array<[string, string | null]>) => Promise<void>;
  /** 用户手改岛名（BEV-274 双击）：renameIslandByUser 置锁——此后自动「勤升级」永不覆盖（BEV-277/T4）。落库 + 同步内存 */
  updateIslandTitle: (islandId: string, title: string) => Promise<void>;
  /** 更新岛位置（BEV-275 拖岛 / pin）：落库 + 同步内存。locked=true 即固定（不参与装箱） */
  updateIslandPosition: (islandId: string, x: number, y: number, locked?: boolean) => Promise<void>;
  /** 簇换岛（BEV-275 拖簇入岛）：改顶层簇 island_id（null=移出/未分组）落库 + 同步内存 */
  assignClusterToIsland: (clusterId: string, islandId: string | null) => Promise<void>;
  /** 删一个岛（BEV-277 撤销 independent 落位时清空岛）：解绑成员簇 island_id + 删岛行。落库 + 同步内存 */
  deleteIsland: (islandId: string) => Promise<void>;
  /** 右键新建空簇（BEV-333）：插入 0 成员簇 + 在指定画布坐标为它建单簇岛（建了就在，不命名不消失）。落库 + 同步内存，返回新岛（供进入命名） */
  createEmptyCluster: (cluster: CanvasCluster, pos: { x: number; y: number }) => Promise<CanvasIsland>;
  /** 新建笔记卡（BEV-333 公民统一）：节点=单卡簇+隐形单簇岛（游离节点退役）。落库 + 同步内存 */
  createNoteIsland: (cluster: CanvasCluster, node: CanvasNode, pos: { x: number; y: number }) => Promise<void>;
  /** 框选成簇（BEV-333 框选 PR1）：把 N 个「节点」（单簇岛）收编进一个新命名岛（默认「新分组」），
   *  卡保持同级并列（sortKey 按框选时空间顺序）；旧空岛随后清理。落库 + 重读，返回新岛 id（供进入命名） */
  formIslandFromNotes: (noteClusterIds: string[], pos: { x: number; y: number }) => Promise<string | null>;
  /** 更新节点相对位置（拖单节点）：落库 + 同步内存 */
  updateNodePosition: (nodeId: string, x: number, y: number, locked?: boolean) => Promise<void>;
  /** 改节点内容（BEV-153 属性面板：标签/类型/摘要）：落库（置 node_source=user）+ 同步内存 */
  updateNodeContent: (nodeId: string, label: string, detail: CanvasNode['detail']) => Promise<void>;
  /** 删单个节点（BEV-153）：连带删其端点边，落库 + 同步内存。项目镜头删引用节点=exclude 隐藏（BEV-172） */
  removeNode: (nodeId: string) => Promise<void>;
  /** 撤销 fork（BEV-172）：删项目副本 + 清 derive override + 还原研究边 → 恢复引用态。重读对齐内存 */
  unforkNode: (originalNodeId: string) => Promise<void>;
  /** 撤销项目内隐藏（BEV-172 exclude）：删 override → 引用节点重新出现。重读对齐内存 */
  restoreExcluded: (nodeId: string) => Promise<void>;
  /** 删整簇：连带删节点与相关边，落库 + 同步内存 */
  removeCluster: (clusterId: string) => Promise<void>;
  /** 从合并组拆出一张卡（BEV-204 来源列表「拆出」）：落库 + 重读对齐 */
  unmergeMember: (nodeId: string) => Promise<void>;
  /** 设合并组代表（BEV-204 来源列表「设为主」）：落库 + 重读对齐 */
  setMergePrimary: (nodeId: string) => Promise<void>;
  /** 应用一条「确认合并」建议（BEV-204-B 评审面）：合并 + 重读对齐 */
  applyMergeSuggestion: (suggestionId: string) => Promise<void>;
  /** 忽略一条建议（保持独立 / 知道了）：标 dismissed + 重读对齐 */
  dismissSuggestion: (suggestionId: string) => Promise<void>;
  /** 撤销一次静默合并（BEV-204-B toast）：拆出 + 标 dismissed + 重读对齐 */
  undoAutoMerge: (suggestionId: string) => Promise<void>;
  /** BEV-207：去重开始 / 结束（计数 ±1，驱动「正在识别重复…」状态条）。自动提炼与手动「整理重复」共用。 */
  beginDedup: () => void;
  endDedup: () => void;
  /** BEV-277/T7：标记 / 取消标记某簇「正在落位判定」（驱动簇卡片 + 暂存分组的「识别中」loading）。 */
  markPlacing: (clusterId: string) => void;
  unmarkPlacing: (clusterId: string) => void;

  /** 解散岛（BEV-333）：全层级拍平簇 → 散落为单簇岛。返回 { snapshot, movedCount, newIslandIds, error? } 供 toast/撤销 */
  disbandIsland: (islandId: string) => Promise<{ snapshot?: any; movedCount?: number; newIslandIds?: string[]; error?: Error } | null>;
  /** 撤销解散（BEV-333）：按快照恢复源岛及其簇层级关系。返回 { skippedCount } */
  undoDisband: (snapshot: any, newIslandIds: string[]) => Promise<{ skippedCount: number }>;

  /** 删除节点行（簇本身）：删前先提升直接子簇，置岛内顶层/沉底待归位，8s 可撤销。返回 { snapshot, childCount, error? } */
  deleteNodeRow: (clusterId: string) => Promise<{ snapshot?: any; childCount?: number; error?: Error } | null>;
  /** 撤销删除节点行：恢复被删簇及其子簇关系。返回 { skippedCount } */
  undoNodeDelete: (snapshot: any) => Promise<{ skippedCount: number }>;

  /** 框选批量删除（BEV-333）：删除全部选中岛及其内容（簇/子簇/卡/边），8s 可撤销。返回 { snapshot, deletedCount, error? } */
  batchDeleteIslands: (islandIds: string[]) => Promise<{ snapshot?: any; deletedCount?: number; error?: Error } | null>;
  /** 撤销批量删除：恢复被删岛/簇/卡/边。返回 { skippedCount } */
  restoreBatchDelete: (snapshot: any) => Promise<{ skippedCount: number }>;

  /** 卡片拖动落子（BEV-333）：执行 DropPlan（reparent/reassignIsland/sortKeys/deleteSourceIslandId）。
   *  返回 { targetTitle? } 供 toast 文案（失败返回 null）。 */
  applyCardDrop: (plan: any, srcClusterId: string) => Promise<{ targetTitle?: string } | null>;

  /** 清空内存（切书时用） */
  reset: () => void;
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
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
  pendingCitationJump: null,
  dedupRunning: 0,
  pendingPlacementIds: new Set<string>(),
  detailClusterId: null,
  setDetailClusterId: (clusterId) => set({ detailClusterId: clusterId }),
  activeClusterId: null,
  setActiveClusterId: (clusterId) => set({ activeClusterId: clusterId }),
  flashClusterIds: new Set(),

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
    const [data, islands, mergeDups, pendingSuggestions] = await Promise.all([
      svc.loadScope(scope), svc.loadIslands(scope), svc.loadMergeDupBlocks(scope), svc.loadPendingSuggestions(scope),
    ]);
    // 防止并发切换（切书/切项目）时旧数据覆盖：只有仍是当前 scope（按 scope 键比对）才写入
    const cur = get().scope;
    if (cur && svc.scopeKey(cur) === key) {
      set({ clusters: data.clusters, islands, nodes: data.nodes, edges: data.edges, mergeDups, pendingSuggestions, loading: false });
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

  addEdge: async (edge) => {
    await svc.insertEdge(edge);
    set(state => ({ edges: [...state.edges, edge] }));
  },

  removeEdge: async (edgeId) => {
    await svc.deleteEdge(edgeId);
    set(state => ({ edges: state.edges.filter(e => e.id !== edgeId) }));
  },

  updateEdgeRelation: async (edgeId, relationshipType, relationshipLabel) => {
    await svc.updateEdge(edgeId, relationshipType, relationshipLabel);
    set(state => ({
      edges: state.edges.map(e =>
        e.id === edgeId ? { ...e, relationshipType, relationshipLabel } : e),
    }));
  },

  updateEdgeHandles: async (edgeId, sourceHandle, targetHandle) => {
    await svc.updateEdgeHandles(edgeId, sourceHandle, targetHandle);
    set(state => ({
      edges: state.edges.map(e =>
        e.id === edgeId ? { ...e, sourceHandle, targetHandle } : e),
    }));
  },

  consumeFocus: () => set({ pendingFocusClusterId: null }),
  requestFocusCluster: (clusterId) => set({ pendingFocusClusterId: clusterId }),

  clearRecentCluster: () => set({ recentClusterId: null }),

  requestScrollToMessage: (messageId) => set({ pendingScrollMessageId: messageId }),
  consumeScrollToMessage: () => set({ pendingScrollMessageId: null }),

  requestFollowup: (nodeId, label) => set({ pendingFollowup: { nodeId, label } }),
  consumeFollowup: () => set({ pendingFollowup: null }),

  requestCitationJump: (citation) => set({ pendingCitationJump: citation }),
  consumeCitationJump: () => set({ pendingCitationJump: null }),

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

  updateNodePosition: async (nodeId, x, y, locked = true) => {
    // 难点2 写侧：project 镜头坐标写 canvas_layout（绝对），book 镜头写列（相对簇）；内存更新两镜头一致
    const scope = get().scope;
    if (scope?.kind === 'project') await svc.upsertLayout(scope, 'node', nodeId, x, y, locked);
    else await svc.updateNodePosition(nodeId, x, y, locked);
    set(state => {
      // BEV-174：簇自动摆放走的是 updateClusterPosition，不经过此函数 → 这里命中必是用户拖节点 → 清「新」标
      const node = state.nodes.find(n => n.id === nodeId);
      const clearRecent = !!state.recentClusterId && node?.clusterId === state.recentClusterId;
      return {
        nodes: state.nodes.map(n =>
          n.id === nodeId ? { ...n, positionX: x, positionY: y, positionLocked: locked } : n),
        ...(clearRecent ? { recentClusterId: null } : {}),
      };
    });
  },

  // 旧 addNode（BEV-153 建游离节点）已随公民统一退役——新建一律走 createNoteIsland。

  updateNodeContent: async (nodeId, label, detail) => {
    const scope = get().scope;
    const node = get().nodes.find(n => n.id === nodeId);
    // BEV-294 / PR6：结论卡板块（所属簇 archetype 非空）不走 fork——卡是一个整体，
    // 项目全景里编辑它就是改这张卡本身；fork 出的副本 clusterId=null 会让板块从卡上消失。
    // 'card' 哨兵簇同样豁免（详情页空白页修复）：BEV-297 原先让 card 节点照走 fork，
    // 但 card 卡的渲染（画布卡堆/详情页）全按「簇成员」过滤——副本无簇 = 整卡内容凭空消失，
    // 且已落库、重启不愈。故凡有簇归属的卡类节点一律就地编辑（主题镜头改它 = 改原书那张卡）。
    const sectionArch = node?.clusterId ? get().clusters.find(c => c.id === node.clusterId)?.archetype : null;
    const isCardSection = sectionArch != null;
    // 议题1 派生（BEV-172）：项目镜头下编辑「引用节点」(book 锚) 的瞬间 = fork 为项目副本，编辑落到副本。
    // 书镜头、或已是项目副本/归纳节点(project 锚)，走常规改内容。
    if (scope?.kind === 'project' && node && node.bookId != null && !isCardSection) {
      const copy = await svc.forkReferenceNode(scope.id, nodeId, label, detail);
      set(state => ({
        // 原引用节点在项目里被副本替换（原位）
        nodes: state.nodes.map(n => (n.id === nodeId ? copy : n)),
        // 内存里指向原节点的 project 研究边改连到副本（与 Rust 改库一致；book 锚边不动）
        edges: state.edges.map(e => {
          if (e.projectId == null) return e;
          let ne = e;
          if (e.sourceKind === 'node' && e.sourceNodeId === nodeId) ne = { ...ne, sourceNodeId: copy.id };
          if (e.targetKind === 'node' && e.targetNodeId === nodeId) ne = { ...ne, targetNodeId: copy.id };
          return ne;
        }),
      }));
      return;
    }
    await svc.updateNode(nodeId, label, detail);
    set(state => {
      const node = state.nodes.find(n => n.id === nodeId);
      const clearRecent = !!state.recentClusterId && node?.clusterId === state.recentClusterId;
      return {
        nodes: state.nodes.map(n =>
          n.id === nodeId ? { ...n, label, detail, nodeSource: 'user' } : n),
        ...(clearRecent ? { recentClusterId: null } : {}),
      };
    });
  },

  removeNode: async (nodeId) => {
    const scope = get().scope;
    const node = get().nodes.find(n => n.id === nodeId);
    // BEV-294 / PR6：结论卡板块不走 exclude（同 updateNodeContent 的 fork 豁免）——直接物理删
    // BEV-297：'card' 哨兵簇除外——注意与 updateNodeContent 口径「有意不同」：
    // 编辑已改为就地落原书（fork 副本无簇会掏空整卡），但删除保留 exclude（项目内隐藏、
    // 原书不动、可撤销）——删除若也穿透到原书破坏性更大，且多成员卡隐藏单成员语义自洽。
    const removeArch = node?.clusterId ? get().clusters.find(c => c.id === node.clusterId)?.archetype : null;
    const isCardSection = removeArch != null && removeArch !== 'card';
    // 项目镜头删「引用节点」(book 锚) = exclude 项目内隐藏（原书不动、可撤销）；否则物理删节点+端点边
    if (scope?.kind === 'project' && node && node.bookId != null && !isCardSection) {
      await svc.excludeReferenceNode(scope.id, nodeId);
    } else {
      await svc.deleteNode(nodeId);
    }
    set(state => {
      // BEV-174：删的若是「新」标簇里的节点，视为已动过 → 清「新」标
      const clearRecent = !!state.recentClusterId && node?.clusterId === state.recentClusterId;
      return {
        nodes: state.nodes.filter(n => n.id !== nodeId),
        // 端点命中即删：删/隐藏节点后，内存里它身上的边一并撤下（与读侧 assembleCanvas 端点失活降级一致）
        edges: state.edges.filter(e =>
          !(e.sourceKind === 'node' && e.sourceNodeId === nodeId) &&
          !(e.targetKind === 'node' && e.targetNodeId === nodeId)),
        ...(clearRecent ? { recentClusterId: null } : {}),
      };
    });
  },

  unforkNode: async (originalNodeId) => {
    const scope = get().scope;
    if (scope?.kind !== 'project') return;
    await svc.unforkReferenceNode(scope.id, originalNodeId);
    await get().loadScope(scope); // 重读对齐：副本删除、引用节点回归、研究边还原
  },

  restoreExcluded: async (nodeId) => {
    const scope = get().scope;
    if (scope?.kind !== 'project') return;
    await svc.restoreExcludedNode(scope.id, nodeId);
    await get().loadScope(scope); // 重读对齐：被隐藏的引用节点重新出现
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

  unmergeMember: async (nodeId) => {
    await svc.unmergeNode(nodeId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：组重算（剩 ≤1 自动解散）+ ×N / 融合刷新
  },

  setMergePrimary: async (nodeId) => {
    await svc.setMergePrimary(nodeId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：主切换后标题/摘要/位置改取新主
  },

  applyMergeSuggestion: async (suggestionId) => {
    await svc.applyMergeSuggestion(suggestionId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：合并落地 + 建议出列
  },

  dismissSuggestion: async (suggestionId) => {
    await svc.dismissSuggestion(suggestionId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：建议出列
  },

  undoAutoMerge: async (suggestionId) => {
    await svc.undoAutoMerge(suggestionId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：拆开 + 建议出列
  },

  beginDedup: () => set(s => ({ dedupRunning: s.dedupRunning + 1 })),
  endDedup: () => set(s => ({ dedupRunning: Math.max(0, s.dedupRunning - 1) })),

  markPlacing: (clusterId) => set(s => {
    if (s.pendingPlacementIds.has(clusterId)) return {};
    const next = new Set(s.pendingPlacementIds); next.add(clusterId);
    return { pendingPlacementIds: next };
  }),
  unmarkPlacing: (clusterId) => set(s => {
    if (!s.pendingPlacementIds.has(clusterId)) return {};
    const next = new Set(s.pendingPlacementIds); next.delete(clusterId);
    return { pendingPlacementIds: next };
  }),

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

  reset: () => set({ scope: null, clusters: [], islands: [], nodes: [], edges: [], mergeDups: {}, pendingSuggestions: [], pendingFocusClusterId: null, recentClusterId: null, pendingScrollMessageId: null, pendingFollowup: null, pendingCitationJump: null, dedupRunning: 0, pendingPlacementIds: new Set(), detailClusterId: null, activeClusterId: null, flashClusterIds: new Set() }),
}));
