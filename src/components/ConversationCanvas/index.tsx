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
import { Button } from '@/components/ui/button';
import { Plus } from 'lucide-react';
import { type CanvasRFNode } from './CanvasNode';
import { type ConclusionCardData } from './ConclusionCardNode';
import { SubtopicDetailPanel, collapseAllExceptPath } from './SubtopicDetailPanel';
import {
  buildClusterForest, sourceKeyOf,
  cluNodeId, TREE_SIZE,
} from './canvasTree';
import { redirectEdgesToPrimary } from './canvasMergeView';
import { useBookStore } from '@/stores/bookStore';
import { type CanvasCardSelection } from './CanvasInfoCard';
import {
  computeClusterBox, estimateCollapsedSize, staggerPosition, computeAutoPlacement,
  CLUSTER_PADDING, facingSide, type ClusterBox,
} from './canvasLayout';
import { REL_LABEL_CN, getScopeTitle, type CanvasCluster, type CanvasNode, type CanvasScope, type RelationshipType } from '@/services/canvasService';
import { inferCrossClusterRelation } from '@/services/canvasRelationService';
import { NODE_TYPES, UNASSIGNED_ISLAND, reanchor } from './constants';
import type { ConversationCanvasProps, CuratePicks } from './types';
import { useCanvasData } from './hooks/useCanvasData';
import { useFocusCluster } from './hooks/useFocusCluster';
import { useCanvasKeyboard } from './hooks/useCanvasKeyboard';
import { useSourceNavigation } from './hooks/useSourceNavigation';
import { useDeleteCluster } from './hooks/useDeleteCluster';
import { useDetailPanel } from './hooks/useDetailPanel';
import { CanvasOverlays } from './CanvasOverlays';
import { useCardEditing } from './hooks/useCardEditing';
import { useIslandLayout } from './hooks/useIslandLayout';

function CanvasInner({ bookId, scope: scopeProp, curate, onReadSource, readingPanelWidth = 0, focusBookId = null }: ConversationCanvasProps) {
  const curateMode = !!curate;
  // BEV-190：内容节点显示书的作者/格式，从书架 store 解析（label 兜底书名）
  const allBooks = useBookStore(s => s.books);
  // 框选加入选中集（RF 原生多选 → 派生）。
  const [curatePicks, setCuratePicks] = useState<CuratePicks>({ nodeIds: [], clusterIds: [] });
  const clusters = useCanvasStore(s => s.clusters);
  const updateIslandPosition = useCanvasStore(s => s.updateIslandPosition);
  const assignClusterToIsland = useCanvasStore(s => s.assignClusterToIsland);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const pendingPlacementIds = useCanvasStore(s => s.pendingPlacementIds);
  const loading = useCanvasStore(s => s.loading);
  const loadScope = useCanvasStore(s => s.loadScope);
  const updateClusterPosition = useCanvasStore(s => s.updateClusterPosition);
  const setClusterExpanded = useCanvasStore(s => s.setClusterExpanded);
  const formCluster = useCanvasStore(s => s.formCluster);
  const updateNodePosition = useCanvasStore(s => s.updateNodePosition);
  const addEdge = useCanvasStore(s => s.addEdge);
  const removeEdge = useCanvasStore(s => s.removeEdge);
  const updateEdgeRelation = useCanvasStore(s => s.updateEdgeRelation);
  const updateEdgeHandles = useCanvasStore(s => s.updateEdgeHandles);
  const unmergeMember = useCanvasStore(s => s.unmergeMember);
  const setMergePrimary = useCanvasStore(s => s.setMergePrimary);
  const pendingFocus = useCanvasStore(s => s.pendingFocusClusterId);
  const consumeFocus = useCanvasStore(s => s.consumeFocus);
  // BEV-174：刚提炼落地的新簇 id（持续「新」标 + 虚线发光框，由 store 在用户编辑/撤销/切书时清）
  const recentClusterId = useCanvasStore(s => s.recentClusterId);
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

  // BEV-295：子话题详情面板见 useDetailPanel（因 detailView 依赖 clusterForest/foldedNodes/源导航回调，在其后调用）。

  // BEV-260 钻入式聚焦（focusClusterId / inFocus / handleExitFocus / focusLayout）见 useFocusCluster，
  // 因 focusLayout 依赖 clusterBoxes，hook 在 clusterBoxes 之后调用。
  // BEV-295：群岛是唯一布局（旧四向树已删）。islandMode 恒真，保留常量供岛渲染分支沿用。
  const islandMode = true;

  const wrapperRef = useRef<HTMLDivElement>(null);
  // 给 length 全局 fitView 与 ResizeObserver 守卫用：聚焦进行中不抢镜头
  const pendingFocusRef = useRef<string | null>(null);
  pendingFocusRef.current = pendingFocus;
  // BEV-211 翻书不晃：跟踪画布容器上次宽度 + 标记「阅读面板正在改宽」的窗口。
  // 面板改宽期间不做 fitView 重排，改为按容器宽度变化量反向平移视口，把内容钉在固定右缘（Agent 侧）。
  const prevContainerWidthRef = useRef(0);
  const panelResizingRef = useRef(false);
  // 是否已对本书做过首帧自动适配——只在数据首次就绪时 fit 一次，之后用户建点/编辑不再抢镜头
  const didInitialFitRef = useRef(false);

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖 ChatPanel 已 load
  useEffect(() => {
    didInitialFitRef.current = false; // 换范围重置：新数据就绪后再自动适配一次
    loadScope(scope);
  }, [scope, loadScope]);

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


  // 溯源/看原文/追问回调（handleJumpToSource / handleAskFollowup / handleReadOrigin / handleCardReadOrigin）见 useSourceNavigation
  const { handleJumpToSource, handleAskFollowup, handleReadOrigin, handleCardReadOrigin } =
    useSourceNavigation({ nodeById, clusterById, onReadSource });

  // 结论卡/节点编辑落库 + 新建（编辑保存 / createNodeAt / 卡内保存 / 删节点 / 改簇名）见 useCardEditing
  const {
    handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection,
    createNodeAt, handleAddNode, handleCreateFromMenu,
    handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle,
  } = useCardEditing({
    anchor, wrapperRef, paneMenu, setPaneMenu,
    setSelectedNodeId, setSelectedClusterId, setSelectedCard, setAutoFocusNodeId, setExpandedIds,
  });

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

  // 画布键盘快捷键（删簇 / 删节点 / Enter 成簇）见 useCanvasKeyboard
  useCanvasKeyboard({
    selectedClusterId, requestDeleteCluster,
    selectedNodeId, handleDeleteNode,
    selectedFreeIds, handleFormCluster,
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

  // BEV-295 子话题详情面板（状态 + detailView + escape/activeCluster effect）见 useDetailPanel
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
    islandLayout, topCountByIsland, islandById,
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
  }, [clusters, nodes, foldedNodes, metaByPrimary, unmergeMember, setMergePrimary, clusterBoxes, selectedClusterId, selectedNodeId, selectedFreeIds, highlightClusterId, recentClusterId, dismissedNewId, expandedIds, handleCardReadOrigin, handleToggleCardExpand, handleOpenDetail, handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection, autoFocusNodeId, autoEditClusterId, curateMode, scope.kind, onReadSource, allBooks, handleToggleExpand, handleJumpToSource, handleAskFollowup, handleReadOrigin, handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle, isTreeScope, clusterForest, sourceColor, dimOpacity, scopeTitle, clusterById, inFocus, focusLayout, focusClusterId, handleExitFocus, requestDeleteCluster, islandMode, islandLayout, topCountByIsland, handleSaveIslandTitle, islandById, handleTogglePin, pendingPlacementIds]);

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
  }, [edges, pendingEdge, primaryByMember, resolveHandles, isTreeScope, inFocus, focusLayout, focusClusterId, nodeById, islandMode, islandLayout]);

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
          // 主题镜头由左栏「大纲」承载子树导航；单书镜头无大纲 → 面板自渲子树兜底
          showTree={scope.kind !== 'project'}
          collapsedIds={detailCollapsedIds}
          onToggleCollapse={handleDetailToggleCollapse}
          onCollapseAll={() => setDetailCollapsedIds(collapseAllExceptPath(detailView.root, detailClusterId))}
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

      <CanvasOverlays
        zoomIn={zoomIn} zoomOut={zoomOut} fitView={fitView}
        curateMode={curateMode} boxSelectMode={boxSelectMode} setBoxSelectMode={setBoxSelectMode}
        handleRegroup={handleRegroup} regrouping={regrouping}
        dedupRunning={dedupRunning}
        curate={curate} curateCount={curateCount} curatePicks={curatePicks}
        paneMenu={paneMenu} wrapperRef={wrapperRef} handleCreateFromMenu={handleCreateFromMenu}
        selectedCard={selectedCard} clusters={clusters} nodes={nodes} edges={edges}
        setSelectedCard={setSelectedCard} handleDeleteEdge={handleDeleteEdge}
        setEditRelEdgeId={setEditRelEdgeId} handleSaveEdgeLabel={handleSaveEdgeLabel}
        fallbackConn={fallbackConn} handleFallbackSelect={handleFallbackSelect} setFallbackConn={setFallbackConn}
        editRelEdgeId={editRelEdgeId} handleEditRelSelect={handleEditRelSelect}
        pendingDeleteId={pendingDeleteId} setPendingDeleteId={setPendingDeleteId}
        pendingNodeCount={pendingNodeCount} pendingCluster={pendingCluster}
        pendingDeleteImpact={pendingDeleteImpact} setPendingDeleteImpact={setPendingDeleteImpact}
        deleteError={deleteError} setDeleteError={setDeleteError}
        dontAskAgain={dontAskAgain} setDontAskAgain={setDontAskAgain}
        handleConfirmDelete={handleConfirmDelete}
      />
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
