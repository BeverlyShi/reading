/**
 * canvasStore/types.ts — 画布内存 store 的完整形状 CanvasStore + 切片工厂类型。
 * 从 canvasStore.ts 拆出，供主文件与各域切片共用。
 */
import type { StateCreator } from 'zustand';
import type { CanvasArticle, CanvasCluster, CanvasIsland, CanvasNode, CanvasEdge, CanvasScope, ClusterNodeKind, MergeSuggestion, Section } from '@/services/canvasService';
import type { ArticleWriteEvent } from '@/services/canvas/articleEvents';
import type { LatestOutlineChange } from '@/services/canvas/changeMarks';
import type { Citation } from '@/services/aiChatService';

export interface CanvasNotice {
  id: string;
  text: string;
  tone?: 'default' | 'error';
  action?: { label: string; onClick: () => void | Promise<void> };
}

export interface CanvasStore {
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
  /** 待 Agent 面板代发的一条用户消息（画布「生成文章」等快捷入口触发）。ChatPanel 消费后 consumeAgentMessage 清空 */
  pendingAgentMessage: { text: string } | null;
  /** BEV-244：待嵌入阅读面板执行的「进原书这一处」引用跳转。ReaderPage ready 后消费并清空。 */
  pendingCitationJump: Citation | null;
  /** BEV-207：正在跑去重的并发数（>0 时画布顶部出「正在识别重复…」状态条）。自动/手动两条流程共用，用计数避免并发误关。 */
  dedupRunning: number;
  /** 画布操作反馈浮层（删除/撤销/解散等）；显示在画布顶部居中，替代原 sonner 右下角 toast。null=不显示。 */
  canvasNotice: CanvasNotice | null;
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
  /** 大纲 2.0：该打 Agent 变更标记的簇 id（已应用未撤销、用户还没知悉）。画布绿标与大纲绿点同源。 */
  changeMarkClusterIds: Set<string>;
  /** 大纲 2.0：最近一次已应用的 Agent 变更（侧栏摘要行 + 按次撤销入口）。 */
  latestOutlineChange: LatestOutlineChange | null;
  /** 大纲 2.0：正在跑的 Agent 提炼任务数（>0 时画布顶部出「Agent 正在整理大纲…」）。 */
  outlineAgentRunning: number;
  /** 生成文章的产出物（write_article）：project 镜头随 loadScope 载入，book 镜头恒空。 */
  articles: CanvasArticle[];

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
  /** 画布侧请求 Agent 面板以用户身份发一条消息（能力归 agent，画布按钮只是快捷方式） */
  requestAgentMessage: (text: string) => void;
  /** 消费代发信号：ChatPanel 发出（或因在飞的一轮而放弃）后清空 */
  consumeAgentMessage: () => void;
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
  /** 第二段·卡片分支补积木专用：把 AI 补全的 sections 写入已落地节点的 detail。
   *  不置 node_source='user'、不清 recentClusterId、不走 project fork（AI 补全非用户编辑）。
   *  节点不存在 / 已被用户编辑 / 已有 sections 时静默跳过（守卫见实现）。 */
  patchNodeSections: (nodeId: string, sections: Section[]) => Promise<void>;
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
  /** 弹出画布操作反馈浮层；opts.duration 默认 3000ms 后自动消失（>0 才自动消），opts.tone='error' 为错误态。 */
  showCanvasNotice: (text: string, opts?: { tone?: 'default' | 'error'; action?: { label: string; onClick: () => void | Promise<void> }; duration?: number }) => void;
  dismissCanvasNotice: () => void;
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

  /** 节点弹出成独立岛：岛内簇拖出岛盒子 → 建新岛（落点钉住）把源簇挂过去，子树自动跟随；
   *  源岛清空即回收。8s 可撤销。返回 { snapshot, error? }（失败返回 null）。 */
  ejectClusterToNewIsland: (clusterId: string, pos: { x: number; y: number }) => Promise<{ snapshot?: any; error?: Error } | null>;
  /** 撤销弹出：删新岛、必要时重建源岛、还原源簇父簇/岛/排序。返回 { skipped }（源簇已消失=true）。 */
  undoEject: (snapshot: any) => Promise<{ skipped: boolean }>;

  // ── 大纲 2.0 · 用户手编大纲（阶段 3b）────────────────────────────────────────
  // 落库一律复用既有原语（outlineOps / islands / clusters），双写口径与 ChangeSet 执行器一致；
  // 每个结构性写入后 projects.outline_version +1 —— 用户编辑与 Agent 写入共享同一个版本时钟，
  // 否则 Agent 的 basedOnVersion 校验感知不到用户改动，会拿着过期大纲覆盖。

  /** 改陈述 / 改章题：簇 title 镜像节点 label（同 rewrite_node），并置 user_edited 痕迹。 */
  renameOutlineNode: (clusterId: string, text: string) => Promise<void>;
  /** 改章节标题（用户手改 → title_locked，自动命名此后不覆盖）。 */
  renameOutlineChapter: (islandId: string, title: string) => Promise<void>;
  /** 新增观点 / 问题（1 簇 + 1 节点，title=陈述句）；返回新簇 id，失败返回 null。 */
  createOutlineNode: (opts: { islandId: string | null; nodeKind: ClusterNodeKind; text: string }) => Promise<string | null>;
  /** 兄弟间上移 / 下移（写 sort_key，按 CLUSTER_SORT_GAP 插空）。 */
  reorderOutlineNode: (clusterId: string, direction: 'up' | 'down') => Promise<void>;
  /** 跨章移动：改簇的岛归属并排到该章末尾（子簇随父簇，故只对顶层簇有意义）。 */
  moveOutlineNodeToChapter: (clusterId: string, islandId: string) => Promise<void>;
  /** 移入待整理区（inbox 哨兵岛懒创建）。 */
  moveOutlineNodeToInbox: (clusterId: string) => Promise<void>;
  /** 章节上移 / 下移（写 order_index，按 ISLAND_ORDER_GAP 插空）。 */
  reorderOutlineChapter: (islandId: string, direction: 'up' | 'down') => Promise<void>;

  // ── 大纲 2.0 · Agent 变更标记与运行信号（阶段 4）──────────────────────────────

  /** 按 ChangeSet 重查本主题的变更标记（装载镜头 / 提炼跑完 / 撤销之后各一次）。 */
  refreshChangeMarks: () => Promise<void>;
  /** 知悉一个变更点（点开那张卡即算看过）：清标记并落本机痕迹，重开画布不再显示。 */
  acknowledgeChangeMark: (clusterId: string) => void;
  /** 撤销最近一次 Agent 变更（侧栏入口，与结果卡同一条确定性命令）。 */
  undoLatestOutlineChange: () => Promise<void>;
  /** Agent 提炼任务开始 / 结束（计数 ±1，驱动「Agent 正在整理大纲…」状态条）。 */
  beginOutlineAgentRun: () => void;
  endOutlineAgentRun: () => void;

  // ── 生成文章 · 产出物（批次C）────────────────────────────────────────────────

  /** 整批替换产出物（loadScope 载入 / 删除后重读）。 */
  setArticles: (articles: CanvasArticle[]) => void;
  /** 应用一条写作事件：begin upsert 该行、finish 更新终态；delta 不进 store（见切片注释）。 */
  applyArticleEvent: (event: ArticleWriteEvent) => void;
  /** 删一篇产出物（节点工具条入口）：生成中先中断写作，再硬删库行 + 同步内存。范围内的节点不受影响。 */
  removeArticle: (articleId: string) => Promise<void>;

  /** 清空内存（切书时用） */
  reset: () => void;
}

/** 切片工厂类型：set/get 针对完整 CanvasStore，T 为该切片贡献的动作子集。 */
export type CanvasSlice<T> = StateCreator<CanvasStore, [], [], T>;
