/**
 * ConversationCanvas — 右栏对话驱动画布（C2-S1 BEV-122 / C2-S2 BEV-123 / C3 BEV-120）
 *
 * C3（本次）：开启手动连线 onConnect → 跨簇校验 + 无向去重 → 单次 RAG 关系判定
 *   （canvasRelationService）→ 命中落定 user 边（带书中证据），无命中/无关系回退手动选关系。
 *
 * 把 C1 写入的簇数据用 React Flow 渲染为空间图：
 * - 簇 → clusterGroup 父节点（浅色背景包围盒），尺寸按子节点 bbox + padding 实时算
 * - 簇内节点 → child 节点（parentId 指向簇，position 为相对偏移）
 * - 簇内边 → 普通 edge（contrasts_with 无箭头，其余 ArrowClosed，边上显示 label）
 *
 * S1：只读渲染 + pan/zoom + 视图控件（BEV-226 自定义缩放药丸）+ 空状态。
 * S2（本次）：
 * - 拖整簇 / 拖单节点 → onNodeDragStop 落库（位置往返一致：group 位置吸收 padding
 *   偏移，子节点存原始相对坐标，落库时用同一 offset 反算，避免重开漂移）
 * - 新簇自动竖向摆放（落库 + position_locked）
 * - 删整簇（hover 删除入口 → dialog 二次确认 → 连带删节点与相关边）
 * 不做：节点/边卡片、全屏、面板改宽自适应（S3）。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  ConnectionMode,
  MarkerType,
  SelectionMode,
  useReactFlow,
  type Node,
  type Edge,
  type NodeTypes,
  type NodeMouseHandler,
  type EdgeMouseHandler,
  type OnNodeDrag,
  type OnConnect,
  type OnConnectEnd,
  type OnSelectionChangeFunc,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { toast } from 'sonner';

import { useCanvasStore } from '@/stores/canvasStore';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Trash2, Plus, Minus, Maximize, BoxSelect, Loader2, LayoutGrid, Shuffle } from 'lucide-react';
import { CanvasNodeComp, type CanvasRFNode } from './CanvasNode';
import { ClusterGroupNodeComp } from './ClusterGroupNode';
import { ConclusionCardNodeComp, estimateCardSize, type ConclusionCardData } from './ConclusionCardNode';
import { SubtopicDetailPanel } from './SubtopicDetailPanel';
import { TopicNodeComp, ClusterTitleNodeComp } from './HierarchyNodes';
import { IslandRegionNodeComp } from './IslandRegionNode';
import {
  buildClusterForest, buildForestLayout, sourceKeyOf,
  TOPIC_ID, SYNTHESIS_SOURCE, cluNodeId, TREE_SIZE, type CollapseState, type ClusterTreeNode,
} from './canvasTree';
import { foldMergeGroups, redirectEdgesToPrimary } from './canvasMergeView';
import { PendingClusterBoxComp } from './PendingClusterBox';
import { useBookStore } from '@/stores/bookStore';
import { CanvasInfoCard, type CanvasCardSelection } from './CanvasInfoCard';
import { RelationPicker } from './RelationPicker';
import {
  computeClusterBox, estimateCollapsedSize, staggerPosition, computeAutoPlacement,
  CLUSTER_PADDING, facingSide, type ClusterBox, type HandleSide,
} from './canvasLayout';
import { buildIslandLayout, type IslandInput } from './canvasIslands';
import { REL_LABEL_CN, getClusterMergeImpact, getNodeSources, getScopeTitle, type CanvasCluster, type CanvasNode, type CanvasScope, type NodeDetail, type NodeSubCard, type RelationshipType } from '@/services/canvasService';
import type { Citation } from '@/services/aiChatService';
import { findTranscriptMsByQuote } from '@/services/transcriptReadService';
import { inferCrossClusterRelation } from '@/services/canvasRelationService';
import { getCanvasSkipDeleteConfirm, saveCanvasSkipDeleteConfirm } from '@/services/bookService';

const NODE_TYPES: NodeTypes = {
  clusterGroup: ClusterGroupNodeComp as NodeTypes[string],
  canvasNode: CanvasNodeComp as NodeTypes[string],
  conclusionCard: ConclusionCardNodeComp as NodeTypes[string],
  pendingClusterBox: PendingClusterBoxComp as NodeTypes[string],
  // BEV-251/260 层级树骨架节点（来源层已移除）
  topicNode: TopicNodeComp as NodeTypes[string],
  clusterTitleNode: ClusterTitleNodeComp as NodeTypes[string],
  // BEV-274 群岛软轮廓区
  islandRegion: IslandRegionNodeComp as NodeTypes[string],
};

/** 合成「未分组」岛的 id（容纳尚未分到任何岛的顶层主题簇，保证 islandMode 下不丢簇） */
const UNASSIGNED_ISLAND = '__unassigned__';

// BEV-213：连线翻边判定。facingSide / HandleSide 提到 canvasLayout 共享（画布与提炼共用）。
const OPPOSITE: Record<HandleSide, HandleSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
// 翻边判定（BEV-213）：仅当锚点贴在「正背面」（线必穿卡）才翻到朝向边；
// 垂直相邻的边保留用户选择；老边/未锚定（null）不干预（RF 默认就近已不穿卡）。
function reanchor(stored: string | null, facing: HandleSide): string | null {
  if (!stored) return stored;
  return stored === OPPOSITE[facing] ? facing : stored;
}

interface CuratePicks { nodeIds: string[]; clusterIds: string[] }

interface ConversationCanvasProps {
  /** book 镜头：单书画布（现状）。与 scope 二选一。 */
  bookId?: string;
  /** 通用范围（BEV-176 / B-2）：book 镜头或 project 镜头（项目全景）。优先于 bookId。 */
  scope?: CanvasScope;
  /**
   * 框选加入态（BEV-160 / D · AC1）：传入即进入「策展选择」只读模式——
   * 左键拖拽框选节点/簇（中键/右键平移），底部确认「加入研究画布」。不可编辑/连线/删除。
   */
  curate?: {
    bookTitle: string;
    onConfirm: (picks: CuratePicks) => void;
    onCancel: () => void;
  };
  /** BEV-160 就近直达（AC2 ①）：全景里 book 锚领地「阅读这本」→ 切到来源书阅读。 */
  /** seekMs（BEV-250）：转写来源「看原文」时携带时间码（毫秒），父层据此把转写阅读器跳到这一刻。 */
  onReadSource?: (bookId: string, seekMs?: number) => void;
  /** BEV-211：左侧阅读面板当前占用宽度（px，关=0）。变化时画布按容器宽度反向平移视口，把内容钉在原地（翻书不晃）。 */
  readingPanelWidth?: number;
  /** BEV-249 聚焦 dim：只看某本书时，其他书的节点/簇/连线变暗（位置不动）。null = 看全部。 */
  focusBookId?: string | null;
}

function CanvasInner({ bookId, scope: scopeProp, curate, onReadSource, readingPanelWidth = 0, focusBookId = null }: ConversationCanvasProps) {
  const curateMode = !!curate;
  // BEV-190：内容节点显示书的作者/格式，从书架 store 解析（label 兜底书名）
  const allBooks = useBookStore(s => s.books);
  // 框选加入选中集（RF 原生多选 → 派生）。
  const [curatePicks, setCuratePicks] = useState<CuratePicks>({ nodeIds: [], clusterIds: [] });
  const clusters = useCanvasStore(s => s.clusters);
  const islands = useCanvasStore(s => s.islands);
  const regroupIslands = useCanvasStore(s => s.regroupIslands);
  const updateIslandTitle = useCanvasStore(s => s.updateIslandTitle);
  const updateIslandPosition = useCanvasStore(s => s.updateIslandPosition);
  const assignClusterToIsland = useCanvasStore(s => s.assignClusterToIsland);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const pendingPlacementIds = useCanvasStore(s => s.pendingPlacementIds);
  const loading = useCanvasStore(s => s.loading);
  const loadScope = useCanvasStore(s => s.loadScope);
  const updateClusterPosition = useCanvasStore(s => s.updateClusterPosition);
  const updateClusterTitle = useCanvasStore(s => s.updateClusterTitle);
  const setClusterExpanded = useCanvasStore(s => s.setClusterExpanded);
  const formCluster = useCanvasStore(s => s.formCluster);
  const updateNodePosition = useCanvasStore(s => s.updateNodePosition);
  const removeCluster = useCanvasStore(s => s.removeCluster);
  const addEdge = useCanvasStore(s => s.addEdge);
  const removeEdge = useCanvasStore(s => s.removeEdge);
  const updateEdgeRelation = useCanvasStore(s => s.updateEdgeRelation);
  const updateEdgeHandles = useCanvasStore(s => s.updateEdgeHandles);
  const addNode = useCanvasStore(s => s.addNode);
  const updateNodeContent = useCanvasStore(s => s.updateNodeContent);
  const removeNode = useCanvasStore(s => s.removeNode);
  const mergeDups = useCanvasStore(s => s.mergeDups);
  const unmergeMember = useCanvasStore(s => s.unmergeMember);
  const setMergePrimary = useCanvasStore(s => s.setMergePrimary);
  const pendingFocus = useCanvasStore(s => s.pendingFocusClusterId);
  const consumeFocus = useCanvasStore(s => s.consumeFocus);
  // BEV-174：刚提炼落地的新簇 id（持续「新」标 + 虚线发光框，由 store 在用户编辑/撤销/切书时清）
  const recentClusterId = useCanvasStore(s => s.recentClusterId);
  const requestScrollToMessage = useCanvasStore(s => s.requestScrollToMessage);
  const requestCitationJump = useCanvasStore(s => s.requestCitationJump);
  const requestFollowup = useCanvasStore(s => s.requestFollowup);
  const dedupRunning = useCanvasStore(s => s.dedupRunning);
  const { fitView, zoomIn, zoomOut, screenToFlowPosition, setCenter, getNode, getInternalNode, getViewport, setViewport } = useReactFlow();

  // 统一范围（BEV-176 / B-2）：优先 scope，否则回退 book 镜头（向后兼容现有 bookId 调用方）。
  // 用 primitives 做 memo 依赖，避免父层 inline scope 对象每帧换身份触发重载。
  const scopeKind = scopeProp?.kind ?? 'book';
  const scopeId = scopeProp?.id ?? bookId ?? '';
  const scope = useMemo<CanvasScope>(() => ({ kind: scopeKind, id: scopeId }), [scopeKind, scopeId]);
  // 新建簇/节点/边的锚点：book 镜头锚书、project 镜头锚项目（A 的 book XOR project 不变量）
  const anchor = useMemo(
    () => (scope.kind === 'book'
      ? { bookId: scope.id, projectId: null as string | null }
      : { bookId: null as string | null, projectId: scope.id }),
    [scope],
  );

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  // BEV-222「整理重复」：项目镜头手动回扫去重的进行态（防重入 + 按钮文案）
  // BEV-205：删本批次后会「降级保留」的跨批次合并卡标题（删前算好，供确认弹窗提示）
  const [pendingDeleteImpact, setPendingDeleteImpact] = useState<string[]>([]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // BEV-144：删除簇「以后不再提示」——弹窗内勾选态 + 已持久化的全局跳过偏好
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [skipDeleteConfirm, setSkipDeleteConfirm] = useState(false);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  // BEV-153：选中的节点 id（驱动选中环 + 快捷键删除）
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // BEV-153：右键空白处的「新建节点」菜单（屏幕坐标）
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);
  // BEV-153：刚新建、需挂载即聚焦标题的节点 id（右键新建 / 把手拖出建点的即时命名）
  const [autoFocusNodeId, setAutoFocusNodeId] = useState<string | null>(null);
  // BEV-153 框选成簇：框选模式（平拖即画框）、被框中的游离节点 id 集、刚成簇待命名的簇 id
  const [boxSelectMode, setBoxSelectMode] = useState(false);
  const [selectedFreeIds, setSelectedFreeIds] = useState<Set<string>>(new Set());
  const [autoEditClusterId, setAutoEditClusterId] = useState<string | null>(null);
  // 框选拖拽中只更新 ref（不触发渲染，避免每帧重算 rfNodes 导致闪烁）；松手才提交到 state
  const boxSelectionRef = useRef<Set<string>>(new Set());
  // 卡片选中态：与簇删除选中态（selectedClusterId）相互独立，不混用
  const [selectedCard, setSelectedCard] = useState<CanvasCardSelection | null>(null);
  // 新簇加入后的短暂高亮（S3b）
  const [highlightClusterId, setHighlightClusterId] = useState<string | null>(null);
  // BEV-174：用户点击查看后隐藏新簇的「新」标 + 虚线框。与撤销令牌（recentClusterId）解耦——
  // 点击 = 已看到，不等于接受；「撤销此次」仍只在编辑新簇 / 再提炼 / 切书时才失效。
  const [dismissedNewId, setDismissedNewId] = useState<string | null>(null);
  // C3：连线分析中的临时边（dashed「分析中…」），落定/取消后清除
  const [pendingEdge, setPendingEdge] = useState<{ source: string; target: string } | null>(null);
  // C3：检索无证据 / AI 判无关系时的手动关系回退（携带用户拖拽的两端 node_id）
  const [fallbackConn, setFallbackConn] = useState<{ source: string; target: string; sourceHandle: string | null; targetHandle: string | null } | null>(null);
  // BEV-154：点选已有边「改关系」时，正在编辑的边 id（打开 RelationPicker）
  const [editRelEdgeId, setEditRelEdgeId] = useState<string | null>(null);
  // S3：展开的富节点 id 集合（纯前端视图态、不落库；支持多开，展开浮起不参与布局位移）
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  // BEV-294 / PR1：下钻抽屉（drillNodeId / ConclusionDrillDrawer）退役——溯源收敛为卡底统一「看原文」。
  // 结论卡折叠/展开（持久化，与上面节点级 handleToggleExpand 的临时态无关）：
  // 读 store 当前 cardExpanded 取反 → 落库 + 触发岛重排。
  const handleToggleCardExpand = useCallback((clusterId: string) => {
    const cur = useCanvasStore.getState().clusters.find(c => c.id === clusterId)?.cardExpanded ?? false;
    void setClusterExpanded(clusterId, !cur);
  }, [setClusterExpanded]);

  // BEV-295：子话题详情面板——点子簇胶囊进面板（取代就地展开）。
  //  detailClusterId = 面板正在阅读的簇；null = 面板关闭。detailCollapsedIds = 子树里用户手动折叠的节点。
  const [detailClusterId, setDetailClusterId] = useState<string | null>(null);
  const [detailCollapsedIds, setDetailCollapsedIds] = useState<Set<string>>(new Set());
  // 面板关闭后「返回定位」：高亮最初点开的那个胶囊簇（选中环，画布上可见）
  const detailOpenedRef = useRef<string | null>(null);
  const handleOpenDetail = useCallback((clusterId: string) => {
    detailOpenedRef.current = clusterId;
    setDetailCollapsedIds(new Set());
    setDetailClusterId(clusterId);
  }, []);
  const handleDetailNavigate = useCallback((clusterId: string) => setDetailClusterId(clusterId), []);
  const handleDetailClose = useCallback(() => {
    setDetailClusterId(null);
    if (detailOpenedRef.current) setSelectedClusterId(detailOpenedRef.current);
  }, []);
  useEffect(() => {
    if (!detailClusterId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') handleDetailClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [detailClusterId, handleDetailClose]);
  const handleDetailToggleCollapse = useCallback((id: string) => {
    setDetailCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // BEV-260 钻入式聚焦（纯前端、不落库——MVP）。
  //  focusClusterId = null → 概览：主题 → 多级簇，全是干净 pill，不渲大框、不画跨簇连线。
  //  focusClusterId = 某簇 → 聚焦：只显示该簇大框 + 其直接子簇 pill + 面包屑，跨簇连线按需。
  const [topicCollapsed, setTopicCollapsed] = useState(false);
  const [focusClusterId, setFocusClusterId] = useState<string | null>(null);
  // BEV-274 群岛模式开关：与现四向树并存，开发期可随时切回（隔离风险）。重新分组进行态。
  const [islandMode, setIslandMode] = useState(false);
  const [regrouping, setRegrouping] = useState(false);

  const wrapperRef = useRef<HTMLDivElement>(null);
  // 给 length 全局 fitView 与 ResizeObserver 守卫用：聚焦进行中不抢镜头
  const pendingFocusRef = useRef<string | null>(null);
  pendingFocusRef.current = pendingFocus;
  // BEV-211 翻书不晃：跟踪画布容器上次宽度 + 标记「阅读面板正在改宽」的窗口。
  // 面板改宽期间不做 fitView 重排，改为按容器宽度变化量反向平移视口，把内容钉在固定右缘（Agent 侧）。
  const prevContainerWidthRef = useRef(0);
  const panelResizingRef = useRef(false);
  // 跳过偏好同步进 ref：让 requestDeleteCluster 身份稳定，不随偏好变动重建（否则 rfNodes 里的删除回调会变陈旧）
  const skipDeleteConfirmRef = useRef(false);
  skipDeleteConfirmRef.current = skipDeleteConfirm;
  // 是否已对本书做过首帧自动适配——只在数据首次就绪时 fit 一次，之后用户建点/编辑不再抢镜头
  const didInitialFitRef = useRef(false);

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖 ChatPanel 已 load
  useEffect(() => {
    didInitialFitRef.current = false; // 换范围重置：新数据就绪后再自动适配一次
    loadScope(scope);
  }, [scope, loadScope]);

  // BEV-144：载入「以后不再提示」偏好——勾选过则后续删除簇直接执行
  useEffect(() => {
    getCanvasSkipDeleteConfirm().then(setSkipDeleteConfirm).catch(() => {});
  }, []);

  // 删除簇统一入口：勾选过「不再提示」→ 直接删（失败用 toast 兜底，无弹窗承载错误）；否则走二次确认弹窗
  const requestDeleteCluster = useCallback((id: string) => {
    if (skipDeleteConfirmRef.current) {
      // 直接删：先算「降级保留」影响，删完用 toast 告知（BEV-205）
      void (async () => {
        const impact = await getClusterMergeImpact(id).catch(() => ({ survivingLabels: [] as string[] }));
        try {
          await removeCluster(id);
          setSelectedClusterId(prev => (prev === id ? null : prev));
          const labels = impact.survivingLabels;
          if (labels.length > 0) {
            toast(`已保留 ${labels.length} 张跨批次合并卡（「${labels[0]}」${labels.length > 1 ? ' 等' : ''}只移除了本批这份）`);
          }
        } catch (err) {
          console.error('[canvas] 删除图块失败:', err);
          toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    } else {
      // 走确认弹窗：删前算好影响，在弹窗里提示「会降级保留哪几张」（BEV-205）
      setPendingDeleteImpact([]);
      void getClusterMergeImpact(id).then(i => setPendingDeleteImpact(i.survivingLabels)).catch(() => {});
      setPendingDeleteId(id);
    }
  }, [removeCluster]);

  // nodeId → 节点 / clusterId → 簇（点击分流、展开、跳转溯源共用）
  const nodeById = useMemo(() => {
    const m = new Map<string, CanvasNode>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);
  const clusterById = useMemo(() => {
    const m = new Map<string, CanvasCluster>();
    for (const c of clusters) m.set(c.id, c);
    return m;
  }, [clusters]);

  // BEV-204：渲染前折叠合并组——合并组只渲主卡（带 ×N / 来源列表 / 融合积木），副卡隐去。
  // 下游所有「按 nodes 渲染」改用 foldedNodes；nodeById 仍用全量 nodes（点击/查找需含被折叠的副卡）。
  // BEV-221：bookId→书名，喂合并卡来源标签显「来自《书名》」（书名取自已加载的 allBooks）
  const bookTitleById = useMemo(() => new Map(allBooks.map(b => [b.id, b.title])), [allBooks]);
  const { renderNodes: foldedNodes, metaByPrimary, primaryByMember } = useMemo(
    () => foldMergeGroups(nodes, clusters, new Map(Object.entries(mergeDups)), bookTitleById),
    [nodes, clusters, mergeDups, bookTitleById],
  );

  // BEV-251：镜头标题（主题根节点名）。project→项目名；book→该书主题名/书名。scope 变化时取一次。
  const [scopeTitle, setScopeTitle] = useState('');
  useEffect(() => {
    getScopeTitle(scope).then(setScopeTitle).catch(() => setScopeTitle(''));
  }, [scope]);

  // S3：展开/收起富节点（多开；纯前端 state，不落库、不触发整图重排——浮起语义）
  const handleToggleExpand = useCallback((nodeId: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
      return next;
    });
  }, []);

  // BEV-260：收起一个展开的簇（簇框头部箭头）→ 回到标题 pill
  // BEV-260：聚焦态簇框头部箭头 = 退出到父簇（无父则回概览）
  const handleExitFocus = useCallback((cid: string) => {
    setFocusClusterId(clusterById.get(cid)?.parentClusterId ?? null);
  }, [clusterById]);

  // S3：富节点「来自对话」→ 经共享信号请求左栏对话滚动定位到簇来源消息（决策 E）
  const handleJumpToSource = useCallback((nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node?.clusterId) return;
    const sourceMessageId = clusterById.get(node.clusterId)?.sourceMessageId;
    if (sourceMessageId) requestScrollToMessage(sourceMessageId);
  }, [nodeById, clusterById, requestScrollToMessage]);

  // S5 BEV-132：从节点「深入追问」→ 携带锚点 id + label 发信号给左栏对话（ChatPanel 接入锚点态）
  const handleAskFollowup = useCallback((nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node) return;
    requestFollowup(nodeId, node.label);
  }, [nodeById, requestFollowup]);

  // BEV-248：节点「看原文」→ 进原书这一处。有捕获的来源（引文+CFI，BEV-244）→ 召回阅读面板 + 精确跳转高亮；
  // 无来源（旧节点）→ 退回打开来源书（book/章级）。来源书取节点锚书，缺则取所属簇的来源书。
  const handleReadOrigin = useCallback(async (nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node) return;
    const sources = await getNodeSources(nodeId).catch(() => []);
    const src = sources.find(s => s.cfi) ?? sources[0];
    const clusterBook = node.clusterId ? clusterById.get(node.clusterId)?.sourceBookId ?? null : null;
    const bookId = src?.bookId ?? node.bookId ?? clusterBook;
    if (!bookId) { toast('这个节点没有可追溯的原文出处'); return; }
    // BEV-250：转写来源用时间码哨兵 t:<ms> 定位（无 CFI）——交给父层把转写阅读器跳到这一刻。
    const tc = /^t:(\d+)/.exec(src?.cfi ?? '');
    if (tc) {
      onReadSource?.(bookId, Number(tc[1]));
      return;
    }
    // BEV-250 兜底：转写来源但来源行没存时间码哨兵（旧 AI 节点 cfi=null）→ 用引文回查 chunk 时间码。
    const isTranscript = allBooks.find(b => b.id === bookId)?.format === 'transcript';
    if (isTranscript && src?.quote) {
      const ms = await findTranscriptMsByQuote(bookId, src.quote).catch(() => null);
      if (ms != null) {
        onReadSource?.(bookId, ms);
        return;
      }
    }
    onReadSource?.(bookId); // 召回左侧阅读面板，切到来源书
    if (src?.cfi) {
      const citation: Citation = {
        no: 0, chunkIndex: 0, quote: src.quote, text: src.quote,
        jumpCfi: src.cfi, highlightCfis: [src.cfi],
      };
      requestCitationJump(citation); // ReaderPage ready 后消费 → displayToCfi + 高亮
    }
  }, [nodeById, clusterById, allBooks, onReadSource, requestCitationJump]);

  // BEV-294 / PR1：结论卡卡底「看原文」——卡级出处。取簇内 orderIndex 最小、且非用户手加
  //（origin ≠ 'user'，手加节点无原文出处，PR6 记账）的要点做跳转锚，
  // 复用节点级 handleReadOrigin 的完整跳转链路（sources → CFI/时间码 → 召回阅读面板；无来源退回开源书）。
  const handleCardReadOrigin = useCallback((clusterId: string) => {
    const st = useCanvasStore.getState();
    const first = st.nodes
      .filter(n => n.clusterId === clusterId && n.detail?.origin !== 'user')
      .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))[0];
    if (first) void handleReadOrigin(first.id);
  }, [handleReadOrigin]);

  // ── BEV-294 / PR6：结论卡编辑模式回调（就地改文字 / 子卡覆写 / 插删板块 / 改标题结论）。
  //    origin 记账：用户改 AI 文字 → 'user-edited'；手加 → 'user'（写进 detail_json，零迁移）。──
  const handleEditSaveText = useCallback((nodeId: string, label: string) => {
    const st = useCanvasStore.getState();
    const n = st.nodes.find(x => x.id === nodeId);
    if (!n) return;
    const base: NodeDetail = n.detail ?? { role: 'point', summary: '', sections: [] };
    st.updateNodeContent(nodeId, label, { ...base, origin: base.origin === 'user' ? 'user' : 'user-edited' })
      .catch(err => console.error('[Canvas] 保存板块文字失败:', err));
  }, []);

  const handleEditSaveSubCard = useCallback((nodeId: string, sub: NodeSubCard | null) => {
    const st = useCanvasStore.getState();
    const n = st.nodes.find(x => x.id === nodeId);
    if (!n) return;
    const base: NodeDetail = n.detail ?? { role: 'point', summary: '', sections: [] };
    const detail: NodeDetail = { ...base };
    if (sub) detail.subCard = sub;
    else delete detail.subCard; // 子级删空 → 摘除子卡键，板块退回纯文字行
    st.updateNodeContent(nodeId, n.label, detail)
      .catch(err => console.error('[Canvas] 保存子卡失败:', err));
  }, []);

  const handleEditSaveHeadline = useCallback((clusterId: string, headline: string) => {
    useCanvasStore.getState().updateClusterHeadline(clusterId, headline)
      .catch(err => console.error('[Canvas] 保存结论失败:', err));
  }, []);
  const handleEditSaveTitle = useCallback((clusterId: string, title: string) => {
    void updateClusterTitle(clusterId, title);
  }, [updateClusterTitle]);

  const handleAddSection = useCallback((clusterId: string, afterNodeId: string | null, label: string) => {
    const st = useCanvasStore.getState();
    const c = st.clusters.find(x => x.id === clusterId);
    if (!c) return;
    const sibs = st.nodes
      .filter(n => n.clusterId === clusterId)
      .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
    const at = afterNodeId ? sibs.findIndex(n => n.id === afterNodeId) + 1 : sibs.length;
    // 后续板块 orderIndex 顺延（重编为连续序号，容错历史空洞）
    const reorder = sibs.slice(at).map((n, i) => ({ id: n.id, orderIndex: at + 1 + i }));
    const node: CanvasNode = {
      id: crypto.randomUUID(), bookId: c.bookId, projectId: c.projectId, clusterId,
      label, detail: { role: 'point', summary: '', sections: [], origin: 'user' },
      slot: c.archetype === 'chain' ? 'step' : 'point', orderIndex: at,
      nodeSource: 'user', derivedFromNodeId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: Date.now(),
    };
    st.insertCardSection(node, reorder)
      .catch(err => console.error('[Canvas] 插入板块失败:', err));
  }, []);

  // 选中态完全由本组件 state 驱动（不用 RF 内部选中，否则受控 nodes 重渲染会把它冲掉）
  // 点击对象分流：富节点 → 展开（卡片内 header 处理，此处不响应）；旧节点 → 节点卡片；
  // 簇背景 → 选中簇（删整簇）；各态互斥清空对方（决策 E）。
  const handleNodeClick: NodeMouseHandler = useCallback((_e, node) => {
    setPaneMenu(null);
    // 单击任一节点 = 结束上一次框选（避免「成簇」按钮残留）
    boxSelectionRef.current = new Set();
    setSelectedFreeIds(prev => (prev.size ? new Set() : prev));
    // BEV-174：点击新簇 / 其节点 = 已看到 → 清掉「新」标 + 虚线框（撤销令牌不受影响）
    const recent = useCanvasStore.getState().recentClusterId;
    const clickedClusterId = node.type === 'clusterGroup' ? node.id : node.parentId ?? null;
    if (recent && clickedClusterId === recent) setDismissedNewId(recent);
    // BEV-251：层级树骨架节点 → 收起/展开其下一层（点节点即切收展）
    if (node.type === 'topicNode') {
      setTopicCollapsed(v => !v);
      return;
    }
    if (node.type === 'clusterTitleNode') {
      setFocusClusterId(node.id.slice('clu:'.length)); // BEV-260：点 pill = 进入该簇
      return;
    }
    if (node.type === 'clusterGroup') {
      setSelectedClusterId(node.id);
      setSelectedNodeId(null);
      setSelectedCard(null);
    } else if (node.type === 'canvasNode') {
      // BEV-153：点节点 → 选中（驱动选中环；编辑/展开走卡内交互，stopPropagation 不冲突）
      setSelectedNodeId(node.id);
      setSelectedClusterId(null);
      setSelectedCard(null);
    }
  }, []);

  // 点击边 → 边卡片（清簇/节点选中）
  const handleEdgeClick: EdgeMouseHandler = useCallback((_e, edge) => {
    setPaneMenu(null);
    setSelectedCard({ kind: 'edge', id: edge.id });
    setSelectedClusterId(null);
    setSelectedNodeId(null);
  }, []);
  // 点空白 → 关闭卡片 + 清簇/节点选中 + 关右键菜单
  const handlePaneClick = useCallback(() => {
    setSelectedClusterId(null);
    setSelectedNodeId(null);
    setSelectedCard(null);
    setPaneMenu(null);
    boxSelectionRef.current = new Set();
    setSelectedFreeIds(prev => (prev.size ? new Set() : prev));
  }, []);

  // 右键空白 → 弹「新建节点」菜单（方案 B），记录屏幕坐标
  const handlePaneContextMenu = useCallback((event: ReactMouseEvent | MouseEvent) => {
    event.preventDefault();
    setPaneMenu({ x: event.clientX, y: event.clientY });
  }, []);

  // ── 手动连线（C3 节点↔节点 RAG / BEV-154 簇连线朴素线 / 同簇可重连）───────────
  const onConnect: OnConnect = useCallback(async (conn) => {
    const { source, target } = conn;
    if (!source || !target || source === target) return;
    // BEV-213：把手 id = 拉出 / 落下的那条边（'top'|'right'|'bottom'|'left'）；老路径可能为空
    const sHandle = conn.sourceHandle ?? null;
    const tHandle = conn.targetHandle ?? null;
    const sIsCluster = clusterById.has(source);
    const tIsCluster = clusterById.has(target);
    const sNode = nodeById.get(source);
    const tNode = nodeById.get(target);
    // 端点必须都能解析为「簇」或「节点」，否则忽略
    if ((!sIsCluster && !sNode) || (!tIsCluster && !tNode)) return;
    // BEV-190 P0-1 决策：内容节点不参与连线（组件无 Handle，此处双保险）
    if (sNode?.nodeType === 'content' || tNode?.nodeType === 'content') return;

    // 无向去重（端点 id 比对；簇 id / 节点 id 均为 UUID 不冲突）
    const dup = edges.some(e =>
      (e.sourceNodeId === source && e.targetNodeId === target) ||
      (e.sourceNodeId === target && e.targetNodeId === source));
    if (dup) { toast('这两者之间已有连线'); return; }

    // BEV-154：任一端是簇 → 朴素线（不调 AI 判关系），直接落 user 边、relationship_type=null
    if (sIsCluster || tIsCluster) {
      try {
        await addEdge({
          id: crypto.randomUUID(),
          ...anchor,
          sourceNodeId: source,
          targetNodeId: target,
          sourceKind: sIsCluster ? 'cluster' : 'node',
          targetKind: tIsCluster ? 'cluster' : 'node',
          sourceHandle: sHandle,
          targetHandle: tHandle,
          relationshipLabel: null,
          relationshipType: null,
          evidenceQuote: null,
          edgeSource: 'user',
          createdAt: Date.now(),
        });
      } catch (err) {
        console.error('[canvas] 簇连线写入失败:', err);
        toast('连线失败，请重试');
      }
      return;
    }

    // 两端皆节点 → RAG 判定关系。BEV-154 起解除「仅跨簇」限制：同簇也允许手动连线，
    // 否则用户删掉 AI 提炼的簇内边后无法重连（同簇被静默拒绝，表现为线一碰圆点就消失）。
    if (!sNode || !tNode) return;

    // project 镜头：跨书连线不走单书 RAG 证据判定，直接进手动关系选择器（跨书 RAG 归 F/BEV-162）
    if (scope.kind !== 'book') { setFallbackConn({ source, target, sourceHandle: sHandle, targetHandle: tHandle }); return; }

    setPendingEdge({ source, target });
    try {
      const rel = await inferCrossClusterRelation(scope.id, sNode.label, tNode.label);
      if (rel) {
        // 决策1：方向以 LLM 判定为准（backward 调换两端；对比关系 service 已固定 forward）。
        // 锚点把手随端点一起调换，始终贴对应节点被拉/落的那条边。
        const [src, tgt, srcH, tgtH] = rel.direction === 'backward'
          ? [target, source, tHandle, sHandle]
          : [source, target, sHandle, tHandle];
        await addEdge({
          id: crypto.randomUUID(),
          ...anchor,
          sourceNodeId: src,
          targetNodeId: tgt,
          sourceKind: 'node',
          targetKind: 'node',
          sourceHandle: srcH,
          targetHandle: tgtH,
          relationshipLabel: rel.relationshipLabel,
          relationshipType: rel.relationshipType,
          evidenceQuote: rel.evidenceQuote,
          edgeSource: 'user',
          createdAt: Date.now(),
        });
      } else {
        // 决策5：无命中 / 无明确关系 → 统一回退到手动选择器
        setFallbackConn({ source, target, sourceHandle: sHandle, targetHandle: tHandle });
      }
    } catch (err) {
      console.warn('[canvas] 关系判定失败，回退手动选择:', err);
      setFallbackConn({ source, target, sourceHandle: sHandle, targetHandle: tHandle });
    } finally {
      setPendingEdge(null);
    }
  }, [scope, anchor, nodeById, clusterById, edges, addEdge]);

  // 回退选择器：选定关系 → 按用户拖拽方向建无证据边（决策1 回退分支）
  const handleFallbackSelect = useCallback(async (type: RelationshipType) => {
    if (!fallbackConn) return;
    const { source, target, sourceHandle, targetHandle } = fallbackConn;
    setFallbackConn(null);
    await addEdge({
      id: crypto.randomUUID(),
      ...anchor,
      sourceNodeId: source,
      targetNodeId: target,
      sourceKind: 'node',
      targetKind: 'node',
      sourceHandle,
      targetHandle,
      relationshipLabel: REL_LABEL_CN[type],
      relationshipType: type,
      evidenceQuote: null,
      edgeSource: 'user',
      createdAt: Date.now(),
    });
  }, [fallbackConn, anchor, addEdge]);

  // ── BEV-154：点选连线的操作（删除 / 改关系 / 簇线改标签）────────────────────────
  const handleDeleteEdge = useCallback((edgeId: string) => {
    setSelectedCard(null);
    removeEdge(edgeId).catch(err => {
      console.error('[canvas] 删除连线失败:', err);
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [removeEdge]);

  const handleSaveEdgeLabel = useCallback((edgeId: string, label: string | null) => {
    updateEdgeRelation(edgeId, null, label).catch(err => {
      console.error('[canvas] 保存标签失败:', err);
      toast('保存失败，请重试');
    });
  }, [updateEdgeRelation]);

  // 改关系：选定新类型 → 落库（label 跟随类型中文兜底）
  const handleEditRelSelect = useCallback((type: RelationshipType) => {
    const id = editRelEdgeId;
    setEditRelEdgeId(null);
    if (!id) return;
    updateEdgeRelation(id, type, REL_LABEL_CN[type]).catch(err => {
      console.error('[canvas] 改关系失败:', err);
      toast('修改失败，请重试');
    });
  }, [editRelEdgeId, updateEdgeRelation]);

  // ── BEV-153：节点新建（右键 / 把手拖出 / 空态按钮）/ 卡内编辑 / 删除 ──────────────
  // 在指定画布坐标落一个游离论点节点；opts.fromNodeId 时连带建一条线（把手拖出建点）。
  // 建好即选中 + 标记 autoFocus，让卡片挂载后自动聚焦标题命名。
  const createNodeAt = useCallback((flowPos: { x: number; y: number }, opts?: { fromNodeId?: string; fromKind?: 'node' | 'cluster'; fromHandle?: string | null; toHandle?: string | null }) => {
    const id = crypto.randomUUID();
    const node: CanvasNode = {
      id, ...anchor, clusterId: null, label: '',
      detail: { role: 'point', summary: '', sections: [] },
      nodeSource: 'user',
      derivedFromNodeId: null, // 用户手建游离节点，非派生副本
      positionX: flowPos.x, positionY: flowPos.y, positionLocked: true,
      createdAt: Date.now(),
    };
    addNode(node)
      .then(async () => {
        if (opts?.fromNodeId) {
          // BEV-213：拖出建点——原节点恒作 source（拉出端），线贴在被抓的那条边（fromHandle）；
          // 新节点作 target，落点锚在朝向来源的那条边（toHandle）。
          const originKind = opts.fromKind ?? 'node';
          await addEdge({
            id: crypto.randomUUID(), ...anchor,
            sourceNodeId: opts.fromNodeId,
            targetNodeId: id,
            sourceKind: originKind,
            targetKind: 'node',
            sourceHandle: opts.fromHandle ?? null,
            targetHandle: opts.toHandle ?? null,
            relationshipLabel: null, relationshipType: null, evidenceQuote: null,
            edgeSource: 'user', createdAt: Date.now(),
          }).catch(err => console.error('[canvas] 建点连线失败:', err));
        }
        setSelectedNodeId(id); setSelectedClusterId(null); setSelectedCard(null);
        setAutoFocusNodeId(id);
      })
      .catch(err => { console.error('[canvas] 新建节点失败:', err); toast('新建节点失败，请重试'); });
    return id;
  }, [anchor, addNode, addEdge]);

  // 空态按钮：落到视口中心
  const handleAddNode = useCallback(() => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    const pos = rect
      ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      : { x: 0, y: 0 };
    createNodeAt(pos);
  }, [screenToFlowPosition, createNodeAt]);

  // 右键菜单「新建节点」：屏幕坐标 → 画布坐标 → 建点
  const handleCreateFromMenu = useCallback(() => {
    if (!paneMenu) return;
    createNodeAt(screenToFlowPosition({ x: paneMenu.x, y: paneMenu.y }));
    setPaneMenu(null);
  }, [paneMenu, screenToFlowPosition, createNodeAt]);

  // 卡内编辑落库：写回整节点 label + detail（node_source 置 user）
  const handleSaveNodeInline = useCallback((id: string, label: string, detail: NodeDetail) => {
    updateNodeContent(id, label, detail).catch(err => {
      console.error('[canvas] 保存节点失败:', err);
      toast('保存失败，请重试');
    });
  }, [updateNodeContent]);

  // 删指定节点（hover 工具条 / 快捷键）
  const handleDeleteNodeById = useCallback((id: string) => {
    setSelectedNodeId(prev => (prev === id ? null : prev));
    removeNode(id).catch(err => {
      console.error('[canvas] 删除节点失败:', err);
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [removeNode]);

  // 加入第一个积木后确保该节点展开（卡内 onEnsureExpanded）
  const handleEnsureExpanded = useCallback((id: string) => {
    setExpandedIds(prev => { if (prev.has(id)) return prev; const next = new Set(prev); next.add(id); return next; });
  }, []);

  // 双击簇标题手改落库（BEV-153 簇主题）
  const handleSaveClusterTitle = useCallback((clusterId: string, title: string) => {
    updateClusterTitle(clusterId, title).catch(err => {
      console.error('[canvas] 保存簇标题失败:', err);
      toast('保存失败，请重试');
    });
  }, [updateClusterTitle]);

  // ── BEV-153 框选成簇 ─────────────────────────────────────────────────────────
  // RF 选择变化（拖框中每帧触发）→ 只记进 ref，不 setState（否则每帧重算 rfNodes → 闪烁）。
  // 只收「游离节点」（簇 / 簇内子节点 selectable=false，天然不入选）。
  const handleSelectionChange: OnSelectionChangeFunc = useCallback(({ nodes: sel }) => {
    boxSelectionRef.current = new Set(sel.filter(n => n.type === 'canvasNode').map(n => n.id));
  }, []);
  // 拖框松手 → 把最终选中集合一次性提交到 state（驱动选中环 + 「成簇」按钮）
  const handleSelectionEnd = useCallback(() => {
    setSelectedFreeIds(new Set(boxSelectionRef.current));
  }, []);

  // BEV-160 框选加入：RF 原生多选（节点 + 簇）→ 派生 picks。簇内子节点也可被框中，
  // 由 includeNodes 负责簇完整性展开，这里只如实收集。
  const handleCurateSelectionChange: OnSelectionChangeFunc = useCallback(({ nodes: sel }) => {
    const nodeIds: string[] = [];
    const clusterIds: string[] = [];
    for (const n of sel) {
      if (n.type === 'clusterGroup') clusterIds.push(n.id);
      else if (n.type === 'canvasNode') nodeIds.push(n.id);
    }
    setCuratePicks({ nodeIds, clusterIds });
  }, []);
  const curateCount = curatePicks.nodeIds.length + curatePicks.clusterIds.length;

  // 成簇：把选中游离节点收进一个新 user 簇，位置原地保留（换算簇内相对坐标），完成即进入命名
  const handleFormCluster = useCallback(() => {
    const picked = nodes.filter(n => n.clusterId === null && selectedFreeIds.has(n.id));
    if (picked.length < 2) return;
    const originX = Math.min(...picked.map(n => n.positionX));
    const originY = Math.min(...picked.map(n => n.positionY));
    const clusterId = crypto.randomUUID();
    const cluster: CanvasCluster = {
      id: clusterId, ...anchor,
      sourceBookId: null, // 用户框选自建簇无单一来源书（成员节点的来源由各自 birth_batch 追溯）
      sourceMessageId: null, sourceQuote: null,
      title: null, clusterSource: 'user',
      parentClusterId: null, // BEV-260：用户框选自建簇默认一级
      islandId: null, // BEV-272：新簇默认未分组
      positionX: originX, positionY: originY, positionLocked: true,
      createdAt: Date.now(),
    };
    const moves = picked.map(n => ({ id: n.id, x: n.positionX - originX, y: n.positionY - originY }));
    formCluster(cluster, moves)
      .then(() => {
        boxSelectionRef.current = new Set();
        setSelectedFreeIds(new Set());
        setBoxSelectMode(false);
        setSelectedNodeId(null);
        setSelectedClusterId(clusterId);
        setAutoEditClusterId(clusterId);
      })
      .catch(err => { console.error('[canvas] 成簇失败:', err); toast('成簇失败，请重试'); });
  }, [nodes, selectedFreeIds, anchor, formCluster]);

  // 自动命名标记用后即清
  useEffect(() => {
    if (!autoEditClusterId) return;
    const t = setTimeout(() => setAutoEditClusterId(null), 600);
    return () => clearTimeout(t);
  }, [autoEditClusterId]);

  // 快捷键删除走选中节点
  const handleDeleteNode = useCallback(() => {
    const id = selectedNodeId;
    if (id) handleDeleteNodeById(id);
  }, [selectedNodeId, handleDeleteNodeById]);

  // 把手拖到空白处松手 → 在落点建相连新节点（方案 C）。落在有效目标上则由 onConnect 处理。
  const onConnectEnd: OnConnectEnd = useCallback((event, connectionState) => {
    if (connectionState.isValid) return;
    const from = connectionState.fromNode;
    if (!from) return;
    const p = 'changedTouches' in event ? event.changedTouches[0] : event;
    const flowPos = screenToFlowPosition({ x: p.clientX, y: p.clientY });
    const fromKind = clusterById.has(from.id) ? 'cluster' : 'node';
    // BEV-213：原节点恒作 source，线贴在被抓的那条边（fromHandle）；
    // 新节点落点锚在「朝向来源」的那条边（从落点看向来源中心）。
    const fromHandle = connectionState.fromHandle?.id ?? null;
    const fw = from.measured?.width ?? 0;
    const fh = from.measured?.height ?? 0;
    const fpos = from.internals?.positionAbsolute ?? from.position;
    const toHandle = facingSide(flowPos, { x: fpos.x + fw / 2, y: fpos.y + fh / 2 });
    createNodeAt(flowPos, { fromNodeId: from.id, fromKind, fromHandle, toHandle });
  }, [screenToFlowPosition, clusterById, createNodeAt]);

  // 自动聚焦标记用后即清（避免再次渲染仍抢焦点）
  useEffect(() => {
    if (!autoFocusNodeId) return;
    const t = setTimeout(() => setAutoFocusNodeId(null), 500);
    return () => clearTimeout(t);
  }, [autoFocusNodeId]);

  // 选中簇后按 Delete / Backspace → 走统一删除入口（按偏好决定是否弹确认框）
  useEffect(() => {
    if (!selectedClusterId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      requestDeleteCluster(selectedClusterId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedClusterId, requestDeleteCluster]);

  // BEV-153：选中节点后按 Delete / Backspace → 删节点（输入态不误触）
  useEffect(() => {
    if (!selectedNodeId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      handleDeleteNode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedNodeId, handleDeleteNode]);

  // BEV-178：框选 ≥2 个游离节点后按 Enter → 直接成簇（替代「成簇」按钮）。
  // 用 Enter 而非 Delete/Backspace：后者已是删除快捷键，语义反向且易误操作。输入/编辑态不误触。
  useEffect(() => {
    if (selectedFreeIds.size < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      handleFormCluster();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedFreeIds, handleFormCluster]);

  // 每簇的包围盒（含 offsetX/Y），渲染与拖拽落库共用
  const clusterBoxes = useMemo(() => {
    const m = new Map<string, ClusterBox>();
    for (const c of clusters) {
      m.set(c.id, computeClusterBox(foldedNodes.filter(n => n.clusterId === c.id)));
    }
    return m;
  }, [clusters, foldedNodes]);

  // ── BEV-251/260：层级树派生 + tidy tree 布局 ──────
  // 主题 → 多级簇（来源降级为标签，不再是结构层）。
  const isTreeScope = true;
  const clusterForest = useMemo(() => buildClusterForest(clusters), [clusters]);

  // BEV-295：详情面板视图数据——当前簇的阅读卡（read-only，画布同款装配）+ 所属整棵簇的森林根。
  const detailView = useMemo(() => {
    if (!detailClusterId) return null;
    const cluster = clusterById.get(detailClusterId);
    if (!cluster) return null;
    // 顶层祖先（沿 parentClusterId 上溯，防环）→ 定位森林根节点，承载整棵子树导航。
    const seen = new Set<string>();
    let rootId = detailClusterId;
    let cur: string | null = detailClusterId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      rootId = cur;
      cur = clusterById.get(cur)?.parentClusterId ?? null;
      if (cur && !clusterById.has(cur)) cur = null; // 悬空父 → 停在此层
    }
    const findNode = (nodes: ClusterTreeNode[]): ClusterTreeNode | null => {
      for (const n of nodes) {
        if (n.id === rootId) return n;
        const r = findNode(n.children);
        if (r) return r;
      }
      return null;
    };
    const root = findNode(clusterForest);
    if (!root) return null;
    // 阅读数据：仅结论卡簇（archetype != null）有正文；否则 readerData=null，面板出空态。
    const readerData: ConclusionCardData | null = cluster.archetype
      ? {
          clusterId: cluster.id, title: cluster.title, headline: cluster.headline ?? null,
          archetype: cluster.archetype, loopNote: cluster.loopNote ?? null,
          items: foldedNodes
            .filter(n => n.clusterId === cluster.id)
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
            .map(n => ({ id: n.id, label: n.label, slot: n.slot ?? null, subCard: n.detail?.subCard ?? null })),
          expanded: true,
          onToggleExpand: handleToggleCardExpand,
          onAskFollowup: handleAskFollowup,
          onReadOrigin: handleCardReadOrigin,
        }
      : null;
    return { root, readerData };
  }, [detailClusterId, clusterById, clusterForest, foldedNodes, handleToggleCardExpand, handleAskFollowup, handleCardReadOrigin]);
  // 来源色（BEV-260：来源已降级为标签）：按来源出现顺序取调色板，用于簇/内容着色与聚焦过滤，不再决定树形。
  const sourceColorByKey = useMemo(() => {
    const pal = ['#f59e0b', '#3b82f6', '#8b5cf6', '#10b981', '#ef4444', '#0ea5e9', '#d946ef', '#14b8a6'];
    const m = new Map<string, string>();
    let i = 0;
    for (const c of clusters) {
      const k = sourceKeyOf(c);
      if (m.has(k)) continue;
      m.set(k, k === SYNTHESIS_SOURCE ? '#64748b' : pal[i++ % pal.length]);
    }
    return m;
  }, [clusters]);
  const sourceColor = useCallback((key: string) => sourceColorByKey.get(key) ?? '#94a3b8', [sourceColorByKey]);
  // BEV-260 聚焦改过滤（取代收起来源层）：聚焦某书 = 非该来源的簇降透明度，结构不变。
  const dimOpacity = useCallback(
    (sourceKey: string) => (focusBookId && sourceKey !== focusBookId ? 0.32 : 1),
    [focusBookId],
  );
  // BEV-260：是否处于「钻入聚焦」态（focusClusterId 指向一个仍存在的簇）
  const inFocus = focusClusterId != null && clusterById.has(focusClusterId);
  // 概览态层级树：所有簇都收成 pill（不就地展开）。聚焦态不走这套树。
  // 概览：完整多级树、每个簇都渲成 pill（不收起子树）。collapsedClusters 空 + boxSizeOf 恒返 pill 尺寸。
  const collapseState = useMemo<CollapseState>(() => ({
    topicCollapsed,
    collapsedSources: new Set(),
    collapsedClusters: new Set(),
  }), [topicCollapsed]);
  const treeLayout = useMemo(
    () => (isTreeScope && !inFocus && !islandMode
      ? buildForestLayout(clusterForest, collapseState, () => ({ w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h }))
      : null),
    [isTreeScope, inFocus, islandMode, clusterForest, collapseState],
  );

  // ── BEV-274 群岛模式：岛 → 该岛全部簇（顶层主题簇 + 后代子簇）+ 布局 ──────────
  // 顶层主题簇带 island_id；子簇随父簇所属岛（不单独落 island_id），故按子树整体归岛。
  const clustersByIsland = useMemo(() => {
    const childrenOf = new Map<string, CanvasCluster[]>();
    for (const c of clusters) {
      if (c.parentClusterId == null) continue;
      const arr = childrenOf.get(c.parentClusterId) ?? [];
      arr.push(c); childrenOf.set(c.parentClusterId, arr);
    }
    const subtree = (root: CanvasCluster): CanvasCluster[] => {
      const acc: CanvasCluster[] = [];
      const walk = (n: CanvasCluster) => { acc.push(n); for (const ch of childrenOf.get(n.id) ?? []) walk(ch); };
      walk(root);
      return acc;
    };
    const m = new Map<string, CanvasCluster[]>();
    for (const isl of islands) m.set(isl.id, []);
    let hasUnassigned = false;
    for (const top of clusters) {
      if (top.parentClusterId != null) continue; // 只从顶层主题簇展开子树
      const key = top.islandId && m.has(top.islandId) ? top.islandId : UNASSIGNED_ISLAND;
      if (key === UNASSIGNED_ISLAND) hasUnassigned = true;
      const arr = m.get(key) ?? [];
      arr.push(...subtree(top)); m.set(key, arr);
    }
    return { map: m, hasUnassigned };
  }, [clusters, islands]);

  const islandInputs = useMemo<IslandInput[]>(() => {
    // fixed = 已落位（有确定坐标）或被 pin。已落位的岛用各自坐标、不再参与装箱 →
    // 拖一个不影响其它（稳定 > 视觉平衡）。仅「从未落位」的岛（坐标 0,0 且未 pin）才装箱。
    const arr: IslandInput[] = islands.map(i => ({
      id: i.id, title: i.title,
      fixed: i.positionLocked || i.positionX !== 0 || i.positionY !== 0,
      x: i.positionX, y: i.positionY,
    }));
    if (clustersByIsland.hasUnassigned) {
      // 暂存桶标题随内容变（BEV-277/T7）：含「正在落位判定」的簇 → 显示「识别中」；否则才是真正的「未分组」。
      const unassigned = clustersByIsland.map.get(UNASSIGNED_ISLAND) ?? [];
      const placing = unassigned.some(c => c.parentClusterId == null && pendingPlacementIds.has(c.id));
      arr.push({ id: UNASSIGNED_ISLAND, title: placing ? '识别中' : '未分组' });
    }
    return arr;
  }, [islands, clustersByIsland.hasUnassigned, clustersByIsland.map, pendingPlacementIds]);

  // BEV-285 阶段2：卡簇按 archetype + 要点数估算尺寸喂给布局，避免与邻居重叠；旧图簇仍用 pill 固定尺寸。
  const cardSizeOf = useCallback((cid: string) => {
    const c = clusterById.get(cid);
    if (c?.archetype) {
      const nodesOf = foldedNodes.filter(n => n.clusterId === cid);
      const base = estimateCardSize(c.archetype, nodesOf.length, !!c.cardExpanded);
      // BEV-285 阶段2：展开态下，带内联子卡的要点要额外预留高度（纯估算，不测量，避免回流）。
      let extra = 0;
      if (c.cardExpanded) {
        for (const n of nodesOf) {
          const sc = n.detail?.subCard;
          if (sc) extra += 46 + sc.items.length * 34 + 12;
        }
        if (c.loopNote) extra += 32; // BEV-294：chain 卡末尾回环说明一行
      }
      return { w: base.w, h: base.h + extra };
    }
    return { w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h };
  }, [clusterById, foldedNodes]);

  // BEV-295：群岛模式的折叠状态——折叠态子簇（胶囊）不展开其后代子树，逐层下钻。
  // 顶层簇不进 collapsedClusters（折叠只影响卡体，不隐藏子簇胶囊）。
  const islandCollapse = useMemo<CollapseState>(() => ({
    topicCollapsed,
    collapsedSources: new Set(),
    collapsedClusters: new Set(
      clusters.filter(c => c.parentClusterId != null && !c.cardExpanded).map(c => c.id),
    ),
  }), [topicCollapsed, clusters]);
  const islandLayout = useMemo(
    () => (islandMode && !inFocus
      ? buildIslandLayout(islandInputs, clustersByIsland.map, islandCollapse, cardSizeOf)
      : null),
    [islandMode, inFocus, islandInputs, clustersByIsland.map, islandCollapse, cardSizeOf],
  );
  // 岛 → 顶层主题簇数（角标用）
  const topCountByIsland = useMemo(() => {
    const m = new Map<string, number>();
    for (const [iid, cs] of clustersByIsland.map) m.set(iid, cs.filter(c => c.parentClusterId == null).length);
    return m;
  }, [clustersByIsland.map]);

  const islandById = useMemo(() => new Map(islands.map(i => [i.id, i])), [islands]);

  const handleSaveIslandTitle = useCallback((islandId: string, title: string) => {
    void updateIslandTitle(islandId, title);
  }, [updateIslandTitle]);

  // pin 切换：固定取当前布局位置落库（locked=true）；取消固定 → locked=false，下次布局重新参与装箱。
  const handleTogglePin = useCallback((islandId: string) => {
    const box = islandLayout?.islands.find(b => b.id === islandId);
    if (!box) return;
    const pinned = islandById.get(islandId)?.positionLocked ?? false;
    void updateIslandPosition(islandId, box.x, box.y, !pinned);
  }, [islandLayout, islandById, updateIslandPosition]);

  const handleRegroup = useCallback(async () => {
    if (regrouping) return;
    setRegrouping(true);
    try {
      await regroupIslands();
    } catch (e) {
      console.error('[canvas] 群岛分组失败:', e);
      toast('群岛分组失败');
    } finally {
      setRegrouping(false);
    }
  }, [regrouping, regroupIslands]);

  // 引导（BEV-277/T5 后）：进入群岛模式时若画布已有顶层簇却一个岛都没有（老的平铺画布首次进群岛），
  // 自动批量分组一次把它们装进岛。新提炼的簇已在提炼链按四态落岛，不靠这里——此 effect 只兜底冷启动。
  useEffect(() => {
    if (!islandMode || inFocus || regrouping) return;
    if (islands.length > 0) return;
    if (!clusters.some(c => c.parentClusterId == null)) return;
    void handleRegroup();
  }, [islandMode, inFocus, regrouping, islands.length, clusters, handleRegroup]);

  // 初始落位：把当前装箱出的无重叠位置一次性写给「从未落位」的岛（坐标 0,0 且未 pin）。
  // 落位后各岛持有确定坐标 → 之后拖一个不再触发其它岛重排。ref 防 StrictMode/异步窗口内重复提交。
  const islandPlacedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!islandMode) { islandPlacedRef.current.clear(); return; }
    if (!islandLayout || regrouping) return;
    for (const b of islandLayout.islands) {
      if (b.id === UNASSIGNED_ISLAND) continue;
      const i = islandById.get(b.id);
      if (!i || i.positionLocked) continue;
      if (i.positionX !== 0 || i.positionY !== 0) continue; // 已落位
      if (islandPlacedRef.current.has(b.id)) continue;
      islandPlacedRef.current.add(b.id);
      void updateIslandPosition(b.id, b.x + 40, b.y + 40, false); // +40 保证非 (0,0) → 视为已落位
    }
  }, [islandMode, islandLayout, regrouping, islandById, updateIslandPosition]);

  // BEV-277 / T5：新簇落岛已收进提炼链（ChatPanel.placeCandidateCluster 的四态落地：
  // parallel 进目标岛、independent 开新岛），不再需要这里的词面吸附 effect。退役 attachClusterToNearestIsland。
  // 聚焦态布局：F 大框（左）+ 直接子簇 pill 列（右），纯几何
  const FOCUS = { bx: 80, by: 60, gap: 96 };
  const focusLayout = useMemo(() => {
    if (!inFocus || !focusClusterId) return null;
    const box = clusterBoxes.get(focusClusterId);
    if (!box) return null;
    const childIds = clusters.filter(c => c.parentClusterId === focusClusterId).map(c => c.id);
    const colX = FOCUS.bx + box.width + FOCUS.gap;
    const ph = TREE_SIZE.cluster.h, pgap = 16;
    const childPos = new Map<string, { x: number; y: number }>();
    childIds.forEach((cid, i) => childPos.set(cid, { x: colX, y: FOCUS.by + i * (ph + pgap) }));
    return { box: { x: FOCUS.bx, y: FOCUS.by, w: box.width, h: box.height }, childIds, childPos };
  }, [inFocus, focusClusterId, clusters, clusterBoxes, FOCUS.bx, FOCUS.by, FOCUS.gap]);

  // ── 自动摆放：新簇（仍在原点且未锁定）竖向堆叠到空位并落库 ──────────────
  // BEV-251：project 镜头改由层级树自动布局，跳过此处的绝对坐标摆放。
  const placingRef = useRef(false);
  useEffect(() => {
    if (isTreeScope) return;
    const hasUnplaced = clusters.some(c => !c.positionLocked && c.positionX === 0 && c.positionY === 0);
    if (!hasUnplaced || placingRef.current) return;
    placingRef.current = true;
    (async () => {
      try {
        const byCluster = new Map<string, CanvasNode[]>();
        for (const c of clusters) byCluster.set(c.id, foldedNodes.filter(n => n.clusterId === c.id));
        const placements = computeAutoPlacement(clusters, byCluster);
        for (const [id, p] of placements) {
          await updateClusterPosition(id, p.x, p.y, true);
        }
      } finally {
        placingRef.current = false;
      }
    })();
  }, [clusters, foldedNodes, updateClusterPosition]);

  // ── 数据 → React Flow 节点 ───────────────────────────────────────────────
  const rfNodes: Node[] = useMemo(() => {
    const groups: Node[] = [];
    const children: CanvasRFNode[] = [];
    const pills: Node[] = [];

    if (islandMode && !inFocus && islandLayout) {
      // ── 群岛概览：软轮廓区 + 簇 pill（无中心主题节点、无放射边；主题降为 header chip）──
      for (const ib of islandLayout.islands) {
        const realIsland = ib.id !== UNASSIGNED_ISLAND;
        groups.push({
          id: 'island:' + ib.id, type: 'islandRegion', draggable: realIsland, selectable: false,
          position: { x: ib.x, y: ib.y },
          // 整个岛体可拖（移动该岛）；pill 在更高 z 层仍可点，岛外空白仍可平移
          style: { width: ib.w, height: ib.h }, zIndex: 0,
          data: {
            islandId: ib.id, title: ib.title,
            clusterCount: topCountByIsland.get(ib.id) ?? 0,
            editable: realIsland,
            pinned: islandById.get(ib.id)?.positionLocked ?? false,
            onSaveTitle: handleSaveIslandTitle,
            onTogglePin: handleTogglePin,
          },
        });
      }
      for (const c of clusters) {
        const cr = islandLayout.pos.get(cluNodeId(c.id));
        if (!cr) continue;
        if (c.archetype) {
          // BEV-285 阶段2：卡簇渲成「结论卡」（替代折叠 pill）；要点按 orderIndex 排序
          const cardItems = foldedNodes
            .filter(n => n.clusterId === c.id)
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
            .map(n => ({ id: n.id, label: n.label, slot: n.slot ?? null, subCard: n.detail?.subCard ?? null }));
          const isChild = c.parentClusterId != null;
          const cardData: ConclusionCardData = {
            clusterId: c.id, title: c.title, headline: c.headline ?? null, archetype: c.archetype,
            loopNote: c.loopNote ?? null,
            // BEV-295：子簇 = 「子话题」旁挂卡；折叠态渲成胶囊（只出徽章+主题），点击逐层下钻
            isChild,
            parentTitle: isChild ? (clusterById.get(c.parentClusterId!)?.title ?? null) : null,
            capsule: isChild && !c.cardExpanded,
            items: cardItems, isSelected: selectedClusterId === c.id, isPlacing: pendingPlacementIds.has(c.id),
            expanded: !!c.cardExpanded, onToggleExpand: handleToggleCardExpand,
            onOpenDetail: handleOpenDetail, // BEV-295：子簇胶囊点击 → 详情面板
            onReadOrigin: handleCardReadOrigin,
            onAskFollowup: handleAskFollowup, // BEV-294 / PR4：复用 BEV-132 锚点追问（要点级 + 卡级）
            // BEV-294 / PR6：编辑模式（策展模式下关闭，避免与合并/审阅操作打架）
            ...(curateMode ? {} : {
              onEditSaveText: handleEditSaveText, onEditSaveSubCard: handleEditSaveSubCard,
              onEditSaveHeadline: handleEditSaveHeadline, onEditSaveTitle: handleEditSaveTitle,
              onAddSection: handleAddSection, onDeleteSection: handleDeleteNodeById,
            }),
          };
          pills.push({
            id: cluNodeId(c.id), type: 'conclusionCard', draggable: false, selectable: false,
            position: { x: cr.x, y: cr.y },
            // 胶囊态用布局给的 pill 定高（h-full 撑满）；完整卡高度由内容自撑
            style: { width: cr.w, ...(cardData.capsule ? { height: cr.h } : {}), opacity: dimOpacity(sourceKeyOf(c)) },
            zIndex: 3,
            data: cardData as unknown as Record<string, unknown>,
          });
          continue;
        }
        pills.push({
          // 仅顶层主题簇 pill 可拖动换岛（子簇随父簇所属岛，不单独换岛）
          id: cluNodeId(c.id), type: 'clusterTitleNode', draggable: c.parentClusterId == null, selectable: false,
          position: { x: cr.x, y: cr.y }, style: { width: cr.w, height: cr.h, opacity: dimOpacity(sourceKeyOf(c)) }, zIndex: 3,
          data: {
            label: c.title ?? '', color: sourceColor(sourceKeyOf(c)),
            collapsed: true,
            nodeCount: foldedNodes.filter(n => n.clusterId === c.id).length,
            selected: selectedClusterId === c.id,
            isPlacing: pendingPlacementIds.has(c.id),
          },
        });
      }
    } else if (!inFocus && isTreeScope && treeLayout) {
      // ── 概览：主题 + 全部簇 pill（干净标题条树，无大框、无内容节点）──
      const tr = treeLayout.pos.get(TOPIC_ID);
      if (tr) pills.push({
        id: TOPIC_ID, type: 'topicNode', draggable: false, selectable: false,
        position: { x: tr.x, y: tr.y }, style: { width: tr.w, height: tr.h }, zIndex: 3,
        data: { label: scopeTitle || '主题', collapsed: topicCollapsed, sourceCount: clusterForest.length },
      });
      for (const c of clusters) {
        const cr = treeLayout.pos.get(cluNodeId(c.id));
        if (!cr) continue;
        pills.push({
          id: cluNodeId(c.id), type: 'clusterTitleNode', draggable: false, selectable: false,
          position: { x: cr.x, y: cr.y }, style: { width: cr.w, height: cr.h, opacity: dimOpacity(sourceKeyOf(c)) }, zIndex: 3,
          data: {
            label: c.title ?? '', color: sourceColor(sourceKeyOf(c)),
            collapsed: true,
            nodeCount: foldedNodes.filter(n => n.clusterId === c.id).length,
            selected: selectedClusterId === c.id,
            isPlacing: pendingPlacementIds.has(c.id),
          },
        });
      }
    } else if (inFocus && focusLayout && focusClusterId) {
      // ── 聚焦：F 大框 + F 内容节点 + F 直接子簇 pill ──
      const F = focusClusterId;
      const cluster = clusterById.get(F);
      const box = clusterBoxes.get(F);
      if (cluster && box) {
        groups.push({
          id: F, type: 'clusterGroup', draggable: false,
          position: { x: focusLayout.box.x, y: focusLayout.box.y },
          data: {
            onRequestDelete: requestDeleteCluster,
            isSelected: selectedClusterId === F,
            isHighlighted: highlightClusterId === F,
            isNew: recentClusterId === F && dismissedNewId !== F,
            title: cluster.title ?? '',
            onSaveTitle: handleSaveClusterTitle,
            autoEditTitle: autoEditClusterId === F,
            sourceBookId: scope.kind === 'project' ? cluster.bookId : null,
            onReadSource,
            onToggleCollapse: handleExitFocus,
          },
          zIndex: 0,
          style: { width: box.width, height: box.height },
        });
        for (const n of foldedNodes) {
          if (n.clusterId !== F) continue;
          const isExpanded = expandedIds.has(n.id);
          children.push({
            id: n.id, type: 'canvasNode', parentId: F,
            position: { x: n.positionX + box.offsetX, y: n.positionY + box.offsetY },
            data: {
              label: n.label, detail: n.detail, expanded: isExpanded,
              hasSource: !!cluster.sourceMessageId,
              selected: selectedNodeId === n.id, editable: true,
              autoFocusTitle: autoFocusNodeId === n.id,
              onToggleExpand: handleToggleExpand, onJumpToSource: handleJumpToSource,
              onAskFollowup: handleAskFollowup, onReadOrigin: handleReadOrigin,
              onSaveNode: handleSaveNodeInline, onDeleteNode: handleDeleteNodeById,
              onSelect: setSelectedNodeId, onEnsureExpanded: handleEnsureExpanded,
              merge: metaByPrimary.get(n.id), onUnmergeMember: unmergeMember,
              onSetMergePrimary: setMergePrimary
            },
            zIndex: isExpanded ? 1000 : 2,
            selectable: curateMode, deletable: false,
          });
        }
      }
      // F 的直接子簇 pill（右列，可继续钻入）
      for (const cid of focusLayout.childIds) {
        const cc = clusterById.get(cid);
        const p = focusLayout.childPos.get(cid);
        if (!cc || !p) continue;
        pills.push({
          id: cluNodeId(cid), type: 'clusterTitleNode', draggable: false, selectable: false,
          position: { x: p.x, y: p.y }, style: { width: TREE_SIZE.cluster.w, height: TREE_SIZE.cluster.h }, zIndex: 3,
          data: {
            label: cc.title ?? '', color: sourceColor(sourceKeyOf(cc)),
            collapsed: true,
            nodeCount: foldedNodes.filter(n => n.clusterId === cid).length,
            selected: false,
          },
        });
      }
    }


    // 书卡职责已并入顶部范围切换器（点卡进单书画布 / 悬停「阅读·并入画布」），
    // 画布不再渲染书的内容节点——主题画布只剩概念节点与连线（更干净，且书卡不参与连线）。

    // BEV-153：游离节点（不属任何簇）→ 顶层节点，按绝对坐标渲染
    const freeNodes: CanvasRFNode[] = [];
    for (const n of foldedNodes) {
      if (n.clusterId !== null || n.nodeType === 'content') continue;
      const isExpanded = expandedIds.has(n.id);
      freeNodes.push({
        id: n.id,
        type: 'canvasNode',
        position: { x: n.positionX, y: n.positionY },
        data: {
          label: n.label,
          detail: n.detail,
          expanded: isExpanded,
          hasSource: false,
          selected: selectedNodeId === n.id || selectedFreeIds.has(n.id),
          editable: true,
          autoFocusTitle: autoFocusNodeId === n.id,
          onToggleExpand: handleToggleExpand,
          onJumpToSource: handleJumpToSource,
          onAskFollowup: handleAskFollowup,
          onSaveNode: handleSaveNodeInline,
          onDeleteNode: handleDeleteNodeById,
          onSelect: setSelectedNodeId,
          onEnsureExpanded: handleEnsureExpanded,
          merge: metaByPrimary.get(n.id),
          onUnmergeMember: unmergeMember,
          onSetMergePrimary: setMergePrimary
        },
        zIndex: isExpanded ? 1000 : 2, // 节点卡恒高于连线(1)，连线永不遮挡节点
        selectable: true, // 仅游离节点可被框选成簇（簇/簇内子节点保持 false）
        deletable: false,
      });
    }

    // BEV-178：框选 ≥2 个游离节点松手后，留一个「刚好包住选中节点」的待成簇框（呼吸态 + 按 ⏎ 提示）。
    // 纯展示节点：低层、不可选/不可拖、pointer-events:none（组件内），按 Enter 才成簇。
    const pendingBoxNodes: Node[] = [];
    if (selectedFreeIds.size >= 2) {
      const picked = nodes.filter(n => n.clusterId === null && selectedFreeIds.has(n.id));
      if (picked.length >= 2) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of picked) {
          const { w, h } = estimateCollapsedSize(n);
          minX = Math.min(minX, n.positionX);
          minY = Math.min(minY, n.positionY);
          maxX = Math.max(maxX, n.positionX + w);
          maxY = Math.max(maxY, n.positionY + h);
        }
        pendingBoxNodes.push({
          id: '__pending_cluster_box__',
          type: 'pendingClusterBox',
          position: { x: minX - CLUSTER_PADDING, y: minY - CLUSTER_PADDING },
          data: { count: picked.length },
          zIndex: 1, // 簇底(0) < 待成簇框(1) ≈ 连线，恒低于节点卡(2)，不遮挡节点内容
          // pointer-events:none 让框不拦截鼠标——下方节点照常可点、可框选
          style: { width: maxX - minX + CLUSTER_PADDING * 2, height: maxY - minY + CLUSTER_PADDING * 2, pointerEvents: 'none' },
          selectable: false,
          draggable: false,
          deletable: false,
          focusable: false,
        });
      }
    }

    // group 父节点必须排在 child 之前，否则 React Flow 报 "parent node not found"
    return [...pills, ...groups, ...pendingBoxNodes, ...children, ...freeNodes];
  }, [clusters, nodes, foldedNodes, metaByPrimary, unmergeMember, setMergePrimary, clusterBoxes, selectedClusterId, selectedNodeId, selectedFreeIds, highlightClusterId, recentClusterId, dismissedNewId, expandedIds, handleCardReadOrigin, handleToggleCardExpand, handleOpenDetail, handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection, autoFocusNodeId, autoEditClusterId, curateMode, scope.kind, onReadSource, allBooks, handleToggleExpand, handleJumpToSource, handleAskFollowup, handleReadOrigin, handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle, isTreeScope, treeLayout, clusterForest, sourceColor, dimOpacity, scopeTitle, topicCollapsed, clusterById, inFocus, focusLayout, focusClusterId, handleExitFocus, requestDeleteCluster, islandMode, islandLayout, topCountByIsland, handleSaveIslandTitle, islandById, handleTogglePin, pendingPlacementIds]);

  // BEV-213：节点/簇的绝对中心表——给「空锚点」的边在渲染时按当前位置实时算朝向边
  //（提炼边/追问边/旧边都没显式锚点 → 自动贴相邻边；有锚点的手动/翻边边则忠实保留）。
  // 位置算法与 rfNodes 一致：簇内子节点绝对中心 = 簇原点 + 相对坐标 + 半尺寸。
  const nodeCenterById = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>();
    clusters.forEach((cluster, i) => {
      const members = foldedNodes.filter(n => n.clusterId === cluster.id);
      if (members.length === 0) return;
      const box = clusterBoxes.get(cluster.id)!;
      const origin = staggerPosition(cluster, i);
      m.set(cluster.id, { x: origin.x - box.offsetX + box.width / 2, y: origin.y - box.offsetY + box.height / 2 });
      for (const n of members) {
        const { w, h } = estimateCollapsedSize(n);
        m.set(n.id, { x: origin.x + n.positionX + w / 2, y: origin.y + n.positionY + h / 2 });
      }
    });
    for (const n of foldedNodes) {
      if (n.clusterId !== null || n.nodeType === 'content') continue;
      const { w, h } = estimateCollapsedSize(n);
      m.set(n.id, { x: n.positionX + w / 2, y: n.positionY + h / 2 });
    }
    return m;
  }, [clusters, foldedNodes, clusterBoxes]);

  // 空锚点边 → 按两端当前中心算相邻边；有锚点 → 忠实保留
  const resolveHandles = useCallback((e: { sourceHandle: string | null; targetHandle: string | null }, source: string, target: string) => {
    // BEV-251 tree 概览镜头：端点可能被重定向成 pill，朝向无意义 → 交给 RF 默认路由。
    // 但聚焦态（inFocus）画的是真实「簇内节点关系边」，两端都是真节点（同簇、共享原点偏移，
    // 相对向量稳定）→ 仍按朝向贴相邻边，否则空锚点会落到默认把手（top）使连线绕到卡片顶部。
    if (isTreeScope && !inFocus) return {};
    const sc = nodeCenterById.get(source);
    const tc = nodeCenterById.get(target);
    const facing = sc && tc;
    return {
      sourceHandle: e.sourceHandle ?? (facing ? facingSide(sc!, tc!) : undefined),
      targetHandle: e.targetHandle ?? (facing ? facingSide(tc!, sc!) : undefined),
    };
  }, [nodeCenterById, isTreeScope, inFocus]);

  const rfEdges: Edge[] = useMemo(() => {
    // BEV-224：连线随合并走——指向已折叠副卡的边重定向到主卡 + 去自环/去重复线 + 合并标签
    let redirected = redirectEdgesToPrimary(edges, primaryByMember);
    // BEV-260：概览不画关系/跨簇连线；聚焦只画 F 簇内（两端都在 F）的节点关系边（真实节点 id）。
    if (isTreeScope) {
      if (!inFocus) {
        redirected = [];
      } else {
        redirected = redirected.filter(r =>
          nodeById.get(r.source)?.clusterId === focusClusterId &&
          nodeById.get(r.target)?.clusterId === focusClusterId);
      }
    }
    const list: Edge[] = redirected.map(({ edge: e, source, target, showLabel }) => {
      // BEV-154：簇连线（任一端 kind=cluster）→ 中性「朴素线」：虚线、无箭头、无关系色，
      // label 仅在用户手填后显示。须先于 anchor 判定（簇线 relationshipType 也为 null）。
      if (e.sourceKind === 'cluster' || e.targetKind === 'cluster') {
        return {
          id: e.id,
          source,
          target,
          // BEV-213：有锚点忠实贴该边；空锚点（提炼/追问/旧边）按当前位置实时算相邻边
          ...resolveHandles(e, source, target),
          label: showLabel ? (e.relationshipLabel?.trim() || undefined) : undefined,
          labelStyle: { fontSize: 10, fill: 'var(--canvas-edge)' },
          labelBgStyle: { fill: 'var(--canvas-bg)', stroke: 'var(--canvas-bd)' },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.5, strokeDasharray: '5 4', opacity: 0.75 },
          zIndex: 1,
        };
      }
      // S5 BEV-132：追问/锚点边（relationshipType=null 唯一标识）→ 靛蓝虚线，与真实关系边区分
      const isAnchor = e.relationshipType === null;
      const color = isAnchor ? 'var(--anchor)' : 'var(--canvas-edge)';
      return {
        id: e.id,
        source,
        target,
        ...resolveHandles(e, source, target),
        label: showLabel ? (e.relationshipLabel ?? undefined) : undefined,
        labelStyle: { fontSize: 10, fill: color },
        // 标签底匹配画布底（方案 3），暗色下不残留白底块
        labelBgStyle: { fill: 'var(--canvas-bg)', stroke: 'var(--canvas-bd)' },
        labelBgPadding: [4, 2] as [number, number],
        labelBgBorderRadius: 4,
        markerEnd: e.relationshipType === 'contrasts_with'
          ? undefined
          : { type: MarkerType.ArrowClosed, width: 14, height: 14, color },
        style: isAnchor
          ? { stroke: color, strokeWidth: 1.6, strokeDasharray: '6 4' }
          : { stroke: color, strokeWidth: 1.5 },
        zIndex: 1,
      };
    });
    // C3：连线分析中的临时虚线边（不入库，仅作 loading 反馈）
    if (pendingEdge) {
      list.push({
        id: '__pending__',
        source: pendingEdge.source,
        target: pendingEdge.target,
        label: '分析中…',
        animated: true,
        selectable: false,
        labelStyle: { fontSize: 10, fill: 'var(--canvas-edge)' },
        style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.5, strokeDasharray: '4 4' },
        zIndex: 1,
      });
    }
    // BEV-266 概览：归属树枝（主题→多级簇）。正交四向布局下父子可在任意方位，
    //   故按两端中心的朝向（facingSide）选 source/target 把手，连线走最短的那条边。
    if (isTreeScope && treeLayout && !inFocus) {
      for (const [from, to] of treeLayout.links) {
        const fb = treeLayout.pos.get(from), tb = treeLayout.pos.get(to);
        let sourceHandle = 's-right', targetHandle = 't-left';
        if (fb && tb) {
          const fc = { x: fb.x + fb.w / 2, y: fb.y + fb.h / 2 };
          const tc = { x: tb.x + tb.w / 2, y: tb.y + tb.h / 2 };
          sourceHandle = 's-' + facingSide(fc, tc);
          targetHandle = 't-' + facingSide(tc, fc);
        }
        list.push({
          id: 'tree:' + from + '>' + to,
          source: from, target: to,
          sourceHandle, targetHandle,
          selectable: false, focusable: false, deletable: false,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.6, opacity: 0.6 },
          zIndex: 0,
        });
      }
    }
    // BEV-274 群岛：簇→子簇归属枝（去主题放射边）。
    // BEV-295 轴向语义（横轴=深入）：父→子固定右出左进（布局本就子在父右）；
    // 兜底仅允许翻到下方（父卡展开很高、子胶囊落在下侧时），绝不翻到左侧——避免上下游歧义。
    if (islandMode && islandLayout && !inFocus) {
      for (const [from, to] of islandLayout.links) {
        const fb = islandLayout.pos.get(from), tb = islandLayout.pos.get(to);
        let sourceHandle = 's-right', targetHandle = 't-left';
        if (fb && tb && tb.y > fb.y + fb.h) {
          // 子簇整体落在父卡下方 → 翻到下边出线（不翻左）
          sourceHandle = 's-bottom';
          targetHandle = 't-top';
        }
        list.push({
          id: 'island-tree:' + from + '>' + to,
          source: from, target: to,
          sourceHandle, targetHandle,
          selectable: false, focusable: false, deletable: false,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.6, opacity: 0.6 },
          zIndex: 0,
        });
      }
    }
    // BEV-260 聚焦：F 大框 → 其直接子簇 pill 的归属枝
    if (isTreeScope && inFocus && focusLayout && focusClusterId) {
      for (const cid of focusLayout.childIds) {
        list.push({
          id: 'focus:' + focusClusterId + '>' + cid,
          source: focusClusterId, target: cluNodeId(cid),
          sourceHandle: 'right', targetHandle: 'l',
          selectable: false, focusable: false, deletable: false,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.6, opacity: 0.6 },
          zIndex: 0,
        });
      }
    }
    return list;
  }, [edges, pendingEdge, primaryByMember, resolveHandles, isTreeScope, treeLayout, inFocus, focusLayout, focusClusterId, nodeById, islandMode, islandLayout]);

  // ── 拖拽落库 ─────────────────────────────────────────────────────────────
  // BEV-213 翻边：取节点/簇的绝对中心（含簇内子节点），把背向对方的连线锚点翻到朝向边。
  const flipEdgeAnchors = useCallback((movedId: string) => {
    const centerOf = (id: string) => {
      const n = getInternalNode(id);
      if (!n) return null;
      const w = n.measured?.width ?? 0;
      const h = n.measured?.height ?? 0;
      const p = n.internals.positionAbsolute;
      return { x: p.x + w / 2, y: p.y + h / 2 };
    };
    for (const e of edges) {
      if (e.sourceNodeId !== movedId && e.targetNodeId !== movedId) continue;
      const a = centerOf(e.sourceNodeId);
      const b = centerOf(e.targetNodeId);
      if (!a || !b) continue;
      const ns = reanchor(e.sourceHandle, facingSide(a, b));
      const nt = reanchor(e.targetHandle, facingSide(b, a));
      if (ns !== e.sourceHandle || nt !== e.targetHandle) {
        updateEdgeHandles(e.id, ns, nt).catch(err => console.error('[canvas] 翻边写回失败:', err));
      }
    }
  }, [edges, getInternalNode, updateEdgeHandles]);

  const onNodeDragStop: OnNodeDrag = useCallback((_e, node) => {
    // BEV-275 群岛交互落库
    if (node.type === 'islandRegion') {
      const islandId = node.id.slice('island:'.length);
      if (islandId === UNASSIGNED_ISLAND) return; // 合成「未分组」区不落库
      // 落新坐标但保留 pin 状态（拖动≠钉住）；坐标非 0,0 即视为已落位，刷新保留、不再被装箱挪动
      const pinned = islandById.get(islandId)?.positionLocked ?? false;
      void updateIslandPosition(islandId, node.position.x, node.position.y, pinned);
      return;
    }
    if (node.type === 'clusterTitleNode' && islandMode) {
      const clusterId = node.id.slice(cluNodeId('').length);
      // island_id 只落顶层主题簇：拖任一簇 → 重挂其顶层根（拖父簇带上整棵子树）
      let root = clusterById.get(clusterId) ?? null;
      while (root?.parentClusterId && clusterById.has(root.parentClusterId)) root = clusterById.get(root.parentClusterId)!;
      if (!root) return;
      // 用 pill 中心命中哪个岛（含合成「未分组」区）；落到任何真实岛外 → 移出（island_id=null）
      const w = node.measured?.width ?? TREE_SIZE.cluster.w;
      const h = node.measured?.height ?? TREE_SIZE.cluster.h;
      const cx = node.position.x + w / 2, cy = node.position.y + h / 2;
      const hit = islandLayout?.islands.find(b => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
      const targetIslandId = hit && hit.id !== UNASSIGNED_ISLAND ? hit.id : null;
      if (root.islandId !== targetIslandId) void assignClusterToIsland(root.id, targetIslandId);
      return;
    }
    if (node.type === 'clusterGroup') {
      const box = clusterBoxes.get(node.id);
      if (!box) return;
      // group.position（绝对）反算回簇原点：origin = groupPos + offset
      updateClusterPosition(node.id, node.position.x + box.offsetX, node.position.y + box.offsetY, true);
    } else if (node.type === 'canvasNode' && node.parentId) {
      const box = clusterBoxes.get(node.parentId);
      if (!box) return;
      // child.position（相对 group）反算回原始相对坐标：raw = rel - offset
      updateNodePosition(node.id, node.position.x - box.offsetX, node.position.y - box.offsetY, true);
    } else if (node.type === 'canvasNode') {
      // BEV-153：游离节点无 parent，position 即画布绝对坐标，直接落库
      updateNodePosition(node.id, node.position.x, node.position.y, true);
    }
    // BEV-213 翻边：移动后把牵涉本节点（或本簇）的连线锚点翻正——线绕到背面时贴到朝向对方的边。
    flipEdgeAnchors(node.id);
  }, [clusterBoxes, updateClusterPosition, updateNodePosition, flipEdgeAnchors, islandMode, islandLayout, clusterById, islandById, assignClusterToIsland, updateIslandPosition]);

  // 数据异步载入后（首帧可能为空）重新适配视图。
  // 聚焦进行中（pendingFocusRef）跳过全局 fitView，让聚焦 effect 独占镜头，避免两次跳动。
  useEffect(() => {
    if (rfNodes.length === 0 || pendingFocusRef.current) return;
    // 只在本书数据首次就绪时适配一次；之后用户新建/编辑节点不再自动移动镜头
    if (didInitialFitRef.current) return;
    didInitialFitRef.current = true;
    const t = setTimeout(() => fitView({ padding: 0.2, duration: 200 }), 0);
    return () => clearTimeout(t);
  }, [rfNodes.length, fitView]);

  // ── S3b：聚焦 + 高亮新簇（BEV-181 可读聚焦）────────────────────────────────
  // 时序关键：等自动摆放 effect 落库完成（簇已锁定/离开原点）后再聚焦，
  // 否则会聚焦到旧坐标 (0,0) 再被摆放挪走，镜头闪烁。
  // 落点策略（取代旧 fitView「框住整簇」）：平移到新簇中心并放大到「能看清字」的
  // 舒适缩放（~100%），仅当簇大到一屏放不下时才退回 fitZoom 框住整簇作兜底。
  useEffect(() => {
    if (!pendingFocus) return;
    const c = clusters.find(x => x.id === pendingFocus);
    // 仍处于「未摆放」态（未锁定且在原点）→ 等摆放完成后本 effect 会再次触发
    if (!c || (!c.positionLocked && c.positionX === 0 && c.positionY === 0)) return;
    const t = setTimeout(() => {
      const node = getNode(pendingFocus);
      const box = clusterBoxes.get(pendingFocus);
      const vp = wrapperRef.current?.getBoundingClientRect();
      if (node && box && vp) {
        // 可读聚焦：簇中心（group 位置已吸收 offset）+ min(READABLE, fitZoom) 缩放
        const READABLE = 1.0, PADDING = 0.18, MIN_Z = 0.2, MAX_Z = 2;
        const availW = vp.width * (1 - 2 * PADDING);
        const availH = vp.height * (1 - 2 * PADDING);
        const fitZoom = Math.max(MIN_Z, Math.min(MAX_Z, Math.min(availW / box.width, availH / box.height)));
        const zoom = Math.min(READABLE, fitZoom); // 够大就 100%，放不下才缩到框住整簇
        const cx = node.position.x + box.width / 2;
        const cy = node.position.y + box.height / 2;
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        setCenter(cx, cy, { zoom, duration: reduceMotion ? 0 : 600 });
      } else {
        // 兜底：拿不到节点/尺寸/视口时退回原「框住整簇」行为
        fitView({ nodes: [{ id: pendingFocus }], padding: 0.3, duration: 300 });
      }
      setHighlightClusterId(pendingFocus);
      consumeFocus();
    }, 0);
    return () => clearTimeout(t);
  }, [pendingFocus, clusters, clusterBoxes, fitView, setCenter, getNode, consumeFocus]);

  // 高亮短暂存在后自动清除
  useEffect(() => {
    if (!highlightClusterId) return;
    const t = setTimeout(() => setHighlightClusterId(null), 1200);
    return () => clearTimeout(t);
  }, [highlightClusterId]);

  // ── S3b：面板改宽 / 全屏切换 / 窗口 resize 时自适应重排 ────────────────────
  // BEV-211 翻书不晃：阅读面板宽度一变（开 / 关 / 拖宽），就开启「面板改宽」窗口；
  // 用 useLayoutEffect 在首帧绘制前立起标志，确保过渡第一帧的 ResizeObserver 就走补偿分支。
  useLayoutEffect(() => {
    panelResizingRef.current = true;
    const t = setTimeout(() => { panelResizingRef.current = false; }, 360); // 略大于面板 300ms 过渡
    return () => clearTimeout(t);
  }, [readingPanelWidth]);

  // 用 ResizeObserver 观察容器尺寸变化：
  // · 阅读面板改宽期间（panelResizingRef）→ 不重排，按宽度变化量反向平移视口、内容钉在右缘（翻书不晃）。
  // · 其余（窗口 resize 等）→ debounce 后 fitView。聚焦进行中一律跳过，让聚焦独占镜头。
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      const prev = prevContainerWidthRef.current;
      prevContainerWidthRef.current = w;
      if (panelResizingRef.current) {
        clearTimeout(t); // 取消可能已排上的 fitView，避免和补偿打架
        if (prev > 0 && w !== prev && !pendingFocusRef.current) {
          const vp = getViewport();
          setViewport({ x: vp.x + (w - prev), y: vp.y, zoom: vp.zoom });
        }
        return;
      }
      if (pendingFocusRef.current) return;
      clearTimeout(t);
      t = setTimeout(() => fitView({ padding: 0.2, duration: 150 }), 120);
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [fitView, getViewport, setViewport]);

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

  const pendingCluster = pendingDeleteId ? clusters.find(c => c.id === pendingDeleteId) : null;
  const pendingNodeCount = pendingDeleteId ? nodes.filter(n => n.clusterId === pendingDeleteId).length : 0;

  const handleConfirmDelete = useCallback(async () => {
    if (!pendingDeleteId) return;
    const id = pendingDeleteId;
    try {
      await removeCluster(id);
      // 勾选了「以后不再提示」→ 持久化偏好，后续删除簇直接执行、不再弹窗
      if (dontAskAgain) {
        setSkipDeleteConfirm(true);
        await saveCanvasSkipDeleteConfirm(true);
      }
      setPendingDeleteId(null);
      setDeleteError(null);
      setDontAskAgain(false);
      const survivors = pendingDeleteImpact;
      setPendingDeleteImpact([]);
      setSelectedClusterId(prev => (prev === id ? null : prev));
      if (survivors.length > 0) {
        toast(`已保留 ${survivors.length} 张跨批次合并卡（「${survivors[0]}」${survivors.length > 1 ? ' 等' : ''}只移除了本批这份）`);
      }
    } catch (err) {
      // 落库失败不静默：保留弹窗并提示
      console.error('[canvas] 删除图块失败:', err);
      setDeleteError(err instanceof Error ? err.message : String(err));
    }
  }, [pendingDeleteId, removeCluster, dontAskAgain, pendingDeleteImpact]);

  // 空画布：既无簇也无游离节点。仍提供「+节点」入口，让用户能从零手动建画布。
  // 框选加入态例外：即使空也要进画布渲染，让底部「跳过这本」可用。
  if (clusters.length === 0 && nodes.length === 0 && !loading && !curateMode) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-sm text-muted-foreground/60 text-center leading-relaxed">
          → 在右侧对话中点击「提炼到画布」<br />
          你的理解会在这里生长
        </p>
        <Button variant="outline" size="sm" className="rounded-lg gap-1.5" onClick={handleAddNode}>
          <Plus className="h-3.5 w-3.5" /> 新建节点
        </Button>
      </div>
    );
  }

  return (
    <div ref={wrapperRef} className="relative w-full h-full">
      {/* BEV-295：子话题详情面板（覆盖画布区、不占右侧 Agent 栏）。点子簇胶囊进此面板阅读，取代就地展开。 */}
      {detailClusterId && detailView && (
        <SubtopicDetailPanel
          root={detailView.root}
          currentId={detailClusterId}
          clusterById={clusterById}
          readerData={detailView.readerData}
          collapsedIds={detailCollapsedIds}
          onToggleCollapse={handleDetailToggleCollapse}
          onCollapseAll={() => {
            // 折叠除当前节点祖先链以外的全部容器节点
            const next = new Set<string>();
            const walk = (n: ClusterTreeNode) => { if (n.children.length) next.add(n.id); n.children.forEach(walk); };
            walk(detailView.root);
            setDetailCollapsedIds(next);
          }}
          onNavigate={handleDetailNavigate}
          onClose={handleDetailClose}
        />
      )}
      {/* BEV-260 钻入式聚焦：面包屑（概览 / 祖先… / 当前簇），逐级返回 */}
      {inFocus && focusClusterId && (
        <div className="nodrag nopan absolute left-3 top-3 z-20 flex max-w-[80%] flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background/95 px-2.5 py-1.5 text-[12px] shadow-sm backdrop-blur">
          <button type="button" onClick={() => setFocusClusterId(null)} className="font-medium text-[var(--canvas-accent)] hover:underline">概览</button>
          {(() => {
            const chain: string[] = [];
            const seen = new Set<string>();
            let cur: string | null = focusClusterId;
            while (cur && !seen.has(cur)) { seen.add(cur); chain.unshift(cur); cur = clusterById.get(cur)?.parentClusterId ?? null; }
            return chain.map((cid, i) => {
              const last = i === chain.length - 1;
              const title = clusterById.get(cid)?.title || '未命名';
              return (
                <span key={cid} className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">/</span>
                  {last
                    ? <span className="font-medium text-foreground">{title}</span>
                    : <button type="button" onClick={() => setFocusClusterId(cid)} className="text-[var(--canvas-accent)] hover:underline">{title}</button>}
                </span>
              );
            });
          })()}
        </div>
      )}
      {/* BEV-274 群岛模式：主题降为左上 header chip（不再是中心放射节点）。
          max-w 留出居中工具栏的位置，长标题截断、不与工具栏相撞。 */}
      {islandMode && !inFocus && (
        <div className="nodrag nopan absolute left-3 top-3 z-20 flex max-w-[calc(50%-13rem)] items-center gap-2 rounded-lg border border-border bg-background/95 px-3 py-1.5 shadow-sm backdrop-blur">
          <span className="shrink-0 text-[9.5px] font-semibold uppercase tracking-wider text-muted-foreground">主题 · 研究</span>
          <span title={scopeTitle} className="min-w-0 truncate text-[14px] font-bold text-foreground">{scopeTitle || '未命名主题'}</span>
        </div>
      )}
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodeDragStop={curateMode ? undefined : onNodeDragStop}
        onNodeClick={curateMode ? undefined : handleNodeClick}
        onEdgeClick={curateMode ? undefined : handleEdgeClick}
        onPaneClick={curateMode ? undefined : handlePaneClick}
        onPaneContextMenu={curateMode ? undefined : handlePaneContextMenu}
        onConnect={curateMode ? undefined : onConnect}
        onConnectEnd={curateMode ? undefined : onConnectEnd}
        onSelectionChange={curateMode ? handleCurateSelectionChange : handleSelectionChange}
        onSelectionEnd={curateMode ? undefined : handleSelectionEnd}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        nodesConnectable={!curateMode}
        nodesDraggable={!curateMode}
        // BEV-213：四边任意方向连线——单把手即可收发，任一边连任一边（不强制 source→target）
        connectionMode={ConnectionMode.Loose}
        // 选中显示走自管 data.selected；开启 RF 选择仅为「框选成簇」读取（只有游离节点 selectable=true）
        elementsSelectable
        selectionMode={SelectionMode.Partial}
        // 框选模式：平拖即画框、暂停平移；非模式下默认平拖平移（Shift+拖始终可框选）。
        // 框选加入态恒为框选优先：左键拖选、中/右键平移。
        selectionOnDrag={curateMode || boxSelectMode}
        panOnDrag={curateMode ? [1, 2] : !boxSelectMode}
        // 删除走自定义二次确认弹窗，禁用 React Flow 自带删除键（避免删了画布却没删库）
        deleteKeyCode={null}
        minZoom={0.2}
        maxZoom={2}
        proOptions={proOptions}
        // 手动分层：簇底(0) < 连线(1) < 节点卡(2) < 展开卡(1000)，连线永不被抬到节点之上
        zIndexMode="manual"
      >
      </ReactFlow>

      {/* BEV-226：视图控件（左下竖向药丸）——替换 react-flow 自带粗描边 Controls，统一为 lucide 细描边图标。
          放大 / 缩小 / 适应屏幕，与底部其它浮层同一套圆角 + 阴影语言。 */}
      <div className="absolute bottom-4 left-3 z-10 flex flex-col overflow-hidden rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 shadow-[var(--canvas-shadow)] backdrop-blur">
        <button
          type="button"
          onClick={() => zoomIn({ duration: 150 })}
          title="放大"
          aria-label="放大"
          className="flex h-9 w-9 items-center justify-center text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
        >
          <Plus className="h-[17px] w-[17px]" strokeWidth={1.75} />
        </button>
        <div className="mx-2 h-px bg-[var(--canvas-node-bd)]" />
        <button
          type="button"
          onClick={() => zoomOut({ duration: 150 })}
          title="缩小"
          aria-label="缩小"
          className="flex h-9 w-9 items-center justify-center text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
        >
          <Minus className="h-[17px] w-[17px]" strokeWidth={1.75} />
        </button>
        <div className="mx-2 h-px bg-[var(--canvas-node-bd)]" />
        <button
          type="button"
          onClick={() => fitView({ padding: 0.2, duration: 200 })}
          title="适应屏幕"
          aria-label="适应屏幕"
          className="flex h-9 w-9 items-center justify-center text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
        >
          <Maximize className="h-[17px] w-[17px]" strokeWidth={1.75} />
        </button>
      </div>


      {/* BEV-153：框选工具条（左上）——「框选」模式切换。框选加入态隐藏（全程框选优先）。
          BEV-178：选 ≥2 个游离节点松手后，提示改为画布上的「待成簇框」（呼吸态 + 按 ⏎ 标签），不再在此处显示。 */}
      {!curateMode && (
        <div className="absolute left-1/2 top-3 z-10 -translate-x-1/2">
          {/* BEV-226：操作组 = 顶部居中分段栏。两个动作并入同一圆角容器，中间一道发丝线分隔；
              图标统一为 lucide 细描边（1.75）。 */}
          <div className="flex items-center rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 p-1 shadow-[var(--canvas-shadow)] backdrop-blur">
            <button
              type="button"
              onClick={() => setBoxSelectMode(v => !v)}
              title="框选成簇：开启后在空白处平拖画框；也可随时按住 Shift 拖拽框选"
              className={
                'flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors ' +
                (boxSelectMode
                  ? 'bg-[var(--canvas-accent)] text-white'
                  : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]')
              }
            >
              <BoxSelect className="h-4 w-4" strokeWidth={1.75} /> 框选
            </button>
            {/* BEV-274 群岛模式开关（与四向树并存，开发期可切回）+ 重新分组 */}
            <div className="mx-1 h-5 w-px bg-[var(--canvas-node-bd)]" />
            <button
              type="button"
              onClick={() => setIslandMode(v => !v)}
              title="群岛模式：把主题簇按语义聚成岛（开发期可随时切回四向树）"
              className={
                'flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors ' +
                (islandMode
                  ? 'bg-[var(--canvas-accent)] text-white'
                  : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]')
              }
            >
              <LayoutGrid className="h-4 w-4" strokeWidth={1.75} /> 群岛
            </button>
            {islandMode && (
              <button
                type="button"
                onClick={handleRegroup}
                disabled={regrouping}
                title="整理：重新按语义分组并重排（已固定/pin 的岛保持不动）"
                className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)] disabled:opacity-50"
              >
                {regrouping
                  ? <Loader2 className="h-4 w-4 animate-spin" />
                  : <Shuffle className="h-4 w-4" strokeWidth={1.75} />}
                整理
              </button>
            )}
          </div>
        </div>
      )}

      {/* BEV-207：去重进行中——画布顶部居中状态条「正在识别重复…」。自动提炼后台跑去重 / 手动「整理重复」共用，
          让「合并」从静默变可见；结束（含失败）由 endDedup 计数归零后自动消失。 */}
      {dedupRunning > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-14 z-20 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-full border border-[var(--canvas-node-bd)] bg-background/90 px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--canvas-accent-title)] shadow-sm backdrop-blur">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--canvas-accent)]" />
            正在识别重复…
          </div>
        </div>
      )}

      {/* BEV-160 框选加入：顶部说明 + 底部「加入研究画布 / 跳过」操作条 */}
      {curate && (
        <>
          <div className="absolute left-1/2 -translate-x-1/2 top-3 z-20 rounded-full bg-background/90 backdrop-blur border border-border px-4 py-1.5 shadow-sm">
            <span className="text-[12.5px] text-foreground/80">
              从《{curate.bookTitle}》<b className="text-foreground">拖拽框选</b>要加入研究的节点 / 簇 · 中键或右键拖拽平移
            </span>
          </div>
          <div className="absolute left-1/2 -translate-x-1/2 bottom-4 z-20 flex items-center gap-2 rounded-2xl bg-background/95 backdrop-blur border border-border px-3 py-2 shadow-lg">
            <span className="text-[12px] text-muted-foreground tabular-nums px-1">
              已选 {curateCount} 项
            </span>
            <Button variant="ghost" size="sm" className="h-8 rounded-lg" onClick={curate.onCancel}>
              跳过这本
            </Button>
            <Button
              size="sm"
              className="h-8 rounded-lg gap-1.5"
              disabled={curateCount === 0}
              onClick={() => curate.onConfirm(curatePicks)}
            >
              <Plus className="h-3.5 w-3.5" /> 加入研究画布{curateCount > 0 ? `（${curateCount}）` : ''}
            </Button>
          </div>
        </>
      )}

      {/* BEV-153：右键空白处「新建节点」菜单（方案 B）。节点的编辑/删除走卡内就地交互。 */}
      {paneMenu && (() => {
        const rect = wrapperRef.current?.getBoundingClientRect();
        const left = paneMenu.x - (rect?.left ?? 0);
        const top = paneMenu.y - (rect?.top ?? 0);
        return (
          <div
            className="absolute z-20 min-w-[160px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
            style={{ left, top }}
            onContextMenu={e => e.preventDefault()}
          >
            <button
              type="button"
              onClick={handleCreateFromMenu}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent"
            >
              <Plus className="h-4 w-4 text-[var(--canvas-accent)]" /> 新建节点
            </button>
          </div>
        );
      })()}

      {/* 点击边的信息卡片（点空白处 onPaneClick 清空关闭） */}
      {selectedCard && (
        <CanvasInfoCard
          selection={selectedCard}
          clusters={clusters}
          nodes={nodes}
          edges={edges}
          onClose={() => setSelectedCard(null)}
          onDeleteEdge={handleDeleteEdge}
          onChangeRelation={setEditRelEdgeId}
          onSaveLabel={handleSaveEdgeLabel}
        />
      )}

      {/* C3：检索无证据 / AI 判无关系 → 手动指定关系类型 */}
      {fallbackConn && (
        <RelationPicker
          onSelect={handleFallbackSelect}
          onCancel={() => setFallbackConn(null)}
        />
      )}

      {/* BEV-154：点选已有关系边「改关系」→ 复用选择器改 relationship_type */}
      {editRelEdgeId && (
        <RelationPicker
          onSelect={handleEditRelSelect}
          onCancel={() => setEditRelEdgeId(null)}
        />
      )}

      {/* 删整簇二次确认（弹窗统一样式：图标徽章 + 居中标题/正文 + 实心红删除，无右上角 ✕） */}
      <Dialog
        open={pendingDeleteId !== null}
        onOpenChange={open => { if (!open) { setPendingDeleteId(null); setDeleteError(null); setDontAskAgain(false); setPendingDeleteImpact([]); } }}
      >
        <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
          <DialogHeader className="items-center gap-3 text-center">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <Trash2 className="h-[18px] w-[18px]" />
              </span>
              <DialogTitle className="text-base font-semibold">删除该图块？</DialogTitle>
            </div>
            <DialogDescription className="text-center leading-relaxed">
              将删除该逻辑图块及其 {pendingNodeCount} 个节点与相关连线，此操作不可撤销。
              {pendingCluster?.sourceQuote ? '（来源对话内容不受影响）' : ''}
            </DialogDescription>
          </DialogHeader>

          {/* BEV-205：跨批次合并卡的「降级保留」提示——删本批只移除这一份，合并卡保留 */}
          {pendingDeleteImpact.length > 0 && (
            <p className="mt-3 rounded-lg bg-[var(--canvas-accent-tint)] px-3 py-2 text-center text-xs leading-relaxed text-[var(--canvas-accent-title)]">
              其中 {pendingDeleteImpact.length} 张与其它提炼合并过（「{pendingDeleteImpact[0]}」{pendingDeleteImpact.length > 1 ? ' 等' : ''}）：删本批只移除这一份，那几张卡会保留。
            </p>
          )}

          {deleteError && (
            <p className="mt-3 text-center text-xs text-destructive">删除失败：{deleteError}，请重试。</p>
          )}

          {/* BEV-144：勾选后持久化偏好，后续删除簇直接执行、不再弹此框 */}
          <label className="mt-4 flex items-center justify-center gap-2 text-sm text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={e => setDontAskAgain(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
            />
            以后不再提示，直接删除
          </label>

          <div className="mt-5 flex justify-center gap-3">
            <Button
              variant="outline"
              size="lg"
              className="min-w-[96px] rounded-xl"
              onClick={() => { setPendingDeleteId(null); setDeleteError(null); setDontAskAgain(false); setPendingDeleteImpact([]); }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="lg"
              className="min-w-[96px] rounded-xl bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
              onClick={handleConfirmDelete}
            >
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ConversationCanvas({ bookId, scope, curate, onReadSource, readingPanelWidth, focusBookId }: ConversationCanvasProps) {
  // key 强制在切换范围（切书 / 书↔项目）时整树重挂，丢弃上一范围的视图态（展开/选中/框选等）
  return (
    <ReactFlowProvider>
      <CanvasInner
        key={scope ? `${scope.kind}:${scope.id}` : `book:${bookId}`}
        bookId={bookId} scope={scope} curate={curate} onReadSource={onReadSource}
        readingPanelWidth={readingPanelWidth} focusBookId={focusBookId}
      />
    </ReactFlowProvider>
  );
}
