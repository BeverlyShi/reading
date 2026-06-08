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
 * S1：只读渲染 + pan/zoom + <Controls /> + 空状态。
 * S2（本次）：
 * - 拖整簇 / 拖单节点 → onNodeDragStop 落库（位置往返一致：group 位置吸收 padding
 *   偏移，子节点存原始相对坐标，落库时用同一 offset 反算，避免重开漂移）
 * - 新簇自动竖向摆放（落库 + position_locked）
 * - 删整簇（hover 删除入口 → dialog 二次确认 → 连带删节点与相关边）
 * 不做：节点/边卡片、全屏、面板改宽自适应（S3）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Controls,
  MarkerType,
  useReactFlow,
  type Node,
  type Edge,
  type NodeTypes,
  type NodeMouseHandler,
  type EdgeMouseHandler,
  type OnNodeDrag,
  type OnConnect,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { toast } from 'sonner';

import { useCanvasStore } from '@/stores/canvasStore';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Trash2 } from 'lucide-react';
import { CanvasNodeComp, type CanvasRFNode } from './CanvasNode';
import { ClusterGroupNodeComp } from './ClusterGroupNode';
import { CanvasInfoCard, type CanvasCardSelection } from './CanvasInfoCard';
import { RelationPicker } from './RelationPicker';
import {
  computeClusterBox, staggerPosition, computeAutoPlacement, type ClusterBox,
} from './canvasLayout';
import { REL_LABEL_CN, type CanvasCluster, type CanvasNode, type RelationshipType } from '@/services/canvasService';
import { inferCrossClusterRelation } from '@/services/canvasRelationService';
import { getCanvasSkipDeleteConfirm, saveCanvasSkipDeleteConfirm } from '@/services/bookService';

const NODE_TYPES: NodeTypes = {
  clusterGroup: ClusterGroupNodeComp as NodeTypes[string],
  canvasNode: CanvasNodeComp as NodeTypes[string],
};

interface ConversationCanvasProps {
  bookId: string;
}

function CanvasInner({ bookId }: ConversationCanvasProps) {
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const loading = useCanvasStore(s => s.loading);
  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const updateClusterPosition = useCanvasStore(s => s.updateClusterPosition);
  const updateNodePosition = useCanvasStore(s => s.updateNodePosition);
  const removeCluster = useCanvasStore(s => s.removeCluster);
  const addEdge = useCanvasStore(s => s.addEdge);
  const removeEdge = useCanvasStore(s => s.removeEdge);
  const updateEdgeRelation = useCanvasStore(s => s.updateEdgeRelation);
  const pendingFocus = useCanvasStore(s => s.pendingFocusClusterId);
  const consumeFocus = useCanvasStore(s => s.consumeFocus);
  const requestScrollToMessage = useCanvasStore(s => s.requestScrollToMessage);
  const requestFollowup = useCanvasStore(s => s.requestFollowup);
  const { fitView } = useReactFlow();

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // BEV-144：删除簇「以后不再提示」——弹窗内勾选态 + 已持久化的全局跳过偏好
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [skipDeleteConfirm, setSkipDeleteConfirm] = useState(false);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  // 卡片选中态：与簇删除选中态（selectedClusterId）相互独立，不混用
  const [selectedCard, setSelectedCard] = useState<CanvasCardSelection | null>(null);
  // 新簇加入后的短暂高亮（S3b）
  const [highlightClusterId, setHighlightClusterId] = useState<string | null>(null);
  // C3：连线分析中的临时边（dashed「分析中…」），落定/取消后清除
  const [pendingEdge, setPendingEdge] = useState<{ source: string; target: string } | null>(null);
  // C3：检索无证据 / AI 判无关系时的手动关系回退（携带用户拖拽的两端 node_id）
  const [fallbackConn, setFallbackConn] = useState<{ source: string; target: string } | null>(null);
  // BEV-154：点选已有边「改关系」时，正在编辑的边 id（打开 RelationPicker）
  const [editRelEdgeId, setEditRelEdgeId] = useState<string | null>(null);
  // S3：展开的富节点 id 集合（纯前端视图态、不落库；支持多开，展开浮起不参与布局位移）
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const wrapperRef = useRef<HTMLDivElement>(null);
  // 给 length 全局 fitView 与 ResizeObserver 守卫用：聚焦进行中不抢镜头
  const pendingFocusRef = useRef<string | null>(null);
  pendingFocusRef.current = pendingFocus;
  // 跳过偏好同步进 ref：让 requestDeleteCluster 身份稳定，不随偏好变动重建（否则 rfNodes 里的删除回调会变陈旧）
  const skipDeleteConfirmRef = useRef(false);
  skipDeleteConfirmRef.current = skipDeleteConfirm;

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖 ChatPanel 已 load
  useEffect(() => {
    loadCanvas(bookId);
  }, [bookId, loadCanvas]);

  // BEV-144：载入「以后不再提示」偏好——勾选过则后续删除簇直接执行
  useEffect(() => {
    getCanvasSkipDeleteConfirm().then(setSkipDeleteConfirm).catch(() => {});
  }, []);

  // 删除簇统一入口：勾选过「不再提示」→ 直接删（失败用 toast 兜底，无弹窗承载错误）；否则走二次确认弹窗
  const requestDeleteCluster = useCallback((id: string) => {
    if (skipDeleteConfirmRef.current) {
      removeCluster(id)
        .then(() => setSelectedClusterId(prev => (prev === id ? null : prev)))
        .catch(err => {
          console.error('[canvas] 删除图块失败:', err);
          toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
        });
    } else {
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

  // S3：展开/收起富节点（多开；纯前端 state，不落库、不触发整图重排——浮起语义）
  const handleToggleExpand = useCallback((nodeId: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
      return next;
    });
  }, []);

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

  // 选中态完全由本组件 state 驱动（不用 RF 内部选中，否则受控 nodes 重渲染会把它冲掉）
  // 点击对象分流：富节点 → 展开（卡片内 header 处理，此处不响应）；旧节点 → 节点卡片；
  // 簇背景 → 选中簇（删整簇）；各态互斥清空对方（决策 E）。
  const handleNodeClick: NodeMouseHandler = useCallback((_e, node) => {
    if (node.type === 'clusterGroup') {
      setSelectedClusterId(node.id);
      setSelectedCard(null);
    } else if (node.type === 'canvasNode') {
      if (nodeById.get(node.id)?.detail) return; // 富节点点击=展开，不弹信息卡片
      setSelectedCard({ kind: 'node', id: node.id });
      setSelectedClusterId(null);
    }
  }, [nodeById]);
  // 点击边 → 边卡片（清簇选中）
  const handleEdgeClick: EdgeMouseHandler = useCallback((_e, edge) => {
    setSelectedCard({ kind: 'edge', id: edge.id });
    setSelectedClusterId(null);
  }, []);
  // 点空白 → 关闭卡片 + 清簇选中
  const handlePaneClick = useCallback(() => {
    setSelectedClusterId(null);
    setSelectedCard(null);
  }, []);

  // ── 手动连线（C3 节点↔节点 RAG / BEV-154 簇连线朴素线 / 同簇可重连）───────────
  const onConnect: OnConnect = useCallback(async (conn) => {
    const { source, target } = conn;
    if (!source || !target || source === target) return;
    const sIsCluster = clusterById.has(source);
    const tIsCluster = clusterById.has(target);
    const sNode = nodeById.get(source);
    const tNode = nodeById.get(target);
    // 端点必须都能解析为「簇」或「节点」，否则忽略
    if ((!sIsCluster && !sNode) || (!tIsCluster && !tNode)) return;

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
          bookId,
          sourceNodeId: source,
          targetNodeId: target,
          sourceKind: sIsCluster ? 'cluster' : 'node',
          targetKind: tIsCluster ? 'cluster' : 'node',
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

    setPendingEdge({ source, target });
    try {
      const rel = await inferCrossClusterRelation(bookId, sNode.label, tNode.label);
      if (rel) {
        // 决策1：方向以 LLM 判定为准（backward 调换两端；对比关系 service 已固定 forward）
        const [src, tgt] = rel.direction === 'backward' ? [target, source] : [source, target];
        await addEdge({
          id: crypto.randomUUID(),
          bookId,
          sourceNodeId: src,
          targetNodeId: tgt,
          sourceKind: 'node',
          targetKind: 'node',
          relationshipLabel: rel.relationshipLabel,
          relationshipType: rel.relationshipType,
          evidenceQuote: rel.evidenceQuote,
          edgeSource: 'user',
          createdAt: Date.now(),
        });
      } else {
        // 决策5：无命中 / 无明确关系 → 统一回退到手动选择器
        setFallbackConn({ source, target });
      }
    } catch (err) {
      console.warn('[canvas] 关系判定失败，回退手动选择:', err);
      setFallbackConn({ source, target });
    } finally {
      setPendingEdge(null);
    }
  }, [bookId, nodeById, clusterById, edges, addEdge]);

  // 回退选择器：选定关系 → 按用户拖拽方向建无证据边（决策1 回退分支）
  const handleFallbackSelect = useCallback(async (type: RelationshipType) => {
    if (!fallbackConn) return;
    const { source, target } = fallbackConn;
    setFallbackConn(null);
    await addEdge({
      id: crypto.randomUUID(),
      bookId,
      sourceNodeId: source,
      targetNodeId: target,
      sourceKind: 'node',
      targetKind: 'node',
      relationshipLabel: REL_LABEL_CN[type],
      relationshipType: type,
      evidenceQuote: null,
      edgeSource: 'user',
      createdAt: Date.now(),
    });
  }, [fallbackConn, bookId, addEdge]);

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

  // 每簇的包围盒（含 offsetX/Y），渲染与拖拽落库共用
  const clusterBoxes = useMemo(() => {
    const m = new Map<string, ClusterBox>();
    for (const c of clusters) {
      m.set(c.id, computeClusterBox(nodes.filter(n => n.clusterId === c.id)));
    }
    return m;
  }, [clusters, nodes]);

  // ── 自动摆放：新簇（仍在原点且未锁定）竖向堆叠到空位并落库 ──────────────
  const placingRef = useRef(false);
  useEffect(() => {
    const hasUnplaced = clusters.some(c => !c.positionLocked && c.positionX === 0 && c.positionY === 0);
    if (!hasUnplaced || placingRef.current) return;
    placingRef.current = true;
    (async () => {
      try {
        const byCluster = new Map<string, CanvasNode[]>();
        for (const c of clusters) byCluster.set(c.id, nodes.filter(n => n.clusterId === c.id));
        const placements = computeAutoPlacement(clusters, byCluster);
        for (const [id, p] of placements) {
          await updateClusterPosition(id, p.x, p.y, true);
        }
      } finally {
        placingRef.current = false;
      }
    })();
  }, [clusters, nodes, updateClusterPosition]);

  // ── 数据 → React Flow 节点 ───────────────────────────────────────────────
  const rfNodes: Node[] = useMemo(() => {
    const groups: Node[] = [];
    const children: CanvasRFNode[] = [];

    clusters.forEach((cluster, i) => {
      const box = clusterBoxes.get(cluster.id)!;
      const origin = staggerPosition(cluster, i);
      // group 位置吸收 offset，使子节点绝对位置 = 簇原点 + 子节点原始相对坐标（与 minX 无关，重开不漂移）
      groups.push({
        id: cluster.id,
        type: 'clusterGroup',
        position: { x: origin.x - box.offsetX, y: origin.y - box.offsetY },
        // 选中态/高亮态由本组件 state 驱动并经 data 透传（不依赖 RF 内部选中）
        data: {
          onRequestDelete: requestDeleteCluster,
          isSelected: selectedClusterId === cluster.id,
          isHighlighted: highlightClusterId === cluster.id,
        },
        style: { width: box.width, height: box.height },
      });
      for (const n of nodes) {
        if (n.clusterId !== cluster.id) continue;
        const isExpanded = expandedIds.has(n.id);
        children.push({
          id: n.id,
          type: 'canvasNode',
          parentId: cluster.id,
          position: { x: n.positionX + box.offsetX, y: n.positionY + box.offsetY },
          data: {
            label: n.label,
            detail: n.detail,
            expanded: isExpanded,
            // 「来自对话」入口需簇有 source_message_id 才能跳转（旧簇为空则隐藏）
            hasSource: !!cluster.sourceMessageId,
            onToggleExpand: handleToggleExpand,
            onJumpToSource: handleJumpToSource,
            onAskFollowup: handleAskFollowup,
          },
          // 展开态浮起到所有簇之上（决策 C：basic 模式下 child z = max(zIndex, parentZ+1)）
          zIndex: isExpanded ? 1000 : undefined,
          // 本期只支持选中/删整簇，节点本身不可选、不可删（删单节点 → v2）
          selectable: false,
          deletable: false,
        });
      }
    });

    // group 父节点必须排在 child 之前，否则 React Flow 报 "parent node not found"
    return [...groups, ...children];
  }, [clusters, nodes, clusterBoxes, selectedClusterId, highlightClusterId, expandedIds, handleToggleExpand, handleJumpToSource, handleAskFollowup]);

  const rfEdges: Edge[] = useMemo(() => {
    const list: Edge[] = edges.map(e => {
      // BEV-154：簇连线（任一端 kind=cluster）→ 中性「朴素线」：虚线、无箭头、无关系色，
      // label 仅在用户手填后显示。须先于 anchor 判定（簇线 relationshipType 也为 null）。
      if (e.sourceKind === 'cluster' || e.targetKind === 'cluster') {
        return {
          id: e.id,
          source: e.sourceNodeId,
          target: e.targetNodeId,
          label: e.relationshipLabel?.trim() || undefined,
          labelStyle: { fontSize: 10, fill: 'var(--canvas-edge)' },
          labelBgStyle: { fill: 'var(--canvas-bg)', stroke: 'var(--canvas-bd)' },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
          style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.5, strokeDasharray: '5 4', opacity: 0.75 },
        };
      }
      // S5 BEV-132：追问/锚点边（relationshipType=null 唯一标识）→ 靛蓝虚线，与真实关系边区分
      const isAnchor = e.relationshipType === null;
      const color = isAnchor ? 'var(--anchor)' : 'var(--canvas-edge)';
      return {
        id: e.id,
        source: e.sourceNodeId,
        target: e.targetNodeId,
        label: e.relationshipLabel ?? undefined,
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
      });
    }
    return list;
  }, [edges, pendingEdge]);

  // ── 拖拽落库 ─────────────────────────────────────────────────────────────
  const onNodeDragStop: OnNodeDrag = useCallback((_e, node) => {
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
    }
  }, [clusterBoxes, updateClusterPosition, updateNodePosition]);

  // 数据异步载入后（首帧可能为空）重新适配视图。
  // 聚焦进行中（pendingFocusRef）跳过全局 fitView，让聚焦 effect 独占镜头，避免两次跳动。
  useEffect(() => {
    if (rfNodes.length === 0 || pendingFocusRef.current) return;
    const t = setTimeout(() => fitView({ padding: 0.2, duration: 200 }), 0);
    return () => clearTimeout(t);
  }, [rfNodes.length, fitView]);

  // ── S3b：聚焦 + 高亮新簇 ─────────────────────────────────────────────────
  // 时序关键：等自动摆放 effect 落库完成（簇已锁定/离开原点）后再 fitView，
  // 否则会 fit 到旧坐标 (0,0) 再被摆放挪走，镜头闪烁。
  useEffect(() => {
    if (!pendingFocus) return;
    const c = clusters.find(x => x.id === pendingFocus);
    // 仍处于「未摆放」态（未锁定且在原点）→ 等摆放完成后本 effect 会再次触发
    if (!c || (!c.positionLocked && c.positionX === 0 && c.positionY === 0)) return;
    const t = setTimeout(() => {
      fitView({ nodes: [{ id: pendingFocus }], padding: 0.3, duration: 300 });
      setHighlightClusterId(pendingFocus);
      consumeFocus();
    }, 0);
    return () => clearTimeout(t);
  }, [pendingFocus, clusters, fitView, consumeFocus]);

  // 高亮短暂存在后自动清除
  useEffect(() => {
    if (!highlightClusterId) return;
    const t = setTimeout(() => setHighlightClusterId(null), 1200);
    return () => clearTimeout(t);
  }, [highlightClusterId]);

  // ── S3b：面板改宽 / 全屏切换 / 窗口 resize 时自适应重排 ────────────────────
  // 用 ResizeObserver 观察容器尺寸变化，debounce 后 fitView；
  // 聚焦进行中跳过，避免 resize 触发的 fitView 抢掉聚焦镜头。
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      if (pendingFocusRef.current) return;
      clearTimeout(t);
      t = setTimeout(() => fitView({ padding: 0.2, duration: 150 }), 120);
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [fitView]);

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
      setSelectedClusterId(prev => (prev === id ? null : prev));
    } catch (err) {
      // 落库失败不静默：保留弹窗并提示
      console.error('[canvas] 删除图块失败:', err);
      setDeleteError(err instanceof Error ? err.message : String(err));
    }
  }, [pendingDeleteId, removeCluster, dontAskAgain]);

  if (clusters.length === 0 && !loading) {
    return (
      <div className="h-full flex items-center justify-center px-6">
        <p className="text-sm text-muted-foreground/60 text-center leading-relaxed">
          ← 在左侧对话中点击「提炼到画布」<br />
          你的理解会在这里生长
        </p>
      </div>
    );
  }

  return (
    <div ref={wrapperRef} className="relative w-full h-full">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onPaneClick={handlePaneClick}
        onConnect={onConnect}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        nodesConnectable
        // 选中态自管，关闭 RF 内部选中（受控 nodes 重渲染会冲掉它）
        elementsSelectable={false}
        // 删除走自定义二次确认弹窗，禁用 React Flow 自带删除键（避免删了画布却没删库）
        deleteKeyCode={null}
        minZoom={0.2}
        maxZoom={2}
        proOptions={proOptions}
      >
        <Controls showInteractive={false} />
      </ReactFlow>

      {/* 点击节点/边的信息卡片（点空白处 onPaneClick 清空关闭） */}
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
        onOpenChange={open => { if (!open) { setPendingDeleteId(null); setDeleteError(null); setDontAskAgain(false); } }}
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
              onClick={() => { setPendingDeleteId(null); setDeleteError(null); setDontAskAgain(false); }}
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

export function ConversationCanvas({ bookId }: ConversationCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner bookId={bookId} />
    </ReactFlowProvider>
  );
}
