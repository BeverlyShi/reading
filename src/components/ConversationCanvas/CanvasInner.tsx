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
  useNodesInitialized,
  useUpdateNodeInternals,
  useStoreApi,
  applyNodeChanges,
  type Edge,
  type Node,
  type NodeMouseHandler,
  type EdgeMouseHandler,
  type OnSelectionChangeFunc,
  type OnNodeDrag,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './canvas.css';

import { useCanvasStore } from '@/stores/canvasStore';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import { SubtopicDetailPanel, collapseAllExceptPath } from './SubtopicDetailPanel';
import { buildClusterForest } from './canvasTree';
import { collectLineage } from './canvasSpineAssembly';
import { type CanvasCardSelection } from './CanvasInfoCard';
import {
  computeClusterBox, computeAutoPlacement, type ClusterBox,
} from './canvasLayout';
import { type CanvasNode, type CanvasScope } from '@/services/canvasService';
import { NODE_TYPES, EDGE_TYPES } from './constants';
import type { ConversationCanvasProps, CuratePicks } from './types';
import { useCanvasData } from './hooks/useCanvasData';
import { useFocusCluster } from './hooks/useFocusCluster';
import { useCanvasKeyboard } from './hooks/useCanvasKeyboard';
import { useSourceNavigation } from './hooks/useSourceNavigation';
import { useDeleteCluster } from './hooks/useDeleteCluster';
import { useDetailPanel } from './hooks/useDetailPanel';
import { CanvasOverlays } from './CanvasOverlays';
import { useCardEditing } from './hooks/useCardEditing';
import { useClusterCreation } from './hooks/useClusterCreation';
import { useBoxSelect } from './hooks/useBoxSelect';
import { BoxSelectButton, BoxSelectOverlay } from './BoxSelectOverlay';
import { ArticleDraftEntry } from './ArticleDraftEntry';
import { ComponentLibraryEntry } from './ComponentLibraryPanel';
import { ArticleViewPanel } from './ArticleViewPanel';
import { buildArticleOverlay } from './articleOverlay';
import { onArticleWrite } from '@/services/canvas/articleEvents';
import { useIslandLayout } from './hooks/useIslandLayout';
import { useClusterMaterials } from './hooks/useClusterMaterials';
import { useDetailMaterials } from './hooks/useDetailMaterials';
import { relationCountsOf } from '@/services/canvas/outlineRead';
import { useCanvasEdges } from './hooks/useCanvasEdges';
import { useConnectLogic } from './hooks/useConnectLogic';
import { useCanvasViewport } from './hooks/useCanvasViewport';
import { useCanvasNodes } from './hooks/useCanvasNodes';
import { useCardDrag, type CardDragInfo } from './hooks/useCardDrag';
import { WRITING_CARD_HEIGHT, WRITING_CARD_WIDTH } from './WritingCardNode';
import type { DropPlan } from './canvasDragApplyPlan';
import type { DropTarget } from './canvasDragResolve';
import { expandIslandDragChanges } from './canvasDragSync';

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
  const deleteNodeRow = useCanvasStore(s => s.deleteNodeRow);
  const undoNodeDelete = useCanvasStore(s => s.undoNodeDelete);
  const pendingFocus = useCanvasStore(s => s.pendingFocusClusterId);
  // BEV-174：刚提炼落地的新簇 id（持续「新」标 + 虚线发光框，由 store 在用户编辑/撤销/切书时清）
  const recentClusterId = useCanvasStore(s => s.recentClusterId);
  const dedupRunning = useCanvasStore(s => s.dedupRunning);
  // 大纲 2.0 阶段 4：新链路自己的运行信号（旧的「识别中 / 正在识别重复」由旧提炼链路驱动，新链路不碰）
  const outlineAgentRunning = useCanvasStore(s => s.outlineAgentRunning);
  // 生成文章：本主题的产出物 + 写作事件入口（画布上的框/线/节点由它们驱动）
  const articles = useCanvasStore(s => s.articles);
  const applyArticleEvent = useCanvasStore(s => s.applyArticleEvent);
  const removeArticle = useCanvasStore(s => s.removeArticle);
  const canvasNotice = useCanvasStore(s => s.canvasNotice);
  const showCanvasNotice = useCanvasStore(s => s.showCanvasNotice);
  const dismissCanvasNotice = useCanvasStore(s => s.dismissCanvasNotice);
  // BEV-333：卡片拖动落子
  const applyCardDrop = useCanvasStore(s => s.applyCardDrop);
  // 节点弹出成独立岛（拖出岛盒子）+ 撤销
  const ejectClusterToNewIsland = useCanvasStore(s => s.ejectClusterToNewIsland);
  const undoEject = useCanvasStore(s => s.undoEject);
  // 画布交互重构 批1：写作卡片（独立 store，与簇/岛那套无共享状态）
  const cards = useCanvasCardStore(s => s.cards);
  const loadCards = useCanvasCardStore(s => s.loadCards);
  const addCardAt = useCanvasCardStore(s => s.addCardAt);
  const moveCard = useCanvasCardStore(s => s.moveCard);
  const removeCard = useCanvasCardStore(s => s.removeCard);
  const { fitView, zoomIn, zoomOut, screenToFlowPosition } = useReactFlow();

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
  // BEV-153：刚新建、需挂载即聚焦标题的节点 id（右键新建 / 把手拖出建点的即时命名）
  const [autoFocusNodeId, setAutoFocusNodeId] = useState<string | null>(null);
  // BEV-153 框选成簇：被框中的游离节点 id 集、刚成簇待命名的簇 id。
  // （原「框选模式」按钮已退场：Shift+拖拽即框选（RF 默认），入口提示见右键菜单与快捷键小抄。）
  const [autoEditClusterId, setAutoEditClusterId] = useState<string | null>(null);
  // BEV-333 右键新建簇：新建瞬间岛名自动进入编辑（空簇可视本体=岛底板）
  const [autoEditIslandId, setAutoEditIslandId] = useState<string | null>(null);
  // 框选拖拽中只更新 ref（不触发渲染，避免每帧重算 rfNodes 导致闪烁）；松手才提交到 state
  // 卡片选中态：与簇删除选中态（selectedClusterId）相互独立，不混用
  const [selectedCard, setSelectedCard] = useState<CanvasCardSelection | null>(null);
  // 快捷键小抄（缩放药丸 ? 弹出）；Esc / 点空白统一关闭
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // 生成文章：正在阅读的产出物 id（null=面板关闭）
  const [openArticleId, setOpenArticleId] = useState<string | null>(null);
  // 新簇加入后的短暂高亮（S3b）
  const [highlightClusterId, setHighlightClusterId] = useState<string | null>(null);
  // BEV-305：树形岛血缘高亮（悬停簇站点/卡片高亮整条祖先链）
  const [lineageIds, setLineageIds] = useState<Set<string> | null>(null);
  // BEV-174：用户点击查看后隐藏新簇的「新」标 + 虚线框。与撤销令牌（recentClusterId）解耦——
  // 点击 = 已看到，不等于接受；「撤销此次」仍只在编辑新簇 / 再提炼 / 切书时才失效。
  const [dismissedNewId, setDismissedNewId] = useState<string | null>(null);
  // S3：展开的富节点 id 集合（纯前端视图态、不落库；支持多开，展开浮起不参与布局位移）
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  // BEV-333：卡片拖动信息（拖动中状态、落点、幽灵位置等；供视觉层与状态机）——类型以 useCardDrag 的 CardDragInfo 为单一事实源
  // 画布交互重构 批1：待确认删除的写作卡 id（null=没有待确认）
  const [pendingDeleteCardId, setPendingDeleteCardId] = useState<string | null>(null);
  const [dragInfo, setDragInfo] = useState<CardDragInfo>({
    dragging: false,
    srcClusterId: null,
    dropTarget: null,
    ghostScreenPos: null,
    subtreeCount: 0,
    dragSrcSubtreeIds: new Set(),
    droptargetClusterId: null,
    droptargetIslandId: null,
    insertLineScreen: null,
  });
  // BEV-294 / PR1：下钻抽屉（drillNodeId / ConclusionDrillDrawer）退役——溯源收敛为卡底统一「看原文」。
  // 结论卡折叠/展开（持久化，与上面节点级 handleToggleExpand 的临时态无关）：
  // 读 store 当前 cardExpanded 取反 → 落库 + 触发岛重排。
  const handleToggleCardExpand = useCallback((clusterId: string) => {
    const cur = useCanvasStore.getState().clusters.find(c => c.id === clusterId)?.cardExpanded ?? false;
    void setClusterExpanded(clusterId, !cur);
  }, [setClusterExpanded]);

  // 大纲 2.0：卡片材料（canvas_materials，旧卡回退节点详情）——渲染与布局估高共用同一份。
  // materialsVersion 由内容卡里的增删材料自增，触发卡底计数入口重取（改内容不动计数，不必重取）。
  const [materialsVersion, setMaterialsVersion] = useState(0);
  const materialsByCluster = useClusterMaterials(clusters, nodes, materialsVersion);
  const bumpMaterialsVersion = useCallback(() => setMaterialsVersion(v => v + 1), []);
  // 大纲 2.0：卡底「N 条关系」入口的条数（PRD 12.4）。口径与大纲骨架档同源（端点落在簇上的连线），
  // 同样是渲染与布局估高共用一份——入口行会占高，两边不同口径就会重叠。
  const relationCountByCluster = useMemo(() => relationCountsOf(edges), [edges]);

  // BEV-295：子话题详情面板见 useDetailPanel（因 detailView 依赖 clusterForest，在其后调用）。

  // BEV-260 钻入式聚焦（focusClusterId / inFocus / handleExitFocus / focusLayout）见 useFocusCluster，
  // 因 focusLayout 依赖 clusterBoxes，hook 在 clusterBoxes 之后调用。
  // BEV-295：群岛是唯一布局（旧四向树已删）。islandMode 恒真，保留常量供岛渲染分支沿用。
  const islandMode = true;

  const wrapperRef = useRef<HTMLDivElement>(null);
  const [wrapperElement, setWrapperElement] = useState<HTMLDivElement | null>(null);
  const bindWrapperRef = useCallback((element: HTMLDivElement | null) => {
    wrapperRef.current = element;
    setWrapperElement(element);
  }, []);
  // 给 length 全局 fitView 与 ResizeObserver 守卫用：聚焦进行中不抢镜头
  const pendingFocusRef = useRef<string | null>(null);
  pendingFocusRef.current = pendingFocus;
  // 是否已对本书做过首帧自动适配——只在数据首次就绪时 fit 一次，之后用户建点/编辑不再抢镜头
  const didInitialFitRef = useRef(false);

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖 ChatPanel 已 load
  useEffect(() => {
    didInitialFitRef.current = false; // 换范围重置：新数据就绪后再自动适配一次
    loadScope(scope);
    // 写作卡片自己一条加载线（独立 store，不并进 loadScope 的四表批量读）
    void loadCards(scope);
  }, [scope, loadScope, loadCards]);

  // 生成文章：写作过程广播 → store（begin 让占位节点当场出现、finish 翻终态）。
  // delta 不透传：每 token 更新 store 会把整块画布拖着重渲，流式正文由阅读面板自订阅。
  useEffect(() => {
    if (scope.kind !== 'project') return;
    return onArticleWrite(event => {
      if (event.type === 'delta') return;
      const topicId = event.type === 'begin' ? event.article.topicId : event.topicId;
      if (topicId !== scope.id) return;
      applyArticleEvent(event);
    });
  }, [scope, applyArticleEvent]);

  // 删簇二次确认状态机 + 跳过偏好（requestDeleteCluster / handleConfirmDelete / pending*）见 useDeleteCluster
  const {
    pendingDeleteId, setPendingDeleteId,
    pendingDeleteImpact, setPendingDeleteImpact,
    deleteError, setDeleteError,
    dontAskAgain, setDontAskAgain,
    requestDeleteCluster, handleConfirmDelete,
    pendingCluster, pendingNodeCount,
  } = useDeleteCluster(setSelectedClusterId);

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

  // 删除节点行（簇本身）——直接执行 + 8s 可撤销（BEV-333）
  const handleDeleteNodeRow = useCallback((clusterId: string) => {
    (async () => {
      try {
        const cluster = clusters.find(c => c.id === clusterId);
        if (!cluster) return;
        const result = await deleteNodeRow(clusterId);
        if (result?.error) {
          showCanvasNotice(`删除失败: ${result.error.message}`, { tone: 'error' });
          return;
        }
        if (!result) return;

        const clusterTitle = cluster.title || '（未命名）';
        const message = result.childCount && result.childCount > 0
          ? `已删除节点「${clusterTitle}」，${result.childCount} 个子级已移到簇底部待归位`
          : `已删除节点「${clusterTitle}」`;

        showCanvasNotice(message, {
          action: {
            label: '撤销',
            onClick: async () => {
              try {
                const undoResult = await undoNodeDelete(result.snapshot);
                showCanvasNotice(`已恢复节点「${clusterTitle}」${undoResult.skippedCount > 0 ? `（${undoResult.skippedCount} 个子级因变更已跳过）` : ''}`);
              } catch (e) {
                showCanvasNotice(`撤销失败: ${e instanceof Error ? e.message : String(e)}`, { tone: 'error' });
              }
            },
          },
        });
      } catch (e) {
        console.error('[canvas] 删除节点行失败:', e);
        showCanvasNotice(`删除失败: ${e instanceof Error ? e.message : String(e)}`, { tone: 'error' });
      }
    })();
  }, [clusters, deleteNodeRow, undoNodeDelete, showCanvasNotice]);

  // 结论卡/节点编辑落库 + 新建（编辑保存 / createNodeAt / 卡内保存 / 删节点 / 改簇名）见 useCardEditing
  const {
    handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection,
    handleAddFirstNode,
    createNodeAt, handleAddNode, handleCreateFromMenu,
    handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle,
  } = useCardEditing({
    anchor, wrapperRef, paneMenu, setPaneMenu,
    setSelectedNodeId, setSelectedClusterId, setSelectedCard, setAutoFocusNodeId, setExpandedIds,
  });

  // BEV-333 右键新建簇：建了就在（与新建节点同口径），落库后岛名自动进入命名。见 useClusterCreation
  const { handleCreateClusterFromMenu } = useClusterCreation({
    anchor, paneMenu, setPaneMenu, setSelectedClusterId, setAutoEditIslandId,
  });

  // 岛名自动命名标记用后即清（与 autoEditClusterId 同口径）
  useEffect(() => {
    if (!autoEditIslandId) return;
    const t = setTimeout(() => setAutoEditIslandId(null), 600);
    return () => clearTimeout(t);
  }, [autoEditIslandId]);

  // 选中态完全由本组件 state 驱动（不用 RF 内部选中，否则受控 nodes 重渲染会把它冲掉）
  // 点击对象分流：富节点 → 展开（卡片内 header 处理，此处不响应）；旧节点 → 节点卡片；
  // 簇背景 → 选中簇（删整簇）；各态互斥清空对方（决策 E）。
  const handleNodeClick: NodeMouseHandler = useCallback((_e, node) => {
    setPaneMenu(null);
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
  }, [setPaneMenu]);
  // 点空白 → 关闭卡片 + 清簇/节点选中 + 关右键菜单
  const handlePaneClick = useCallback(() => {
    setSelectedClusterId(null);
    setSelectedNodeId(null);
    setSelectedCard(null);
    setPaneMenu(null);
    setShortcutsOpen(false);
  }, [setPaneMenu]);

  // 右键空白 → 弹「新建节点」菜单（方案 B），记录屏幕坐标
  const handlePaneContextMenu = useCallback((event: ReactMouseEvent | MouseEvent) => {
    event.preventDefault();
    setPaneMenu({ x: event.clientX, y: event.clientY });
  }, [setPaneMenu]);

  // 手动连线 + 关系判定 + 边操作（onConnect/onConnectEnd/删改边 + pendingEdge/editRelEdgeId）见 useConnectLogic
  const {
    onConnect, onConnectEnd,
    handleDeleteEdge, handleSaveEdgeLabel, handleEditRelSelect,
    pendingEdge, editRelEdgeId, setEditRelEdgeId,
  } = useConnectLogic({ scope, anchor, nodeById, clusterById, createNodeAt, setSelectedCard });


  // BEV-333 公民统一：旧「框选成簇」（BEV-153/BEV-178，只作用于游离节点）已随游离节点退役拆除；
  // 框选按新模型（合并单卡簇）另行实施。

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

  // 白屏防线（一期同型事故）：RF 全靠 transform 定位，.react-flow 各层与画布的祖先布局容器
  // 永远不该有原生滚动；聚焦/选区会让浏览器悄悄滚动 overflow:hidden 容器（无任何 JS 报错）
  // → 内容整体滚出可视区=「画布空白」。document 捕获阶段监听：
  // ① RF 自身各层滚动 → 归零；② wrapper 的祖先容器滚动 → 归零；③ 页面级滚动 → 归零。
  // 卡片内部 / 聊天面板等合法滚动区（既非 RF 层也非画布祖先）不受影响。
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const RF_LAYERS = ['react-flow', 'react-flow__renderer', 'react-flow__pane', 'react-flow__viewport'];
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof Document) {
        if (window.scrollX !== 0 || window.scrollY !== 0) {
          console.error('[白屏排查] 页面级滚动被归零', window.scrollX, window.scrollY);
          window.scrollTo(0, 0);
        }
        return;
      }
      if (!(t instanceof HTMLElement)) return;
      const isRfLayer = RF_LAYERS.some(c => t.classList.contains(c));
      const isCanvasAncestor = t.contains(el);
      if ((isRfLayer || isCanvasAncestor) && (t.scrollLeft !== 0 || t.scrollTop !== 0)) {
        console.error('[白屏排查] 容器滚动被归零', t.tagName, t.className, t.scrollLeft, t.scrollTop);
        t.scrollLeft = 0;
        t.scrollTop = 0;
      }
    };
    document.addEventListener('scroll', onScroll, { capture: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, []);

  // Esc 逐级退出（关闭一致性）：一次 Esc 只退一级——拖动→浮层（右键菜单/改关系/边信息卡）→ 节点/簇选中。
  // 删簇确认 Dialog 开着时让 Radix 自己处理（防连退）；主题下拉/大纲浮层在 capture 阶段 preventDefault 自行消费。
  // BEV-333：拖动由 useCardDrag hook 内的 keydown capture 监听器自行处理，这里只需防御重复取消
  const handleEscape = useCallback(() => {
    if (pendingDeleteId) return;
    if (dragInfo.dragging) return; // 拖动中让 useCardDrag 的 keydown 处理
    if (shortcutsOpen) { setShortcutsOpen(false); return; }
    if (paneMenu) { setPaneMenu(null); return; }
    if (editRelEdgeId) { setEditRelEdgeId(null); return; }
    if (selectedCard) { setSelectedCard(null); return; }
    if (selectedNodeId || selectedClusterId) {
      setSelectedNodeId(null);
      setSelectedClusterId(null);
    }
    // setEditRelEdgeId 穿 hook 边界（useConnectLogic 的稳定 setter），按目录约定显式列入依赖
  }, [pendingDeleteId, dragInfo.dragging, shortcutsOpen, paneMenu, setPaneMenu, editRelEdgeId, setEditRelEdgeId, selectedCard, selectedNodeId, selectedClusterId]);

  // 画布键盘快捷键（删簇 / 删节点 / Esc 逐级退出）见 useCanvasKeyboard
  useCanvasKeyboard({
    selectedClusterId, requestDeleteCluster,
    selectedNodeId, handleDeleteNode,
    handleEscape,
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
    clusters, clusterById, clusterForest,
    selectedClusterId, setSelectedClusterId,
  });
  // 大纲 2.0 批次二：内容卡里的材料（读 + 改积木 / 加 / 删），材料的唯一正式呈现
  const {
    materials: detailMaterials, handleSaveMaterial, handleAddMaterial, handleDeleteMaterial,
  } = useDetailMaterials(detailClusterId, bumpMaterialsVersion);
  // BEV-274 群岛模式布局（clustersByIsland/装箱/pin/落位/整理）见 useIslandLayout
  const {
    islandLayout, topCountByIsland, cardCountByIsland, totalClusterCountByIsland, islandById,
    handleSaveIslandTitle, handleTogglePin, handleDeleteEmptyIsland, handleRegroup, handleDisband, regrouping,
    handleArrange, arranging,
  } = useIslandLayout({
    clusterById, foldedNodes, inFocus, islandMode,
    outlineMode: scope.kind === 'project', materialsByCluster, relationCountByCluster,
  });

  // 生成文章：产出物叠加层（虚线范围框 → 连线 → 产出物节点）。显示条件与右上工具行同进同退，
  // 且只在研究主题镜头出现——单书画布没有大纲，也就没有产出物。
  const handleOpenArticle = useCallback((articleId: string) => setOpenArticleId(articleId), []);
  // 删除不做二次确认：删的是产出物，重新生成一遍就有；正在写的那篇也照删（写作随之停止）
  const handleDeleteArticle = useCallback((articleId: string) => {
    setOpenArticleId(id => (id === articleId ? null : id));
    void removeArticle(articleId);
  }, [removeArticle]);
  const articleOverlay = useMemo(() => {
    const visible = islandMode && !inFocus && !curateMode && !detailClusterId && scope.kind === 'project';
    if (!visible) return { nodes: [] as Node[], edges: [] as Edge[] };
    const built = buildArticleOverlay(articles, islandLayout?.islands ?? []);
    // 点击回调经 data 传入（同 CanvasNode 的 onXxx 惯例）；装配函数保持纯，不吃回调
    return {
      nodes: built.nodes.map(n => (n.type === 'articleNode'
        ? { ...n, data: { ...n.data, onOpen: handleOpenArticle, onDelete: handleDeleteArticle } }
        : n)),
      edges: built.edges,
    };
  }, [islandMode, inFocus, curateMode, detailClusterId, scope.kind, articles, islandLayout, handleOpenArticle, handleDeleteArticle]);

  // BEV-333：卡片拖动落子回调——toast 文案按落点意图区分（排序≠归属，不能都说「移到 X 下」）
  const onApplyCardDrop = useCallback(async (plan: DropPlan, srcClusterId: string, dropTarget: DropTarget) => {
    // 弹出成独立岛（拖出岛盒子）：走独立 action + 8s 可撤销，不经通用落子执行器
    if (dropTarget.kind === 'eject' && plan.ejectToNewIsland) {
      const cluster = clusterById.get(srcClusterId);
      const clusterTitle = cluster?.title || '（未命名）';
      const { x, y } = plan.ejectToNewIsland;
      const result = await ejectClusterToNewIsland(srcClusterId, { x, y });
      if (!result) return;
      if (result.error) {
        showCanvasNotice(`移出失败: ${result.error.message}`, { tone: 'error' });
        return;
      }
      showCanvasNotice(`已把「${clusterTitle}」移出分组`, {
        action: {
          label: '撤销',
          onClick: async () => {
            try {
              const undoResult = await undoEject(result.snapshot);
              if (undoResult.skipped) {
                showCanvasNotice('无法撤销：节点已变更', { tone: 'error' });
              } else {
                showCanvasNotice(`已把「${clusterTitle}」移回分组`);
              }
            } catch (e) {
              showCanvasNotice(`撤销失败: ${e instanceof Error ? e.message : String(e)}`, { tone: 'error' });
            }
          },
        },
      });
      return;
    }

    const result = await applyCardDrop(plan, srcClusterId);
    if (!result) return;
    if (dropTarget.kind === 'child') {
      const target = clusterById.get(dropTarget.targetClusterId);
      showCanvasNotice(`已成为「${target?.title || '目标'}」的子级`);
    } else if (dropTarget.kind === 'insert') {
      const target = clusterById.get(dropTarget.targetClusterId);
      showCanvasNotice(`已排到「${target?.title || '目标'}」${dropTarget.position === 'before' ? '之前' : '之后'}`);
    } else if (dropTarget.kind === 'promote') {
      const island = islandById.get(dropTarget.targetIslandId);
      showCanvasNotice(island?.title ? `已提为「${island.title}」的顶层` : '已提为顶层');
    }
    // blank 类型（游离卡移动）无提示
  }, [applyCardDrop, ejectClusterToNewIsland, undoEject, clusterById, islandById, showCanvasNotice]);

  // BEV-333 框选 PR1：一次性框选（按钮/Shift 起框 → 圈选判定 → 跟手菜单 → 成簇）
  const boxSelect = useBoxSelect({
    wrapperElement,
    enabled: islandMode && !inFocus && !curateMode,
    islandLayout, totalClusterCountByIsland, cardCountByIsland,
    setAutoEditIslandId,
  });

  // BEV-333：卡片拖动状态机 + 幽灵徽章
  const { beginPress: beginCardDrag } = useCardDrag({
    islandLayout,
    onApplyDrop: onApplyCardDrop,
    setDragInfo,
  });

  const onCardDragPointerDown = useCallback((clusterId: string, isSoloIsland: boolean, islandId: string | undefined, e: React.PointerEvent) => {
    beginCardDrag(clusterId, isSoloIsland, islandId, e);
  }, [beginCardDrag]);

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
  const rfBaseNodes = useCanvasNodes({
    foldedNodes, metaByPrimary, clusterBoxes, clusterById,
    islandLayout, topCountByIsland, cardCountByIsland, totalClusterCountByIsland, islandById,
    focusLayout, focusClusterId, inFocus, islandMode, curateMode, scope, onReadSource,
    selectedClusterId, selectedNodeId, highlightClusterId, lineageIds, recentClusterId,
    dismissedNewId, autoFocusNodeId, autoEditClusterId, expandedIds, setSelectedNodeId,
    sourceColor, dimOpacity,
    handleSaveIslandTitle, handleTogglePin, handleDisband, handleDeleteEmptyIsland, autoEditIslandId, handleToggleCardExpand, handleOpenDetail, handleCardReadOrigin,
    handleAskFollowup, handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle,
    handleAddSection, handleAddFirstNode, handleDeleteNodeById, requestDeleteCluster, handleDeleteNodeRow, handleSaveClusterTitle, handleExitFocus,
    handleToggleExpand, handleJumpToSource, handleReadOrigin, handleSaveNodeInline, handleEnsureExpanded,
    materialsByCluster,
    relationCountByCluster,
    onCardDragPointerDown,
    dragSrcSubtreeIds: dragInfo.dragSrcSubtreeIds,
    droptargetClusterId: dragInfo.droptargetClusterId,
    droptargetIslandId: dragInfo.droptargetIslandId,
    boxSelectedIslandIds: boxSelect.result?.islandIds ?? boxSelect.previewIslandIds,
  });

  // 写作卡片 → RF 节点。data 里只放 cardId 与删除入口：正文与标题的事实源在卡片自己的
  // 编辑器里（见 WritingCardNode），塞进 data 会让每次防抖落库都把内容灌回编辑器、光标跳回开头。
  const handleRequestDeleteCard = useCallback((cardId: string) => setPendingDeleteCardId(cardId), []);
  // 位置没变就复用上一轮的节点对象（同 useCanvasNodes 的 decorCacheRef 手法）：打字每 800ms
  // 落一次库，cards 数组随之换身份——不缓存的话每次都造出新节点对象，xyflow 会清掉全画布的
  // 测量值反复重测，卡片自己也会跟着白重渲一遍。
  const cardNodeCacheRef = useRef(new Map<string, Node>());
  const cardNodes = useMemo<Node[]>(() => {
    const next = new Map<string, Node>();
    const list = cards.map(card => {
      const hit = cardNodeCacheRef.current.get(card.id);
      if (hit && hit.position.x === card.x && hit.position.y === card.y) {
        next.set(card.id, hit);
        return hit;
      }
      const node: Node = {
        id: `card:${card.id}`,
        type: 'writingCard',
        position: { x: card.x, y: card.y },
        data: { cardId: card.id, onRequestDelete: handleRequestDeleteCard },
        // 卡片是自成一体的写作区：不参与 RF 选中（选中态由自己的编辑态描边表达）、不接连线
        selectable: false,
        connectable: false,
        style: { width: WRITING_CARD_WIDTH, height: WRITING_CARD_HEIGHT },
        // 白屏防线同 useCanvasNodes 的 withInitialDims：卡片尺寸固定，直接给准值
        initialWidth: WRITING_CARD_WIDTH,
        initialHeight: WRITING_CARD_HEIGHT,
        // 手动分层（见 zIndexMode="manual"）：簇底(0) < 连线(1) < 节点卡(2) < 写作卡(3) < 展开卡(1000)
        zIndex: 3,
      };
      next.set(card.id, node);
      return node;
    });
    cardNodeCacheRef.current = next;
    return list;
  }, [cards, handleRequestDeleteCard]);

  // 加法式合并：卡片拼在既有节点之后，旧的三种渲染模式一行没动。放进 liveNodes 同步链
  // （而不是像产出物叠加层那样直接拼到最终数组）是因为卡片要能拖——受控模式下不进这条链的
  // 节点，每帧的 position change 会被 xyflow 静默丢弃。
  const rfNodes = useMemo<Node[]>(
    () => (cardNodes.length > 0 ? [...rfBaseNodes, ...cardNodes] : rfBaseNodes),
    [rfBaseNodes, cardNodes],
  );

  // 拖动跟手（受控模式必须接 onNodesChange，否则每帧 position change 被 xyflow 静默丢弃，
  // 直到松手落库、rfNodes 重建后才一次性补 300ms 缓动飘过去——详见
  // docs/画布拖岛滞后-根因与跟手修复.md）：本地节点态 liveNodes 是 ReactFlow 的受控源，
  // rfNodes 变化经下方 effect 同步；拖动进行中（draggingRef）暂缓同步，防止拖动划过节点触发
  // 血缘高亮重渲染 → rfNodes 换身份 → 把正被拖的岛弹回原位。
  const [liveNodes, setLiveNodes] = useState<Node[]>(() => rfNodes);
  const draggingRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const rfNodesRef = useRef(rfNodes);
  rfNodesRef.current = rfNodes;

  useEffect(() => {
    if (draggingRef.current) { pendingSyncRef.current = true; return; }
    setLiveNodes(rfNodes);
  }, [rfNodes]);

  const onNodesChange: OnNodesChange = useCallback(changes => {
    setLiveNodes(nds => applyNodeChanges(expandIslandDragChanges(changes, nds), nds));
  }, []);

  // BEV-333 白屏根修·看门狗：节点存在却迟迟未完成尺寸测量（测量通知丢失，真机复现过
  // ResizeObserver loop 报错同帧全员卡隐身）→ 500ms 后用官方 API 强制补测一轮自愈。
  // initialWidth 兜底（useCanvasNodes）已保证此期间节点可见，看门狗只负责把内部测量值修回来，
  // 使连线锚点/fitView 恢复精确。正常渲染下 nodesInitialized 一帧内翻真，定时器随即取消，零成本。
  const nodesInitialized = useNodesInitialized();
  const updateNodeInternals = useUpdateNodeInternals();
  const rfStoreApi = useStoreApi();
  useEffect(() => {
    if (nodesInitialized || rfNodes.length === 0) return;
    const t = setTimeout(() => {
      // nodesInitialized 是陈旧标志，只能当「值得核查」的信号，不能当停滞证据：
      // 受控模式下它仅在 setNodes（adoptUserNodes）时重算，而本组件每轮重建节点对象都会
      // 清掉内部 measured → 标志被定格为 false；随后 RO 完成测量只写回 nodeLookup、
      // 不回写该标志（xyflow 设计如此）。据此以 nodeLookup 实况裁决：
      // 全部已测 → 假警报，静默退出（此前无差别强制补测 21 节点正是 RO loop 报错噪音的来源）；
      // 真有未测量节点 → 分型告警 + 只对停滞节点定向补测：
      //  dom=0x0：节点渲染出零尺寸，updateNodeInternals 也救不回（doUpdate 要求宽高非 0），需修该节点组件；
      //  dom=缺DOM：节点没挂进 DOM（不该发生，指向渲染/裁剪问题）；
      //  dom=正常尺寸：RO 通知丢失（WebKit loop 报错同帧），定向补测可修复。
      const { nodeLookup } = rfStoreApi.getState();
      const stuckIds: string[] = [];
      const stuckDesc: string[] = [];
      for (const [id, n] of nodeLookup) {
        if (n.measured?.width != null && n.measured?.height != null) continue;
        const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`) as HTMLElement | null;
        stuckIds.push(id);
        stuckDesc.push(`${id}[${n.type}] dom=${el ? `${el.offsetWidth}x${el.offsetHeight}` : '缺DOM'}`);
      }
      if (stuckIds.length === 0) return;
      console.error(
        '[画布自愈] 节点测量停滞，定向补测',
        `总数=${rfNodes.length} 未测量=${stuckIds.length}`,
        stuckDesc.slice(0, 8).join(' | ') + (stuckDesc.length > 8 ? ` …等${stuckDesc.length}个` : ''),
      );
      updateNodeInternals(stuckIds);
    }, 500);
    return () => clearTimeout(t);
  }, [nodesInitialized, rfNodes, updateNodeInternals, rfStoreApi]);

  // 数据 → RF 边 + 锚点解析 + 翻边（nodeCenterById/resolveHandles/rfEdges/flipEdgeAnchors）见 useCanvasEdges
  const { rfEdges, flipEdgeAnchors } = useCanvasEdges({
    foldedNodes, clusterBoxes, nodeById, primaryByMember,
    isTreeScope, inFocus, focusLayout, focusClusterId,
    islandMode, islandLayout, outlineMode: scope.kind === 'project', pendingEdge, lineageIds,
  });

  // 产出物叠加层并进最终交给 RF 的两个数组：叠加层不参与拖拽/受控同步（不可拖、不可选），
  // 直接在末尾拼一份即可，不必混进 liveNodes 的同步链路。
  const nodesForFlow = useMemo(
    () => (articleOverlay.nodes.length > 0 ? [...liveNodes, ...articleOverlay.nodes] : liveNodes),
    [liveNodes, articleOverlay.nodes],
  );
  const edgesForFlow = useMemo(
    () => (articleOverlay.edges.length > 0 ? [...rfEdges, ...articleOverlay.edges] : rfEdges),
    [rfEdges, articleOverlay.edges],
  );

  // 排列后补翻边：排列不走拖拽路径（onNodeDragStop → flipEdgeAnchors），带显式锚点的手动边
  // 可能背面绕线。等两帧 rAF 让 RF 应用新位置量测后，对显式锚点边的端点补一次翻正——
  // 判定只翻「贴在正背面」的锚点，幂等无害；空锚点边每帧自动贴边，无需处理。
  const handleArrangeWithFlip = useCallback(async (): Promise<boolean> => {
    const ok = await handleArrange();
    if (!ok) return false;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const seen = new Set<string>();
      for (const e of edges) {
        if (e.sourceHandle == null && e.targetHandle == null) continue;
        if (seen.has(e.sourceNodeId)) continue;
        seen.add(e.sourceNodeId);
        flipEdgeAnchors(e.sourceNodeId);
      }
    }));
    return true;
  }, [handleArrange, edges, flipEdgeAnchors]);

  // 镜头自适应 + 拖拽落库（onNodeDragStop + 首帧 fitView + 可读聚焦 + 面板改宽补偿）见 useCanvasViewport
  const { onNodeDragStop } = useCanvasViewport({
    wrapperRef, pendingFocusRef, didInitialFitRef,
    rfNodeCount: rfNodes.length, readingPanelWidth,
    highlightClusterId, setHighlightClusterId,
    clusterBoxes, islandLayout, flipEdgeAnchors,
  });

  // 拖动期间关闭节点位移过渡：拖岛/簇时成员卡与站点由 RF 每帧重算位置但身上没有 .dragging，
  // 每帧都吃 300ms 缓动 → 内容追手滞后。拖动进行中给容器挂 canvas-dragging 标记类，
  // CSS 全局关过渡（.canvas-dragging .react-flow__node { transition: none; }），跟手优先。
  const handleNodeDragStart: OnNodeDrag = useCallback((_e, _node, _nodes) => {
    wrapperRef.current?.classList.add('canvas-dragging');
    draggingRef.current = true;
  }, []);

  const handleNodeDragStopWrapped: OnNodeDrag = useCallback((_e, node, nodes) => {
    wrapperRef.current?.classList.remove('canvas-dragging');
    draggingRef.current = false;
    // 写作卡片走自己的落库（独立 store），不进簇/岛那条 onNodeDragStop 路径
    if (node.type === 'writingCard') {
      void moveCard(node.id.slice('card:'.length), node.position.x, node.position.y);
      if (pendingSyncRef.current) {
        pendingSyncRef.current = false;
        setLiveNodes(rfNodesRef.current);
      }
      return;
    }
    onNodeDragStop(_e, node, nodes);
    // 正常路径松手落库 → store 更新 → rfNodes 重建 → 上面的同步 effect 接管；这里兜底防漏同步。
    if (pendingSyncRef.current) {
      pendingSyncRef.current = false;
      setLiveNodes(rfNodesRef.current);
    }
  }, [onNodeDragStop, moveCard]);

  // 双击画布空白 = 在落点新建一张写作卡（zoomOnDoubleClick 早已关掉，双击手势本就空着）。
  // 捕获阶段 + 只认 pane 本体：卡片/节点内的双击（改标题等）目标不是 pane，天然不受影响。
  const handleDoubleClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (curateMode) return;
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains('react-flow__pane')) return;
    const pos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    void addCardAt(scope, pos.x, pos.y);
  }, [curateMode, screenToFlowPosition, addCardAt, scope]);

  // 删卡二次确认（同删簇口径：卡里可能写了不少字，误删不可撤销）
  const handleConfirmDeleteCard = useCallback(() => {
    const id = pendingDeleteCardId;
    setPendingDeleteCardId(null);
    if (id) void removeCard(id);
  }, [pendingDeleteCardId, removeCard]);

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

  // 空画布：主 CTA 直接打开右侧研究助手（把路铺到底——原文案指向的 Agent 面板可能是收起的，
  // 用户照提示看过去是空的）；手动建节点降为次入口。框选加入态例外：即使空也进画布渲染，让「跳过这本」可用。
  // 有写作卡就不是空画布：卡片是画布上的一等公民，只有一张卡也得进真画布渲染（否则双击建的卡看不见）
  if (clusters.length === 0 && nodes.length === 0 && cards.length === 0 && !loading && !curateMode) {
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
            {/* 空画布上没有可双击的空白（这一屏不渲染 React Flow），写作卡片得另给一个入口 */}
            <button
              type="button"
              onClick={() => { void addCardAt(scope, 0, 0); }}
              className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              或直接写一张卡片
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
    <div ref={bindWrapperRef} className="relative w-full h-full" onDoubleClickCapture={handleDoubleClickCapture}>
      {/* 详情页（覆盖画布区）——进出进回归（2026-07-07 产品拍板）：就地展开经真机验证不适合文档级内容、
          浮动阅读面板方案亦被否，阅读收敛回本页。入口：卡头 chevron / 子簇胶囊 / 大纲点击 → setDetailClusterId。 */}
      {detailClusterId && detailView && (
        <SubtopicDetailPanel
          root={detailView.root}
          currentId={detailClusterId}
          clusterById={clusterById}
          materials={detailMaterials}
          // 主题镜头由左栏「大纲」承载子树导航；单书镜头无大纲 → 面板自渲子树兜底
          showTree={scope.kind !== 'project'}
          collapsedIds={detailCollapsedIds}
          onToggleCollapse={handleDetailToggleCollapse}
          onCollapseAll={() => setDetailCollapsedIds(collapseAllExceptPath(detailView.root, detailClusterId))}
          onNavigate={handleDetailNavigate}
          onClose={handleDetailClose}
          // 页内编辑：材料卡卡头双击改名；策展模式只读
          onSaveClusterTitle={curateMode ? undefined : handleSaveClusterTitle}
          // 材料区：改积木 = 改这条材料（来源转用户痕迹）、加块 = 新增材料；策展模式只读
          onSaveMaterial={curateMode ? undefined : handleSaveMaterial}
          onAddMaterial={curateMode ? undefined : handleAddMaterial}
          onDeleteMaterial={curateMode ? undefined : handleDeleteMaterial}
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
      <CanvasErrorBoundary label="inner">
        <ReactFlow
          nodes={nodesForFlow}
          edges={edgesForFlow}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStart={curateMode ? undefined : handleNodeDragStart}
          onNodeDragStop={curateMode ? undefined : handleNodeDragStopWrapped}
          onNodeClick={curateMode ? undefined : handleNodeClick}
          onNodeMouseEnter={curateMode ? undefined : handleNodeMouseEnter}
          onNodeMouseLeave={curateMode ? undefined : handleNodeMouseLeave}
          onEdgeClick={curateMode ? undefined : handleEdgeClick}
          onPaneClick={curateMode ? undefined : handlePaneClick}
          onPaneContextMenu={curateMode ? undefined : handlePaneContextMenu}
          onConnect={curateMode ? undefined : onConnect}
          onConnectEnd={curateMode ? undefined : onConnectEnd}
          onSelectionChange={curateMode ? handleCurateSelectionChange : undefined}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          nodesConnectable={!curateMode}
          nodesDraggable={!curateMode}
          // BEV-213：四边任意方向连线——单把手即可收发，任一边连任一边（不强制 source→target）
          connectionMode={ConnectionMode.Loose}
          // 选中显示走自管 data.selected；开启 RF 选择仅为「框选成簇」读取（只有游离节点 selectable=true）
          elementsSelectable
          selectionMode={SelectionMode.Partial}
          // BEV-333 框选 PR1：Shift/按钮框选由 useBoxSelect 在 wrapper 捕获阶段自管，
          // 禁用 RF 原生 Shift 框选防两套并跑；策展加入态仍用 RF 框选（selectionOnDrag）。
          selectionKeyCode={null}
          selectionOnDrag={curateMode}
          // d3-zoom 使用 mousedown 驱动画布平移；框选按钮武装时从源头关闭左键平移。
          // Shift 临时框选由 useBoxSelect 的 mousedown capture 防线处理。
          panOnDrag={curateMode ? [1, 2] : (boxSelect.armed ? false : true)}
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
      </CanvasErrorBoundary>

      {/* 右上工具行：生成文章 + 组件库 + 框选（同一组显示条件，同进同退） */}
      {islandMode && !inFocus && !curateMode && !detailClusterId && (
        <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
          <ArticleDraftEntry />
          <ComponentLibraryEntry />
          <BoxSelectButton armed={boxSelect.armed} setArmed={boxSelect.setArmed} />
        </div>
      )}

      {/* 生成文章：产出物阅读面板（居中大模态），入口是画布上的产出物节点 */}
      {openArticleId && (
        <ArticleViewPanel
          articleId={openArticleId}
          open
          onOpenChange={o => { if (!o) setOpenArticleId(null); }}
        />
      )}

      {/* 画布交互重构 批1：删写作卡二次确认（卡里可能写了不少字，删了不可撤销） */}
      <Dialog open={pendingDeleteCardId !== null} onOpenChange={open => { if (!open) setPendingDeleteCardId(null); }}>
        <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
          <DialogHeader className="items-center gap-3 text-center">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <Trash2 className="h-[18px] w-[18px]" />
              </span>
              <DialogTitle className="text-base font-semibold">删除这张卡片？</DialogTitle>
            </div>
            <DialogDescription className="text-center leading-relaxed">
              卡片里写的内容会一起删掉，此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 flex justify-center gap-3">
            <Button variant="outline" size="lg" className="min-w-[96px] rounded-xl" onClick={() => setPendingDeleteCardId(null)}>
              取消
            </Button>
            <Button variant="destructive" size="lg" className="min-w-[96px] rounded-xl" onClick={handleConfirmDeleteCard}>
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* BEV-333 框选 PR1：选框 / 跟手菜单 */}
      <BoxSelectOverlay
        enabled={islandMode && !inFocus && !curateMode && !detailClusterId}
        armed={boxSelect.armed}
        marquee={boxSelect.marquee} result={boxSelect.result}
        clearResult={boxSelect.clearResult} confirmFormCluster={boxSelect.confirmFormCluster}
        confirmBatchDelete={boxSelect.confirmBatchDelete}
      />

      <CanvasOverlays
        zoomIn={zoomIn} zoomOut={zoomOut} fitView={fitView}
        handleRegroup={handleRegroup} regrouping={regrouping}
        allowSemanticRegroup={scope.kind !== 'project'}
        handleArrange={handleArrangeWithFlip} arranging={arranging}
        shortcutsOpen={shortcutsOpen} setShortcutsOpen={setShortcutsOpen}
        dedupRunning={dedupRunning}
        outlineAgentRunning={outlineAgentRunning}
        canvasNotice={canvasNotice} onDismissNotice={dismissCanvasNotice}
        curate={curate} curateCount={curateCount} curatePicks={curatePicks}
        paneMenu={paneMenu} setPaneMenu={setPaneMenu} wrapperRef={wrapperRef} handleCreateFromMenu={handleCreateFromMenu}
        handleCreateClusterFromMenu={handleCreateClusterFromMenu}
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
        dragging={dragInfo.dragging}
        dropTarget={dragInfo.dropTarget}
        ghostScreenPos={dragInfo.ghostScreenPos}
        dragSrcSubtreeCount={dragInfo.subtreeCount}
        dragSrcTitle={dragInfo.srcClusterId ? (clusterById.get(dragInfo.srcClusterId)?.title ?? '') : ''}
        insertLineScreen={dragInfo.insertLineScreen}
      />
    </div>
  );
}
