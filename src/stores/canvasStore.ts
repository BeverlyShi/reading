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
import { CanvasUndoManager, type CanvasUndoEntry } from '@/services/canvasUndo';

/** 单例撤销管理器（store 外部），生命周期与 app 同。 */
const undoManager = new CanvasUndoManager();

interface CanvasStore {
  /** 当前画布范围（BEV-157 / A-3）：book 镜头=单书，project 镜头=项目全景。null=未载入 */
  scope: CanvasScope | null;
  /** BEV-333 / F1：上次 loadScope 的 scopeKey（防止同镜头内部刷新清栈） */
  lastScopeKey: string | null;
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
  /** BEV-337：添加新岛（右键新建簇）：落库 + 同步内存 */
  addIsland: (island: CanvasIsland) => Promise<void>;
  /** 删一个岛（BEV-277 撤销 independent 落位时清空岛）：解绑成员簇 island_id + 删岛行。落库 + 同步内存 */
  deleteIsland: (islandId: string) => Promise<void>;
  /** 框选成簇（BEV-153）：插入新簇 + 把选中游离节点改挂进来（换算簇内相对坐标）。落库 + 同步内存 */
  formCluster: (cluster: CanvasCluster, moves: { id: string; x: number; y: number }[]) => Promise<void>;
  /** 更新节点相对位置（拖单节点）：落库 + 同步内存 */
  updateNodePosition: (nodeId: string, x: number, y: number, locked?: boolean) => Promise<void>;
  /** 新建单个节点（BEV-153 工具栏「+节点」）：落库 + 同步内存 */
  addNode: (node: CanvasNode) => Promise<void>;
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

  /** BEV-333：推入撤销栈。成功入栈后自动清空重做栈。 */
  pushUndo: (entry: CanvasUndoEntry) => void;
  /** BEV-333：执行撤销并推入重做栈。失败时返回错误信息。 */
  undoLast: () => Promise<{ error?: string; label?: string }>;
  /** BEV-333：执行重做并推回撤销栈。失败时返回错误信息。 */
  redoLast: () => Promise<{ error?: string; label?: string }>;
  /** BEV-333：清空撤销/重做栈（镜头切换时调）。 */
  clearUndo: () => void;
  /** BEV-333：是否有可撤销的操作（UI 用） */
  canUndo: () => boolean;
  /** BEV-333：是否有可重做的操作（UI 用） */
  canRedo: () => boolean;

  /** 清空内存（切书时用） */
  reset: () => void;
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
  scope: null,
  lastScopeKey: null,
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

  loadScope: async (scope) => {
    const key = svc.scopeKey(scope);
    // BEV-333 / F1：仅当镜头切换时清撤销栈（同镜头内部刷新如落卡、删簇等不清）
    const prevKey = get().lastScopeKey;
    if (key !== prevKey) {
      undoManager.clear();
    }
    set({ loading: true, scope, lastScopeKey: key });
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

  // BEV-337：添加新岛（右键新建簇）
  addIsland: async (island) => {
    await svc.insertIsland(island);
    set(state => ({
      islands: [...state.islands, island],
    }));
  },

  deleteIsland: async (islandId) => {
    await svc.deleteIsland(islandId);
    set(state => ({
      islands: state.islands.filter(i => i.id !== islandId),
      clusters: state.clusters.map(c => c.islandId === islandId ? { ...c, islandId: null } : c),
    }));
  },

  formCluster: async (cluster, moves) => {
    // 先插空簇行，再把每个游离节点改挂进来（与 insertCluster 同款逐条 execute）
    await svc.insertCluster(cluster, [], []);
    for (const m of moves) {
      await svc.updateNodeCluster(m.id, cluster.id, m.x, m.y, true);
    }
    const moveMap = new Map(moves.map(m => [m.id, m]));
    set(state => ({
      clusters: [...state.clusters, cluster],
      nodes: state.nodes.map(n => {
        const m = moveMap.get(n.id);
        return m ? { ...n, clusterId: cluster.id, positionX: m.x, positionY: m.y, positionLocked: true } : n;
      }),
    }));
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

  addNode: async (node) => {
    await svc.insertNode(node);
    set(state => ({
      nodes: [...state.nodes, node],
      ...(state.recentClusterId && node.clusterId === state.recentClusterId ? { recentClusterId: null } : {}),
    }));
  },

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

  pushUndo: (entry) => {
    undoManager.push(entry);
  },

  undoLast: async () => {
    return undoManager.undo();
  },

  redoLast: async () => {
    return undoManager.redo();
  },

  clearUndo: () => {
    undoManager.clear();
  },

  canUndo: () => {
    return undoManager.canUndo();
  },

  canRedo: () => {
    return undoManager.canRedo();
  },

  reset: () => {
    undoManager.clear();
    set({ scope: null, lastScopeKey: null, clusters: [], islands: [], nodes: [], edges: [], mergeDups: {}, pendingSuggestions: [], pendingFocusClusterId: null, recentClusterId: null, pendingScrollMessageId: null, pendingFollowup: null, pendingCitationJump: null, dedupRunning: 0, pendingPlacementIds: new Set(), detailClusterId: null, activeClusterId: null });
  },
}));
