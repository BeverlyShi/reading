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

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  ReactFlow,
  ConnectionMode,
  SelectionMode,
  useReactFlow,
  type NodeMouseHandler,
  type EdgeMouseHandler,
  type OnSelectionChangeFunc,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './canvas.css';
import { toast } from 'sonner';

import { useCanvasStore } from '@/stores/canvasStore';
import { Button } from '@/components/ui/button';
import { Plus, Sparkles } from 'lucide-react';
import { SubtopicDetailPanel, collapseAllExceptPath } from './SubtopicDetailPanel';
import { buildClusterForest } from './canvasTree';
import { collectLineage } from './canvasSpineAssembly';
import { type CanvasCardSelection } from './CanvasInfoCard';
import {
  computeClusterBox, computeAutoPlacement, type ClusterBox,
} from './canvasLayout';
import { type CanvasCluster, type CanvasNode, type CanvasScope } from '@/services/canvasService';
import { NODE_TYPES } from './constants';
import type { ConversationCanvasProps, CuratePicks } from './types';
import { useCanvasData } from './hooks/useCanvasData';
import { useFocusCluster } from './hooks/useFocusCluster';
import { useCanvasKeyboard } from './hooks/useCanvasKeyboard';
import { useSourceNavigation } from './hooks/useSourceNavigation';
import { useDeleteCluster } from './hooks/useDeleteCluster';
import { useNodeOrphanSink } from './hooks/useNodeOrphanSink';
import { useDisbandIsland } from './hooks/useDisbandIsland';
import { useHardDeleteIsland } from './hooks/useHardDeleteIsland';
import { useDetailPanel } from './hooks/useDetailPanel';
import { useUndoShortcuts } from './hooks/useUndoShortcuts';
import { CanvasOverlays } from './CanvasOverlays';
import { useCardEditing } from './hooks/useCardEditing';
import { useIslandLayout } from './hooks/useIslandLayout';
import { useCanvasEdges } from './hooks/useCanvasEdges';
import { useConnectLogic } from './hooks/useConnectLogic';
import { useCanvasViewport } from './hooks/useCanvasViewport';
import { useCanvasNodes } from './hooks/useCanvasNodes';
import { useCanvasDrag } from './hooks/useCanvasDrag';
import { useIslandMenu } from './hooks/useIslandMenu';
import { useCreateFlow } from './hooks/useCreateFlow';
import { useMarqueeSelect } from './hooks/useMarqueeSelect';
import { MarqueeOverlay } from './MarqueeOverlay';

export function CanvasInner({ bookId, scope: scopeProp, curate, onReadSource, readingPanelWidth = 0, focusBookId = null, onOpenAgent }: ConversationCanvasProps) {
  const curateMode = !!curate;
  // 框选加入选中集（RF 原生多选 → 派生）。
  const [curatePicks, setCuratePicks] = useState<CuratePicks>({ nodeIds: [], clusterIds: [] });
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const loading = useCanvasStore(s => s.loading);
  const loadScope = useCanvasStore(s => s.loadScope);
  const updateClusterPosition = useCanvasStore(s => s.updateClusterPosition);
  const setClusterExpanded = useCanvasStore(s => s.setClusterExpanded);
  const formCluster = useCanvasStore(s => s.formCluster);
  const pendingFocus = useCanvasStore(s => s.pendingFocusClusterId);
  // BEV-174：刚提炼落地的新簇 id（持续「新」标 + 虚线发光框，由 store 在用户编辑/撤销/切书时清）
  const recentClusterId = useCanvasStore(s => s.recentClusterId);
  const dedupRunning = useCanvasStore(s => s.dedupRunning);
  const { fitView, zoomIn, zoomOut } = useReactFlow();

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

  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  // BEV-153：选中的节点 id（驱动选中环 + 快捷键删除）
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // BEV-153：右键空白处的「新建节点」菜单（屏幕坐标）
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);
  // F9：岛菜单状态拆入 useIslandMenu hook
  const { islandMenu, setIslandMenu, handleIslandContextMenu: _dummy } = useIslandMenu();
  // BEV-153：刚新建、需挂载即聚焦标题的节点 id（右键新建 / 把手拖出建点的即时命名）
  const [autoFocusNodeId, setAutoFocusNodeId] = useState<string | null>(null);
  // BEV-153 框选成簇：被框中的游离节点 id 集、刚成簇待命名的簇 id。
  // （原「框选模式」按钮已退场：Shift+拖拽即框选（RF 默认），入口提示见右键菜单与快捷键小抄。）
  const [selectedFreeIds, setSelectedFreeIds] = useState<Set<string>>(new Set());
  const [autoEditClusterId, setAutoEditClusterId] = useState<string | null>(null);
  // 框选拖拽中只更新 ref（不触发渲染，避免每帧重算 rfNodes 导致闪烁）；松手才提交到 state
  const boxSelectionRef = useRef<Set<string>>(new Set());
  // 卡片选中态：与簇删除选中态（selectedClusterId）相互独立，不混用
  const [selectedCard, setSelectedCard] = useState<CanvasCardSelection | null>(null);
  // 快捷键小抄（缩放药丸 ? 弹出）；Esc / 点空白统一关闭
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // 新簇加入后的短暂高亮（S3b）
  const [highlightClusterId, setHighlightClusterId] = useState<string | null>(null);
  // BEV-305：树形岛血缘高亮（悬停簇站点/卡片高亮整条祖先链）
  const [lineageIds, setLineageIds] = useState<Set<string> | null>(null);
  // BEV-174：用户点击查看后隐藏新簇的「新」标 + 虚线框。与撤销令牌（recentClusterId）解耦——
  // 点击 = 已看到，不等于接受；「撤销此次」仍只在编辑新簇 / 再提炼 / 切书时才失效。
  const [dismissedNewId, setDismissedNewId] = useState<string | null>(null);
  // S3：展开的富节点 id 集合（纯前端视图态、不落库；支持多开，展开浮起不参与布局位移）
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  // BEV-294 / PR1：下钻抽屉（drillNodeId / ConclusionDrillDrawer）退役——溯源收敛为卡底统一「看原文」。
  // 结论卡折叠/展开（持久化，与上面节点级 handleToggleExpand 的临时态无关）：
  // 读 store 当前 cardExpanded 取反 → 落库 + 触发岛重排。
  const handleToggleCardExpand = useCallback((clusterId: string) => {
    const cur = useCanvasStore.getState().clusters.find(c => c.id === clusterId)?.cardExpanded ?? false;
    void setClusterExpanded(clusterId, !cur);
  }, [setClusterExpanded]);

  // BEV-295：子话题详情面板见 useDetailPanel（因 detailView 依赖 clusterForest/foldedNodes/源导航回调，在其后调用）。

  // BEV-260 钻入式聚焦（focusClusterId / inFocus / handleExitFocus / focusLayout）见 useFocusCluster，
  // 因 focusLayout 依赖 clusterBoxes，hook 在 clusterBoxes 之后调用。
  // BEV-295：群岛是唯一布局（旧四向树已删）。islandMode 恒真，保留常量供岛渲染分支沿用。
  const islandMode = true;

  const wrapperRef = useRef<HTMLDivElement>(null);
  // 给 length 全局 fitView 与 ResizeObserver 守卫用：聚焦进行中不抢镜头
  const pendingFocusRef = useRef<string | null>(null);
  pendingFocusRef.current = pendingFocus;
  // 是否已对本书做过首帧自动适配——只在数据首次就绪时 fit 一次，之后用户建点/编辑不再抢镜头
  const didInitialFitRef = useRef(false);

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖 ChatPanel 已 load
  useEffect(() => {
    didInitialFitRef.current = false; // 换范围重置：新数据就绪后再自动适配一次
    loadScope(scope);
  }, [scope, loadScope]);

  // 删簇二次确认状态机 + 跳过偏好（handleConfirmDelete / pending*）见 useDeleteCluster
  const {
    pendingDeleteId, setPendingDeleteId,
    pendingDeleteImpact, setPendingDeleteImpact,
    deleteError, setDeleteError,
    dontAskAgain, setDontAskAgain,
    handleConfirmDelete,
    pendingCluster, pendingNodeCount,
  } = useDeleteCluster(setSelectedClusterId);

  // BEV-335：脉冲高亮临时 state（孤儿沉底后高亮用）
  const [visiblePulseClusterId, setVisiblePulseClusterId] = useState<string | null>(null);
  // 临时消费以消除 unused 警告（待交互层完全集成后移除）
  void visiblePulseClusterId;

  // BEV-335 S2：删节点（点击即删）
  // 集成：待修改 useCanvasNodes 以替换 ClusterGroupNode 的 onRequestDelete 回调
  const { handleDeleteNodeOrphanSink } = useNodeOrphanSink(setVisiblePulseClusterId);
  void handleDeleteNodeOrphanSink;

  // BEV-335 S3：解散簇
  // T3：右键菜单集成 + IslandRegionNode 按钮集成
  const { handleDisbandIsland } = useDisbandIsland();

  // BEV-335 S4：彻底删除岛
  const {
    pendingIslandId, setPendingIslandId,
    pendingIsland, handleConfirmHardDelete,
  } = useHardDeleteIsland();

  // 画布派生数据表：nodeById/clusterById、BEV-204 合并折叠视图、BEV-260 来源调色板 + 聚焦降透明。见 useCanvasData。
  const { nodeById, clusterById, foldedNodes, metaByPrimary, primaryByMember, sourceColor, dimOpacity } = useCanvasData(focusBookId);

  // S3：展开/收起富节点（多开；纯前端 state，不落库、不触发整图重排——浮起语义）
  const handleToggleExpand = useCallback((nodeId: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
      return next;
    });
  }, []);


  // 溯源/看原文/追问回调（handleJumpToSource / handleAskFollowup / handleReadOrigin / handleCardReadOrigin）见 useSourceNavigation
  const { handleJumpToSource, handleAskFollowup, handleReadOrigin, handleCardReadOrigin } =
    useSourceNavigation({ nodeById, clusterById, onReadSource });

  // 结论卡/节点编辑落库 + 新建（编辑保存 / createNodeAt / 卡内保存 / 删节点 / 改簇名）见 useCardEditing
  const {
    handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection,
    createNodeAt, handleAddNode,
    handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle,
  } = useCardEditing({
    anchor, wrapperRef,
    setSelectedNodeId, setSelectedClusterId, setSelectedCard, setAutoFocusNodeId, setExpandedIds,
  });

  // BEV-337：新建流程（簇/节点命名）、撤销栈集成
  const {
    pendingRenameIslandId, setPendingRenameIslandId,
    handleCreateCluster, handleCreateNode, handleCreateClusterInIsland,
    pushUndoAfterRenameCluster, pushUndoAfterRenameNode,
  } = useCreateFlow({ paneMenu, setPaneMenu, anchor, scope });

  // BEV-338：框选系统（一次性框选模式、选中判定、成簇、批量删除、菜单）
  const {
    marqueeMode, enterMarqueeMode, exitMarqueeMode,
    marqueeBox, updateMarqueeBox, finishMarquee, selectedItems, menuPos, setMenuPos,
    handleFormCluster: handleMarqueeFormCluster, handleBatchDelete,
    newClusteredIslandId,
  } = useMarqueeSelect();

  // 框选成簇后进编辑态（命名新簇）
  useEffect(() => {
    if (!newClusteredIslandId) return;
    setPendingRenameIslandId(newClusteredIslandId);
  }, [newClusteredIslandId, setPendingRenameIslandId]);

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
    // 体内全是稳定 setter/ref/静态 store 访问，deps 恒空。setFocusClusterId 来自 useFocusCluster：
    // 是稳定的 useState setter，但穿过 hook 边界 eslint 无法证明、又因该 hook 在此之后声明无法列入依赖（TDZ）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 点击边 → 边卡片（清簇/节点选中）
  const handleEdgeClick: EdgeMouseHandler = useCallback((_e, edge) => {
    setPaneMenu(null);
    setSelectedCard({ kind: 'edge', id: edge.id });
    setSelectedClusterId(null);
    setSelectedNodeId(null);
  }, []);
  // 点空白 → 关闭卡片 + 清簇/节点选中 + 关右键菜单（F6：互斥管理 paneMenu/islandMenu）
  const handlePaneClick = useCallback(() => {
    setSelectedClusterId(null);
    setSelectedNodeId(null);
    setSelectedCard(null);
    setPaneMenu(null); // F6：右键菜单关闭
    setIslandMenu(null); // F6：岛菜单同步关闭
    setShortcutsOpen(false);
    boxSelectionRef.current = new Set();
    setSelectedFreeIds(prev => (prev.size ? new Set() : prev));
  }, [setIslandMenu]);

  // 右键空白 → 弹「新建节点」菜单（方案 B），记录屏幕坐标
  const handlePaneContextMenu = useCallback((event: ReactMouseEvent | MouseEvent) => {
    event.preventDefault();
    setPaneMenu({ x: event.clientX, y: event.clientY });
  }, []);

  // BEV-335 T3：右键岛 → 弹岛菜单（解散/删除），F6：互斥管理菜单；F9：从 useIslandMenu 获取
  const handleIslandContextMenu = useCallback((islandId: string, x: number, y: number) => {
    setPaneMenu(null); // F6：关闭右键菜单
    setIslandMenu({ islandId, x, y });
  }, [setIslandMenu]);

  // BEV-338：框选鼠标处理（光标 crosshair、记录起点、拖拽更新框、松手弹菜单）
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null);

  const handleCanvasPaneMouseDown = useCallback((e: ReactMouseEvent | MouseEvent) => {
    if (!marqueeMode || e.button !== 0) return; // 仅左键框选

    const clientRect = wrapperRef.current?.getBoundingClientRect();
    if (!clientRect) return;

    marqueeStartRef.current = {
      x: e.clientX - clientRect.left,
      y: e.clientY - clientRect.top,
    };
  }, [marqueeMode]);

  const handleCanvasPaneMouseMove = useCallback((e: MouseEvent) => {
    if (!marqueeMode || !marqueeStartRef.current) return;

    const clientRect = wrapperRef.current?.getBoundingClientRect();
    if (!clientRect) return;

    const currentX = e.clientX - clientRect.left;
    const currentY = e.clientY - clientRect.top;
    const startX = marqueeStartRef.current.x;
    const startY = marqueeStartRef.current.y;

    const x = Math.min(startX, currentX);
    const y = Math.min(startY, currentY);
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);

    updateMarqueeBox({ x, y, width, height });
  }, [marqueeMode, updateMarqueeBox]);

  const handleCanvasPaneMouseUp = useCallback((e: MouseEvent) => {
    if (!marqueeMode || !marqueeStartRef.current) return;

    const clientRect = wrapperRef.current?.getBoundingClientRect();
    if (!clientRect) return;

    // 弹菜单在松手位置
    const x = e.clientX;
    const y = e.clientY;

    finishMarquee(x, y);
    marqueeStartRef.current = null;
  }, [marqueeMode, finishMarquee]);

  // 绑定全局鼠标事件（框选模式下）
  useEffect(() => {
    if (!marqueeMode) return;

    document.addEventListener('mousemove', handleCanvasPaneMouseMove, true);
    document.addEventListener('mouseup', handleCanvasPaneMouseUp, true);

    return () => {
      document.removeEventListener('mousemove', handleCanvasPaneMouseMove, true);
      document.removeEventListener('mouseup', handleCanvasPaneMouseUp, true);
    };
  }, [marqueeMode, handleCanvasPaneMouseMove, handleCanvasPaneMouseUp]);

  // 手动连线 + 关系判定 + 边操作（onConnect/onConnectEnd/删改边 + pendingEdge/editRelEdgeId）见 useConnectLogic
  const {
    onConnect, onConnectEnd,
    handleDeleteEdge, handleSaveEdgeLabel, handleEditRelSelect,
    pendingEdge, editRelEdgeId, setEditRelEdgeId,
  } = useConnectLogic({ scope, anchor, nodeById, clusterById, createNodeAt, setSelectedCard });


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

  // BEV-305：树形岛血缘高亮（悬停站点/卡片时亮整条祖先链）
  const handleNodeMouseEnter: NodeMouseHandler = useCallback((_, node) => {
    const clusterId = node.data?.clusterId as string | undefined;
    if (clusterId) {
      const lineage = collectLineage(clusterId, clusterById);
      setLineageIds(lineage);
    }
  }, [clusterById]);

  const handleNodeMouseLeave: NodeMouseHandler = useCallback(() => {
    setLineageIds(null);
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


  // 自动聚焦标记用后即清（避免再次渲染仍抢焦点）
  useEffect(() => {
    if (!autoFocusNodeId) return;
    const t = setTimeout(() => setAutoFocusNodeId(null), 500);
    return () => clearTimeout(t);
  }, [autoFocusNodeId]);

  // BEV-333 / F6：撤销/重做快捷键逻辑拆入 useUndoShortcuts hook，瘦身 CanvasInner
  const { handleUndo, handleRedo } = useUndoShortcuts();

  // Esc 逐级退出（关闭一致性）：一次 Esc 只退一级——框选菜单 → 框选模式 → 浮层（岛菜单/右键菜单/改关系/边信息卡）→ 框选选中集 → 节点/簇选中。
  // F6：islandMenu 首先级优先，与 paneMenu 互斥。删簇确认 Dialog 开着时让 Radix 自己处理（防连退）；
  // 主题下拉/大纲浮层在 capture 阶段 preventDefault 自行消费。BEV-338：框选菜单和模式优先。
  const handleEscape = useCallback(() => {
    if (pendingDeleteId) return;
    if (menuPos) { setMenuPos(null); return; } // BEV-338：先关框选菜单
    if (marqueeMode) { exitMarqueeMode(); return; } // BEV-338：再退框选模式
    if (shortcutsOpen) { setShortcutsOpen(false); return; }
    if (islandMenu) { setIslandMenu(null); return; } // F6：优先关闭岛菜单
    if (paneMenu) { setPaneMenu(null); return; }
    if (editRelEdgeId) { setEditRelEdgeId(null); return; }
    if (selectedCard) { setSelectedCard(null); return; }
    if (selectedFreeIds.size > 0) {
      boxSelectionRef.current = new Set();
      setSelectedFreeIds(new Set());
      return;
    }
    if (selectedNodeId || selectedClusterId) {
      setSelectedNodeId(null);
      setSelectedClusterId(null);
    }
    // setEditRelEdgeId 穿 hook 边界（useConnectLogic 的稳定 setter），按目录约定显式列入依赖
  }, [pendingDeleteId, menuPos, setMenuPos, marqueeMode, exitMarqueeMode, shortcutsOpen, islandMenu, setIslandMenu, paneMenu, editRelEdgeId, setEditRelEdgeId, selectedCard, selectedFreeIds, selectedNodeId, selectedClusterId]);

  // 画布键盘快捷键（删簇 / 删节点 / Enter 成簇 / Esc 逐级退出 / Cmd+Z 撤销 / Shift+Cmd+Z 重做）见 useCanvasKeyboard
  // M1 修复：删簇改统一到 handleDeleteNodeOrphanSink（删+沉底+撤销），参数改名
  useCanvasKeyboard({
    selectedClusterId, handleDeleteNodeOrphanSink,
    selectedNodeId, handleDeleteNode,
    selectedFreeIds, handleFormCluster,
    handleEscape,
    handleUndo,
    handleRedo,
  });

  // 每簇的包围盒（含 offsetX/Y），渲染与拖拽落库共用
  const clusterBoxes = useMemo(() => {
    const m = new Map<string, ClusterBox>();
    for (const c of clusters) {
      m.set(c.id, computeClusterBox(foldedNodes.filter(n => n.clusterId === c.id)));
    }
    return m;
  }, [clusters, foldedNodes]);

  // BEV-260 钻入式聚焦（focusLayout 依赖 clusterBoxes，故在此之后调用）
  const { focusClusterId, setFocusClusterId, inFocus, handleExitFocus, focusLayout } = useFocusCluster(clusters, clusterById, clusterBoxes);

  // ── BEV-251/260：层级树派生 + tidy tree 布局 ──────
  // 主题 → 多级簇（来源降级为标签，不再是结构层）。
  const isTreeScope = true;
  const clusterForest = useMemo(() => buildClusterForest(clusters), [clusters]);

  // 详情页（进出进回归）：卡头 chevron / 子簇胶囊 / 大纲点击 → 打开阅读；状态 + detailView +
  // escape/activeCluster effect 见 useDetailPanel
  const {
    detailClusterId, detailView,
    detailCollapsedIds, setDetailCollapsedIds,
    handleOpenDetail, handleDetailNavigate, handleDetailClose, handleDetailToggleCollapse,
  } = useDetailPanel({
    clusters, clusterById, clusterForest, foldedNodes,
    selectedClusterId, setSelectedClusterId,
    handleToggleCardExpand, handleAskFollowup, handleCardReadOrigin,
  });
  // BEV-274 群岛模式布局（clustersByIsland/装箱/pin/落位/整理）见 useIslandLayout
  const {
    islandLayout, topCountByIsland, cardCountByIsland, islandById,
    handleSaveIslandTitle, handleTogglePin, handleRegroup, regrouping,
  } = useIslandLayout({ clusterById, foldedNodes, inFocus, islandMode });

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
  }, [isTreeScope, clusters, foldedNodes, updateClusterPosition]);

  // 数据 → React Flow 节点（群岛概览 / 钻入聚焦 / 游离节点；父子顺序契约在组装处集中保证）见 useCanvasNodes
  const rfNodes = useCanvasNodes({
    foldedNodes, metaByPrimary, clusterBoxes, clusterById,
    islandLayout, topCountByIsland, cardCountByIsland, islandById,
    focusLayout, focusClusterId, inFocus, islandMode, curateMode, scope, onReadSource,
    selectedClusterId, selectedNodeId, selectedFreeIds, highlightClusterId, lineageIds, recentClusterId,
    dismissedNewId, autoFocusNodeId, autoEditClusterId, expandedIds, setSelectedNodeId,
    sourceColor, dimOpacity, pendingRenameIslandId, setPendingRenameIslandId,
    handleSaveIslandTitle, handleTogglePin, handleToggleCardExpand, handleOpenDetail, handleCardReadOrigin,
    handleAskFollowup, handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle,
    handleAddSection, handleDeleteNodeById, handleDeleteNodeOrphanSink, handleSaveClusterTitle, handleExitFocus,
    handleToggleExpand, handleJumpToSource, handleReadOrigin, handleSaveNodeInline, handleEnsureExpanded,
    handleDisbandIsland, handleIslandContextMenu, pushUndoAfterRenameCluster, pushUndoAfterRenameNode,
    handleCreateClusterInIsland,
  });

  // 数据 → RF 边 + 锚点解析 + 翻边（nodeCenterById/resolveHandles/rfEdges/flipEdgeAnchors）见 useCanvasEdges
  const { rfEdges, flipEdgeAnchors } = useCanvasEdges({
    foldedNodes, clusterBoxes, nodeById, primaryByMember,
    isTreeScope, inFocus, focusLayout, focusClusterId,
    islandMode, islandLayout, pendingEdge, lineageIds,
  });

  // 镜头自适应 + 拖拽落库（onNodeDragStop + 首帧 fitView + 可读聚焦 + 面板改宽补偿）见 useCanvasViewport
  const { onNodeDragStop: onNodeDragStopViewport } = useCanvasViewport({
    wrapperRef, pendingFocusRef, didInitialFitRef,
    rfNodeCount: rfNodes.length, readingPanelWidth,
    highlightClusterId, setHighlightClusterId,
    clusterBoxes, clusterById, islandLayout, islandById, flipEdgeAnchors, islandMode,
  });

  // BEV-336：拖动编排 + 撤销集成
  const {
    handleNodeDragStart, handleNodeDrag, handleNodeDragStop: onNodeDragStopDrag,
    ghostBadgeData, shouldShowInsertLine, insertLineCoords,
  } = useCanvasDrag();

  const onNodeDragStop = useCallback((...args: any[]) => {
    // @ts-ignore
    onNodeDragStopViewport(...args);
    // @ts-ignore
    void onNodeDragStopDrag(...args);
  }, [onNodeDragStopViewport, onNodeDragStopDrag]);

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

  // 空画布：主 CTA 直接打开右侧研究助手（把路铺到底——原文案指向的 Agent 面板可能是收起的，
  // 用户照提示看过去是空的）；手动建节点降为次入口。框选加入态例外：即使空也进画布渲染，让「跳过这本」可用。
  if (clusters.length === 0 && nodes.length === 0 && !loading && !curateMode) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-sm text-muted-foreground/60 text-center leading-relaxed">
          这块画布还是空的<br />
          和研究助手聊几句，把你的理解提炼成第一张结论卡
        </p>
        {onOpenAgent ? (
          <>
            <Button size="sm" className="rounded-lg gap-1.5" onClick={onOpenAgent}>
              <Sparkles className="h-3.5 w-3.5" /> 打开研究助手
            </Button>
            <button
              type="button"
              onClick={handleAddNode}
              className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              或手动新建一个节点
            </button>
          </>
        ) : (
          <Button variant="outline" size="sm" className="rounded-lg gap-1.5" onClick={handleAddNode}>
            <Plus className="h-3.5 w-3.5" /> 新建节点
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      className="relative w-full h-full"
      onMouseDown={!curateMode ? handleCanvasPaneMouseDown : undefined}
      style={marqueeMode ? { cursor: 'crosshair' } : undefined}
    >
      {/* 详情页（覆盖画布区）——进出进回归（2026-07-07 产品拍板）：就地展开经真机验证不适合文档级内容、
          浮动阅读面板方案亦被否，阅读收敛回本页。入口：卡头 chevron / 子簇胶囊 / 大纲点击 → setDetailClusterId。 */}
      {detailClusterId && detailView && (
        <SubtopicDetailPanel
          root={detailView.root}
          currentId={detailClusterId}
          clusterById={clusterById}
          readerData={detailView.readerData}
          cardNodes={detailView.cardNodes}
          // 主题镜头由左栏「大纲」承载子树导航；单书镜头无大纲 → 面板自渲子树兜底
          showTree={scope.kind !== 'project'}
          collapsedIds={detailCollapsedIds}
          onToggleCollapse={handleDetailToggleCollapse}
          onCollapseAll={() => setDetailCollapsedIds(collapseAllExceptPath(detailView.root, detailClusterId))}
          onNavigate={handleDetailNavigate}
          onClose={handleDetailClose}
          // 页内编辑（进出进回归·第二步）：card 簇成员卡就地可编辑 + 顶栏标题双击改名；策展模式只读
          onSaveNode={curateMode ? undefined : handleSaveNodeInline}
          onSaveClusterTitle={curateMode ? undefined : handleSaveClusterTitle}
        />
      )}
      {/* BEV-260 钻入式聚焦：面包屑（概览 / 祖先… / 当前簇），逐级返回 */}
      {inFocus && focusClusterId && (
        <div className="nodrag nopan absolute left-3 top-3 z-20 flex max-w-[80%] flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background/95 px-2.5 py-1.5 text-xs shadow-sm backdrop-blur">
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
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodeDragStart={curateMode ? undefined : handleNodeDragStart}
        onNodeDrag={curateMode ? undefined : handleNodeDrag}
        onNodeDragStop={curateMode ? undefined : onNodeDragStop}
        onNodeClick={curateMode ? undefined : handleNodeClick}
        onNodeMouseEnter={curateMode ? undefined : handleNodeMouseEnter}
        onNodeMouseLeave={curateMode ? undefined : handleNodeMouseLeave}
        onEdgeClick={curateMode ? undefined : handleEdgeClick}
        onPaneClick={curateMode || marqueeMode ? undefined : handlePaneClick}
        onPaneContextMenu={curateMode || marqueeMode ? undefined : handlePaneContextMenu}
        onConnect={curateMode ? undefined : onConnect}
        onConnectEnd={curateMode ? undefined : onConnectEnd}
        onSelectionChange={curateMode ? handleCurateSelectionChange : handleSelectionChange}
        onSelectionEnd={curateMode ? undefined : handleSelectionEnd}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        nodesConnectable={!curateMode && !marqueeMode}
        nodesDraggable={!curateMode && !marqueeMode}
        // BEV-213：四边任意方向连线——单把手即可收发，任一边连任一边（不强制 source→target）
        connectionMode={ConnectionMode.Loose}
        // 选中显示走自管 data.selected；开启 RF 选择仅为「框选成簇」读取（只有游离节点 selectable=true）
        elementsSelectable
        selectionMode={SelectionMode.Partial}
        // 框选：Shift+拖拽（RF 默认 selectionKeyCode），平拖平移；「框选模式」按钮已退场。
        // 框选加入态恒为框选优先：左键拖选、中/右键平移。BEV-338：框选模式下禁用平移和拖动。
        selectionOnDrag={curateMode}
        panOnDrag={marqueeMode ? false : (curateMode ? [1, 2] : true)}
        // 删除走自定义二次确认弹窗，禁用 React Flow 自带删除键（避免删了画布却没删库）
        deleteKeyCode={null}
        minZoom={0.2}
        maxZoom={2}
        // 关掉「双击缩放」：画布双击手势全部让位给节点/卡片的「双击进编辑」（EditableText）——
        // 否则双击卡片标题会被 React Flow 的 zoomOnDoubleClick 抢去放大，编辑触发不了。缩放仍可用滚轮/按钮。
        zoomOnDoubleClick={false}
        proOptions={proOptions}
        // 手动分层：簇底(0) < 连线(1) < 节点卡(2) < 展开卡(1000)，连线永不被抬到节点之上
        zIndexMode="manual"
      >
      </ReactFlow>

      {/* BEV-338：框选 overlay（矩形 + 松手菜单） */}
      <MarqueeOverlay
        marqueeBox={marqueeBox}
        menuPos={menuPos}
        selectedItems={selectedItems}
        onFormCluster={handleMarqueeFormCluster}
        onBatchDelete={handleBatchDelete}
        onClearMenu={() => setMenuPos(null)}
        wrapperRef={wrapperRef}
      />

      <CanvasOverlays
        zoomIn={zoomIn} zoomOut={zoomOut} fitView={fitView}
        marqueeMode={marqueeMode} enterMarqueeMode={enterMarqueeMode}
        curateMode={curateMode}
        handleRegroup={handleRegroup} regrouping={regrouping}
        shortcutsOpen={shortcutsOpen} setShortcutsOpen={setShortcutsOpen}
        selectedFreeCount={selectedFreeIds.size} handleFormCluster={handleFormCluster}
        dedupRunning={dedupRunning}
        curate={curate} curateCount={curateCount} curatePicks={curatePicks}
        paneMenu={paneMenu} setPaneMenu={setPaneMenu} wrapperRef={wrapperRef} handleCreateFromMenu={handleCreateNode} handleCreateCluster={handleCreateCluster}
        selectedCard={selectedCard} clusters={clusters} nodes={nodes} edges={edges}
        setSelectedCard={setSelectedCard} handleDeleteEdge={handleDeleteEdge}
        setEditRelEdgeId={setEditRelEdgeId} handleSaveEdgeLabel={handleSaveEdgeLabel}
        editRelEdgeId={editRelEdgeId} handleEditRelSelect={handleEditRelSelect}
        pendingDeleteId={pendingDeleteId} setPendingDeleteId={setPendingDeleteId}
        pendingNodeCount={pendingNodeCount} pendingCluster={pendingCluster}
        pendingDeleteImpact={pendingDeleteImpact} setPendingDeleteImpact={setPendingDeleteImpact}
        deleteError={deleteError} setDeleteError={setDeleteError}
        dontAskAgain={dontAskAgain} setDontAskAgain={setDontAskAgain}
        handleConfirmDelete={handleConfirmDelete}
        pendingHardDeleteIslandId={pendingIslandId} setPendingHardDeleteIslandId={setPendingIslandId}
        pendingHardDeleteIslandTitle={pendingIsland?.title}
        handleConfirmHardDeleteIsland={handleConfirmHardDelete}
        islandMenu={islandMenu} setIslandMenu={setIslandMenu} handleDisbandIsland={handleDisbandIsland}
        ghostBadgeData={ghostBadgeData} shouldShowInsertLine={shouldShowInsertLine} insertLineCoords={insertLineCoords}
      />
    </div>
  );
}
