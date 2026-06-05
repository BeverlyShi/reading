/**
 * CanvasClusterPreview.tsx — 提炼确认卡片中的迷你图预览（BEV-113 / C1 BEV-118）
 *
 * 展示在触发消息正下方，用 React Flow v12 渲染一张可轻交互的小图：
 * - 点击节点 label inline 编辑
 * - 节点右上角 × 删节点（连带关联边）
 * - 点击边 × 删该边（对比关系无箭头，其余单向箭头）
 * - 底部「取消」/「添加到画布 →」
 *
 * 组件持有本地可编辑副本；编辑/删除只改本地 state，
 * 「添加到画布」时把最终结果交给 onConfirm，「取消」丢弃。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Handle,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type NodeProps,
  type NodeTypes,
  type EdgeMouseHandler,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Sparkles, Undo2 } from 'lucide-react';
import type { ExtractedGraph, ExtractedNode, ExtractedEdge } from '@/services/canvasExtractService';

interface CanvasClusterPreviewProps {
  graph: ExtractedGraph;
  /** 取消时回传当前（已编辑的）图，供上层缓存以便「查看结果」重看 */
  onCancel: (graph: ExtractedGraph) => void;
  onConfirm: (graph: ExtractedGraph) => void;
}

interface GraphSnapshot {
  nodes: ExtractedNode[];
  edges: ExtractedEdge[];
}

// ── 自定义节点：label 可编辑 + 删除 ─────────────────────────────────────────────

interface PreviewNodeData {
  label: string;
  onLabelChange: (id: string, label: string) => void;
  onDelete: (id: string) => void;
  [key: string]: unknown;
}
type PreviewNode = Node<PreviewNodeData, 'preview'>;

function PreviewNodeComp({ id, data }: NodeProps<PreviewNode>) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.label);

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if (v && v !== data.label) data.onLabelChange(id, v);
    else setDraft(data.label);
  };

  return (
    <div className="group relative rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground shadow-sm">
      <Handle type="target" position={Position.Top} className="!w-1.5 !h-1.5 !bg-muted-foreground/40 !border-0" />
      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setDraft(data.label); setEditing(false); } }}
          className="nodrag w-24 bg-transparent outline-none border-b border-primary/50"
          onClick={e => e.stopPropagation()}
        />
      ) : (
        <span className="nodrag cursor-text whitespace-nowrap" onClick={e => { e.stopPropagation(); setEditing(true); }}>
          {data.label}
        </span>
      )}
      <button
        type="button"
        onClick={e => { e.stopPropagation(); data.onDelete(id); }}
        className="nodrag absolute -top-1.5 -right-1.5 hidden group-hover:flex items-center justify-center w-4 h-4 rounded-full bg-muted text-muted-foreground hover:bg-destructive hover:text-destructive-foreground text-[10px] leading-none"
        aria-label="删除节点"
      >
        ×
      </button>
      <Handle type="source" position={Position.Bottom} className="!w-1.5 !h-1.5 !bg-muted-foreground/40 !border-0" />
    </div>
  );
}

const NODE_TYPES: NodeTypes = { preview: PreviewNodeComp as NodeTypes[string] };

// ── 简易布局：≤6 节点排成每行 2 个的网格 ────────────────────────────────────────

function layout(nodes: ExtractedNode[]): Record<string, { x: number; y: number }> {
  const COLS = 2, GAP_X = 170, GAP_Y = 80;
  const pos: Record<string, { x: number; y: number }> = {};
  nodes.forEach((n, i) => {
    pos[n.id] = { x: (i % COLS) * GAP_X, y: Math.floor(i / COLS) * GAP_Y };
  });
  return pos;
}

// ── 主组件 ──────────────────────────────────────────────────────────────────

export function CanvasClusterPreview({ graph, onCancel, onConfirm }: CanvasClusterPreviewProps) {
  const [nodes, setNodes] = useState<ExtractedNode[]>(graph.nodes);
  const [edges, setEdges] = useState<ExtractedEdge[]>(graph.edges);

  // 撤销历史栈：每次改动前压入当前快照
  const [history, setHistory] = useState<GraphSnapshot[]>([]);
  // 用 ref 始终持有最新状态，保证 pushHistory 不抓到旧值
  const stateRef = useRef<GraphSnapshot>({ nodes, edges });
  useEffect(() => { stateRef.current = { nodes, edges }; }, [nodes, edges]);

  const pushHistory = useCallback(() => {
    setHistory(h => [...h, { nodes: stateRef.current.nodes, edges: stateRef.current.edges }]);
  }, []);

  const handleUndo = useCallback(() => {
    setHistory(h => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      setNodes(prev.nodes);
      setEdges(prev.edges);
      return h.slice(0, -1);
    });
  }, []);

  const handleLabelChange = useCallback((id: string, label: string) => {
    pushHistory();
    setNodes(prev => prev.map(n => (n.id === id ? { ...n, label } : n)));
  }, [pushHistory]);

  const handleDeleteNode = useCallback((id: string) => {
    pushHistory();
    setNodes(prev => prev.filter(n => n.id !== id));
    setEdges(prev => prev.filter(e => e.sourceNodeId !== id && e.targetNodeId !== id));
  }, [pushHistory]);

  const handleEdgeClick: EdgeMouseHandler = useCallback((_e, edge) => {
    pushHistory();
    setEdges(prev => prev.filter(x => x.id !== edge.id));
  }, [pushHistory]);

  const positions = useMemo(() => layout(nodes), [nodes]);

  const rfNodes: PreviewNode[] = useMemo(() => nodes.map(n => ({
    id: n.id,
    type: 'preview',
    position: positions[n.id] ?? { x: 0, y: 0 },
    data: { label: n.label, onLabelChange: handleLabelChange, onDelete: handleDeleteNode },
  })), [nodes, positions, handleLabelChange, handleDeleteNode]);

  const rfEdges: Edge[] = useMemo(() => edges.map(e => ({
    id: e.id,
    source: e.sourceNodeId,
    target: e.targetNodeId,
    label: e.relationshipLabel,
    labelStyle: { fontSize: 10, fill: 'var(--muted-foreground)' },
    // 对比关系无方向 → 不画箭头；其余单向箭头
    markerEnd: e.relationshipType === 'contrasts_with'
      ? undefined
      : { type: MarkerType.ArrowClosed, width: 14, height: 14 },
    style: { stroke: 'var(--muted-foreground)', strokeWidth: 1.5 },
  })), [edges]);

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

  const handleConfirm = () => onConfirm({ nodes, edges });
  const handleCancel = () => onCancel({ nodes, edges });

  return (
    <div className="mt-2 rounded-xl border border-border bg-background/80 overflow-hidden">
      {/* 标题 */}
      <div className="flex items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground border-b border-border/60">
        <Sparkles className="h-3.5 w-3.5" />
        提炼到 1 个逻辑图块（{nodes.length} 节点 · {edges.length} 关系）
      </div>

      {/* 迷你图 */}
      <div className="h-44 bg-muted/20">
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          onEdgeClick={handleEdgeClick}
          fitView
          fitViewOptions={{ padding: 0.25 }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          minZoom={0.4}
          maxZoom={1.5}
          proOptions={proOptions}
        />
      </div>

      {/* 提示 + 操作 */}
      <div className="px-3 py-2 border-t border-border/60">
        <p className="text-[11px] text-muted-foreground mb-2">点击节点可编辑 label，点击边可删除</p>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleCancel}
              className="text-xs text-muted-foreground hover:text-foreground px-2 py-1"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleUndo}
              disabled={history.length === 0}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground px-2 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <Undo2 className="h-3 w-3" />
              撤销
            </button>
          </div>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={nodes.length === 0}
            className="text-xs px-3 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            添加到画布 →
          </button>
        </div>
      </div>
    </div>
  );
}
