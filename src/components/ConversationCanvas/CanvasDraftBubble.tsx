/**
 * CanvasDraftBubble.tsx — 对话内「提取草图」气泡（BEV-134 对话式修正抽取）
 *
 * 把一次抽取 / 重出的结构数据渲染成轻量方框骨架：React Flow 只读小图，
 * 与画布共用 layoutCluster（「所见即所存」）。草图是「试衣间草稿」，只读——
 * 结构不对就在下方输入框说一句重出整张图；满意了点「应用到画布」才正式落库。
 * 手动微调（拖拽 / 删节点）是落库后画布的职责，不在草图阶段做。
 *
 * 最新一版草图（active）带操作行：「应用到画布」+「撤销到上一版」；历史版本只读。
 */

import { useMemo } from 'react';
import {
  ReactFlow,
  Handle,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Sparkles, Undo2, Loader2, X, RotateCcw } from 'lucide-react';
import type { ExtractedGraph, ExtractProgress } from '@/services/canvasExtractService';
import { layoutCluster } from './canvasLayout';

interface CanvasDraftBubbleProps {
  /** 该版草图的结构数据；null = 正在生成（抽取 / 重出中） */
  graph: ExtractedGraph | null;
  /** BEV-165 首版草图提速：生成中的实时进度（已识别主题 / 节点名）；仅 graph 为 null 时展示 */
  progress?: ExtractProgress | null;
  /** 版本号：1 = 首次提炼，>1 = 第 N 版重出 */
  version: number;
  /** 是否为最新且可操作的一版（显示操作行）；历史版本为只读缩略 */
  active: boolean;
  /** 落库进行中（禁用按钮、显示「应用中…」） */
  applying?: boolean;
  /** 是否可撤销到上一版（已有 ≥2 个版本） */
  canUndo?: boolean;
  onApply: () => void;
  onUndo: () => void;
  /** BEV-141：一键重新生成整张草图（不必输入文字），仅最新一版显示 */
  onRegenerate?: () => void;
  /** 放弃整个草图会话、退出修正态（仅最新一版显示 ✕） */
  onDiscard?: () => void;
}

interface DraftNodeData {
  label: string;
  [key: string]: unknown;
}
type DraftNode = Node<DraftNodeData, 'draft'>;

// 只读方框节点：草图阶段不编辑（编辑交给落库后的画布）
function DraftNodeComp({ data }: NodeProps<DraftNode>) {
  return (
    <div className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground shadow-sm whitespace-nowrap">
      <Handle type="target" position={Position.Top} className="!w-1.5 !h-1.5 !bg-muted-foreground/40 !border-0" />
      {data.label}
      <Handle type="source" position={Position.Bottom} className="!w-1.5 !h-1.5 !bg-muted-foreground/40 !border-0" />
    </div>
  );
}

const NODE_TYPES: NodeTypes = { draft: DraftNodeComp as NodeTypes[string] };

export function CanvasDraftBubble({
  graph, progress, version, active, applying = false, canUndo = false, onApply, onUndo, onRegenerate, onDiscard,
}: CanvasDraftBubbleProps) {
  // 与画布共用同一套分层布局 → 草图所见 = 落库所存
  const positions = useMemo(() => (graph ? layoutCluster(graph.nodes, graph.edges) : {}), [graph]);

  const rfNodes = useMemo<DraftNode[]>(() => (graph?.nodes ?? []).map(n => ({
    id: n.id,
    type: 'draft',
    position: positions[n.id] ?? { x: 0, y: 0 },
    data: { label: n.label },
  })), [graph, positions]);

  const rfEdges = useMemo<Edge[]>(() => (graph?.edges ?? []).map(e => ({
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
  })), [graph]);

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

  const verLabel = version === 1 ? '提取草图' : `提取草图 · 第 ${version} 版（重出）`;

  return (
    <div className="mt-1 w-full rounded-xl border border-border bg-background/80 overflow-hidden">
      {/* 标题 + 版本标记（+ 最新版右上角放弃 ✕） */}
      <div className="flex items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground border-b border-border/60">
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        {graph ? (
          <span className="flex-1 min-w-0 truncate">{verLabel} · {graph.nodes.length} 节点 · {graph.edges.length} 关系</span>
        ) : (
          <span className="flex-1 min-w-0 inline-flex items-center gap-1.5">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在生成草图…
          </span>
        )}
        {active && onDiscard && (
          <button
            type="button"
            onClick={onDiscard}
            disabled={applying}
            title="放弃这张草图、退出修正"
            className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
            aria-label="放弃这张草图、退出修正"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* BEV-165 首版草图提速：生成中实时进度（主题先出 → 概念名一个个冒出），替代零反馈的死等 */}
      {!graph && progress && (progress.title || progress.labels.length > 0) && (
        <div className="px-3 py-2.5 space-y-2">
          {progress.title && (
            <div className="text-xs text-foreground">
              <span className="text-muted-foreground">主题：</span>{progress.title}
            </div>
          )}
          {progress.labels.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-muted-foreground">已识别概念 · {progress.labels.length}</div>
              <div className="flex flex-wrap gap-1.5">
                {progress.labels.map((label, i) => (
                  <span
                    key={`${label}-${i}`}
                    className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-foreground/80"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 轻量方框骨架（只读缩略） */}
      {graph && (
        <div className="h-44 bg-muted/20">
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            fitView
            fitViewOptions={{ padding: 0.25 }}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            panOnDrag={false}
            zoomOnScroll={false}
            zoomOnDoubleClick={false}
            minZoom={0.4}
            maxZoom={1.5}
            proOptions={proOptions}
          />
        </div>
      )}

      {/* 操作行（仅最新一版） */}
      {graph && active && (
        <>
          <div className="px-3 py-2 border-t border-border/60 flex items-center justify-between">
            <div className="flex items-center gap-0.5">
              {onRegenerate && (
                <button
                  type="button"
                  onClick={onRegenerate}
                  disabled={applying}
                  title="重新生成整张草图"
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground px-2 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <RotateCcw className="h-3 w-3" />
                  重新生成
                </button>
              )}
              {canUndo && (
                <button
                  type="button"
                  onClick={onUndo}
                  disabled={applying}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground px-2 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <Undo2 className="h-3 w-3" />
                  撤销到上一版
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onApply}
              disabled={applying || graph.nodes.length === 0}
              className="inline-flex items-center gap-1 text-xs px-3 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {applying ? <><Loader2 className="h-3 w-3 animate-spin" />应用中…</> : '应用到画布 →'}
            </button>
          </div>
          <div className="px-3 pb-2 text-[11px] text-muted-foreground/80">
            不满意？点「重新生成」换一张，或在下方输入框说一句精修；满意后再「应用到画布」。
          </div>
        </>
      )}
    </div>
  );
}
