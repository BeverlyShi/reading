/**
 * ConversationCanvas — 右栏对话驱动画布（C2-S1 BEV-122）
 *
 * 把 C1 写入的簇数据用 React Flow 渲染为只读空间图：
 * - 簇 → group 父节点（浅色背景包围盒），尺寸按子节点 bbox + padding 实时算
 * - 簇内节点 → child 节点（parentId 指向簇，position 为相对偏移）
 * - 簇内边 → 普通 edge（contrasts_with 无箭头，其余 ArrowClosed，边上显示 label）
 *
 * 本期范围：只读展示 + pan/zoom + <Controls />。
 * 不做：拖拽落库、自动摆放（S2）、节点/边卡片、全屏、面板改宽自适应（S3）。
 * 多簇兜底错位见 canvasLayout.staggerPosition（评审方案 A）。
 */

import { useEffect, useMemo } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Controls,
  MarkerType,
  useReactFlow,
  type Node,
  type Edge,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { useCanvasStore } from '@/stores/canvasStore';
import { CanvasNodeComp, type CanvasRFNode } from './CanvasNode';
import { computeClusterBox, staggerPosition } from './canvasLayout';

const NODE_TYPES: NodeTypes = { canvasNode: CanvasNodeComp as NodeTypes[string] };

interface ConversationCanvasProps {
  bookId: string;
}

function CanvasInner({ bookId }: ConversationCanvasProps) {
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const loading = useCanvasStore(s => s.loading);
  const loadCanvas = useCanvasStore(s => s.loadCanvas);
  const { fitView } = useReactFlow();

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖 ChatPanel 已 load
  useEffect(() => {
    loadCanvas(bookId);
  }, [bookId, loadCanvas]);

  const rfNodes: Node[] = useMemo(() => {
    const groups: Node[] = [];
    const children: CanvasRFNode[] = [];

    clusters.forEach((cluster, i) => {
      const clusterNodes = nodes.filter(n => n.clusterId === cluster.id);
      const box = computeClusterBox(clusterNodes);
      const pos = staggerPosition(cluster, i);

      groups.push({
        id: cluster.id,
        type: 'group',
        position: { x: pos.x, y: pos.y },
        data: {},
        draggable: false,
        selectable: false,
        style: {
          width: box.width,
          height: box.height,
          backgroundColor: 'var(--muted)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          opacity: 0.6,
        },
      });

      for (const n of clusterNodes) {
        children.push({
          id: n.id,
          type: 'canvasNode',
          parentId: cluster.id,
          // 归一偏移：把簇内最小角对齐到 padding，节点不溢出包围盒
          position: { x: n.positionX + box.offsetX, y: n.positionY + box.offsetY },
          data: { label: n.label },
        });
      }
    });

    // group 父节点必须排在 child 之前，否则 React Flow 报 "parent node not found"
    return [...groups, ...children];
  }, [clusters, nodes]);

  const rfEdges: Edge[] = useMemo(() => edges.map(e => ({
    id: e.id,
    source: e.sourceNodeId,
    target: e.targetNodeId,
    label: e.relationshipLabel ?? undefined,
    labelStyle: { fontSize: 10, fill: 'var(--muted-foreground)' },
    // 对比关系无方向 → 不画箭头；其余单向箭头
    markerEnd: e.relationshipType === 'contrasts_with'
      ? undefined
      : { type: MarkerType.ArrowClosed, width: 14, height: 14, color: 'var(--muted-foreground)' },
    style: { stroke: 'var(--muted-foreground)', strokeWidth: 1.5 },
  })), [edges]);

  // 数据异步载入后（首帧可能为空）重新适配视图
  useEffect(() => {
    if (rfNodes.length > 0) {
      // 等一帧让节点测量完成再 fitView
      const t = setTimeout(() => fitView({ padding: 0.2, duration: 200 }), 0);
      return () => clearTimeout(t);
    }
  }, [rfNodes.length, fitView]);

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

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
    <div className="w-full h-full">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        minZoom={0.2}
        maxZoom={2}
        proOptions={proOptions}
      >
        <Controls showInteractive={false} />
      </ReactFlow>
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
