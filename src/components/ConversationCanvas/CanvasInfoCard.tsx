/**
 * CanvasInfoCard — 画布点击信息卡片（C2-S3a BEV-125）
 *
 * 点击节点 / 边时弹出的轻量浮层，显示来源信息：
 * - 节点：label + 来源 AI 回复片段（节点所属簇 canvas_clusters.source_quote）
 * - 边（按 edge_source 分支）：
 *   · 'batch'（簇内边）：关系类型 + 来源对话（簇 source_quote）。无书中证据。
 *   · 'user'（跨簇边，C3 才产生）：关系类型 + 书中原文证据（evidence_quote）。
 *     本期画布无此类边，分支先留好。
 *
 * 卡片自身绝对定位于画布容器左上角，点空白处（pane）由上层清空 selection 关闭。
 */

import { X } from 'lucide-react';
import type {
  CanvasCluster, CanvasNode, CanvasEdge, RelationshipType,
} from '@/services/canvasService';

export type CanvasCardSelection =
  | { kind: 'node'; id: string }
  | { kind: 'edge'; id: string };

interface CanvasInfoCardProps {
  selection: CanvasCardSelection;
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onClose: () => void;
}

// relationshipLabel 缺失时的中文兜底
const REL_TYPE_LABEL: Record<RelationshipType, string> = {
  caused_by: '因果',
  composed_of: '构成',
  contrasts_with: '对比',
  supports: '支持',
  addresses: '解决',
};

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="absolute top-3 left-3 z-10 w-64 max-w-[calc(100%-1.5rem)] rounded-xl border border-border bg-background shadow-lg overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border/60">
        <span className="text-[11px] font-medium text-muted-foreground">{title}</span>
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground/50 hover:text-foreground transition-colors"
          aria-label="关闭"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="px-3 py-2.5 space-y-2">{children}</div>
    </div>
  );
}

function Quote({ label, text, emptyHint = '（无）' }: { label: string; text: string | null; emptyHint?: string }) {
  return (
    <div>
      <p className="text-[10.5px] text-muted-foreground/70 mb-1">{label}</p>
      <p className="text-xs text-foreground/80 leading-relaxed max-h-32 overflow-y-auto whitespace-pre-wrap">
        {text?.trim() ? text : <span className="text-muted-foreground/50">{emptyHint}</span>}
      </p>
    </div>
  );
}

export function CanvasInfoCard({ selection, clusters, nodes, edges, onClose }: CanvasInfoCardProps) {
  if (selection.kind === 'node') {
    const node = nodes.find(n => n.id === selection.id);
    if (!node) return null;
    const cluster = clusters.find(c => c.id === node.clusterId);
    return (
      <Shell title="节点" onClose={onClose}>
        <p className="text-sm font-medium text-foreground break-words">{node.label}</p>
        <Quote label="来源 · AI 回复" text={cluster?.sourceQuote ?? null} />
      </Shell>
    );
  }

  // edge
  const edge = edges.find(e => e.id === selection.id);
  if (!edge) return null;

  // S5 BEV-132：追问/锚点边（relationshipType=null）—— 用户从某节点发起追问后自动连出，无书中证据
  if (edge.relationshipType === null) {
    const targetNode = nodes.find(n => n.id === edge.targetNodeId);
    return (
      <Shell title="追问 · 延伸" onClose={onClose}>
        <p className="text-sm font-medium text-foreground break-words">{edge.relationshipLabel?.trim() || '追问'}</p>
        <p className="text-[11px] text-muted-foreground/80 leading-relaxed">
          由你从该节点发起的追问，自动连接{targetNode ? `到「${targetNode.label}」` : ''}。无书中直接依据。
        </p>
      </Shell>
    );
  }

  const relText = edge.relationshipLabel?.trim() || REL_TYPE_LABEL[edge.relationshipType];

  // edge → source node → cluster（一跳查找簇来源）
  const sourceNode = nodes.find(n => n.id === edge.sourceNodeId);
  const cluster = sourceNode ? clusters.find(c => c.id === sourceNode.clusterId) : undefined;

  return (
    <Shell title="关系" onClose={onClose}>
      <p className="text-sm font-medium text-foreground break-words">{relText}</p>
      {edge.edgeSource === 'user'
        ? <Quote label="书中原文证据" text={edge.evidenceQuote} emptyHint="（无书中直接依据，用户手动指定）" />
        : <Quote label="来源 · 对话" text={cluster?.sourceQuote ?? null} />}
    </Shell>
  );
}
