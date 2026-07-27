/**
 * useConnectLogic —— 手动连线 + 关系判定 + 边操作（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - onConnect：C3 节点↔节点 RAG 判关系 / BEV-154 簇连线朴素线 / 同簇可重连；无向去重；
 *   判不到关系（无证据 / 出错 / 跨书）直接落无关系普通线，不再弹手动选择器（BEV-297 验收反馈）
 * - onConnectEnd：把手拖到空白处松手 → 落点建相连新节点（方案 C）
 * - handleDeleteEdge / handleSaveEdgeLabel / handleEditRelSelect：点选连线的删除 / 改标签 / 改关系
 *
 * pendingEdge（分析中临时边）/ editRelEdgeId（改关系）为本 hook 内部状态。
 * edges 与写操作内部自取，screenToFlowPosition 取自 useReactFlow；scope/anchor/nodeById/clusterById/createNodeAt/setSelectedCard 经 opts 传入。
 * 依赖数组与原实现逐字一致（handleDeleteEdge 补入经参数传入的稳定 setSelectedCard）。
 */
import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import { useReactFlow, type OnConnect, type OnConnectEnd } from '@xyflow/react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { inferCrossClusterRelation } from '@/services/canvasRelationService';
import { REL_LABEL_CN, type CanvasCluster, type CanvasNode, type CanvasScope, type RelationshipType } from '@/services/canvasService';
import { facingSide } from '../canvasLayout';
import type { CanvasCardSelection } from '../CanvasInfoCard';

type CreateNodeAt = (
  flowPos: { x: number; y: number },
  opts?: { fromNodeId?: string; fromKind?: 'node' | 'cluster'; fromHandle?: string | null; toHandle?: string | null },
) => string;

export function resolveConnectionEndpoint(
  rfId: string,
  clusterById: Map<string, CanvasCluster>,
  nodeById: Map<string, CanvasNode>,
) {
  const clusterId = rfId.startsWith('clu:') ? rfId.slice(4) : rfId;
  if (clusterById.has(clusterId)) {
    return { id: clusterId, kind: 'cluster' as const, node: undefined };
  }
  const node = nodeById.get(rfId);
  return node ? { id: rfId, kind: 'node' as const, node } : null;
}

export function useConnectLogic(opts: {
  scope: CanvasScope;
  anchor: { bookId: string | null; projectId: string | null };
  nodeById: Map<string, CanvasNode>;
  clusterById: Map<string, CanvasCluster>;
  createNodeAt: CreateNodeAt;
  setSelectedCard: Dispatch<SetStateAction<CanvasCardSelection | null>>;
}) {
  const { scope, anchor, nodeById, clusterById, createNodeAt, setSelectedCard } = opts;
  const edges = useCanvasStore(s => s.edges);
  const addEdge = useCanvasStore(s => s.addEdge);
  const removeEdge = useCanvasStore(s => s.removeEdge);
  const updateEdgeRelation = useCanvasStore(s => s.updateEdgeRelation);
  const { screenToFlowPosition } = useReactFlow();

  // C3：连线分析中的临时边（dashed「分析中…」），落定/取消后清除
  const [pendingEdge, setPendingEdge] = useState<{ source: string; target: string } | null>(null);
  // BEV-154：点选已有边「改关系」时，正在编辑的边 id（打开 RelationPicker）
  const [editRelEdgeId, setEditRelEdgeId] = useState<string | null>(null);

  // 判不到关系时的落线口径：按用户拖拽方向建无关系普通线（与簇连线同形态），
  // 事后仍可点选连线「改关系」补语义。
  const addPlainNodeEdge = useCallback(async (
    source: string, target: string, sourceHandle: string | null, targetHandle: string | null,
  ) => {
    try {
      await addEdge({
        id: crypto.randomUUID(),
        ...anchor,
        sourceNodeId: source,
        targetNodeId: target,
        sourceKind: 'node',
        targetKind: 'node',
        sourceHandle,
        targetHandle,
        relationshipLabel: null,
        relationshipType: null,
        evidenceQuote: null,
        edgeSource: 'user',
        createdAt: Date.now(),
      });
    } catch (err) {
      console.error('[canvas] 连线写入失败:', err);
      toast('连线失败，请重试');
    }
  }, [anchor, addEdge]);

  // ── 手动连线（C3 节点↔节点 RAG / BEV-154 簇连线朴素线 / 同簇可重连）───────────
  const onConnect: OnConnect = useCallback(async (conn) => {
    const { source, target } = conn;
    if (!source || !target || source === target) return;
    const sourceEndpoint = resolveConnectionEndpoint(source, clusterById, nodeById);
    const targetEndpoint = resolveConnectionEndpoint(target, clusterById, nodeById);
    if (!sourceEndpoint || !targetEndpoint || sourceEndpoint.id === targetEndpoint.id) return;
    // BEV-213：把手 id = 拉出 / 落下的那条边（'top'|'right'|'bottom'|'left'）；老路径可能为空
    const sHandle = conn.sourceHandle ?? null;
    const tHandle = conn.targetHandle ?? null;
    const sIsCluster = sourceEndpoint.kind === 'cluster';
    const tIsCluster = targetEndpoint.kind === 'cluster';
    const sNode = sourceEndpoint.node;
    const tNode = targetEndpoint.node;
    // BEV-190 P0-1 决策：内容节点不参与连线（组件无 Handle，此处双保险）
    if (sNode?.nodeType === 'content' || tNode?.nodeType === 'content') return;

    // 无向去重（端点 id 比对；簇 id / 节点 id 均为 UUID 不冲突）
    const dup = edges.some(e =>
      (e.sourceNodeId === sourceEndpoint.id && e.targetNodeId === targetEndpoint.id) ||
      (e.sourceNodeId === targetEndpoint.id && e.targetNodeId === sourceEndpoint.id));
    if (dup) { toast('这两者之间已有连线'); return; }

    // BEV-154：任一端是簇 → 朴素线（不调 AI 判关系），直接落 user 边、relationship_type=null
    if (sIsCluster || tIsCluster) {
      try {
        await addEdge({
          id: crypto.randomUUID(),
          ...anchor,
          sourceNodeId: sourceEndpoint.id,
          targetNodeId: targetEndpoint.id,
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

    // project 镜头：跨书连线不走单书 RAG 证据判定，直接落普通线（跨书 RAG 归 F/BEV-162）
    if (scope.kind !== 'book') { await addPlainNodeEdge(source, target, sHandle, tHandle); return; }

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
        // 无命中 / 无明确关系 → 直接落无关系普通线（原为弹手动选择器，BEV-297 验收反馈移除）
        await addPlainNodeEdge(source, target, sHandle, tHandle);
      }
    } catch (err) {
      console.warn('[canvas] 关系判定失败，落无关系普通线:', err);
      await addPlainNodeEdge(source, target, sHandle, tHandle);
    } finally {
      setPendingEdge(null);
    }
  }, [scope, anchor, nodeById, clusterById, edges, addEdge, addPlainNodeEdge]);

  // ── BEV-154：点选连线的操作（删除 / 改关系 / 簇线改标签）────────────────────────
  const handleDeleteEdge = useCallback((edgeId: string) => {
    setSelectedCard(null);
    removeEdge(edgeId).catch(err => {
      console.error('[canvas] 删除连线失败:', err);
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [removeEdge, setSelectedCard]);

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

  // 把手拖到空白处松手 → 在落点建相连新节点（方案 C）。落在有效目标上则由 onConnect 处理。
  const onConnectEnd: OnConnectEnd = useCallback((event, connectionState) => {
    if (connectionState.isValid) return;
    const from = connectionState.fromNode;
    if (!from) return;
    const fromEndpoint = resolveConnectionEndpoint(from.id, clusterById, nodeById);
    if (!fromEndpoint) return;
    const p = 'changedTouches' in event ? event.changedTouches[0] : event;
    const flowPos = screenToFlowPosition({ x: p.clientX, y: p.clientY });
    // BEV-213：原节点恒作 source，线贴在被抓的那条边（fromHandle）；
    // 新节点落点锚在「朝向来源」的那条边（从落点看向来源中心）。
    const fromHandle = connectionState.fromHandle?.id ?? null;
    const fw = from.measured?.width ?? 0;
    const fh = from.measured?.height ?? 0;
    const fpos = from.internals?.positionAbsolute ?? from.position;
    const toHandle = facingSide(flowPos, { x: fpos.x + fw / 2, y: fpos.y + fh / 2 });
    createNodeAt(flowPos, {
      fromNodeId: fromEndpoint.id,
      fromKind: fromEndpoint.kind,
      fromHandle,
      toHandle,
    });
  }, [screenToFlowPosition, clusterById, nodeById, createNodeAt]);

  return {
    onConnect, onConnectEnd,
    handleDeleteEdge, handleSaveEdgeLabel, handleEditRelSelect,
    pendingEdge, editRelEdgeId, setEditRelEdgeId,
  };
}
