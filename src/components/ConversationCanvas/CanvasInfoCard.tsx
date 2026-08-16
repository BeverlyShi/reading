/**
 * CanvasInfoCard — 画布点击信息卡片（C2-S3a BEV-125 / 可操作化 BEV-154）
 *
 * 点击节点 / 边时弹出的轻量浮层：
 * - 节点：label + 来源 AI 回复片段（只读；节点编辑见 BEV-153）。
 * - 边（按端点 kind / relationship_type 分支）：
 *   · 簇连线（任一端 kind='cluster'）：朴素线，展示两端名称 + 可改标签 + 删除。
 *   · 追问/锚点边（节点-节点且 relationship_type=null）：说明 + 删除。
 *   · 关系边（节点-节点带 relationship_type）：关系 + 来源/证据 + 改关系 + 删除。
 *
 * 卡片绝对定位于画布容器左上角，点空白处（pane）由上层清空 selection 关闭。
 */

import { useState } from 'react';
import { X, Trash2, Pencil } from 'lucide-react';
import type {
  CanvasCluster, CanvasNode, CanvasEdge, RelationshipType, EndpointKind,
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
  /** 删除该边（BEV-154）；不传则不显示删除入口 */
  onDeleteEdge?: (edgeId: string) => void;
  /** 改关系（节点↔节点边）：打开关系选择器（BEV-154） */
  onChangeRelation?: (edgeId: string) => void;
  /** 改标签（簇朴素线）：保存用户手填标签（空串 → null）（BEV-154） */
  onSaveLabel?: (edgeId: string, label: string | null) => void;
}

// relationshipLabel 缺失时的中文兜底
const REL_TYPE_LABEL: Record<RelationshipType, string> = {
  caused_by: '因果',
  composed_of: '构成',
  contrasts_with: '对比',
  supports: '支持',
  addresses: '解决',
  conflicts: '冲突',
  references: '引用',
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
      <p className="text-[10px] text-muted-foreground/70 mb-1">{label}</p>
      <p className="text-xs text-foreground/80 leading-relaxed max-h-32 overflow-y-auto whitespace-pre-wrap">
        {text?.trim() ? text : <span className="text-muted-foreground/50">{emptyHint}</span>}
      </p>
    </div>
  );
}

// 边操作行：改关系（可选）+ 删除（可选）。分隔线置顶。
function EdgeActions({ onChange, onDelete }: { onChange?: () => void; onDelete?: () => void }) {
  if (!onChange && !onDelete) return null;
  return (
    <div className="flex items-center gap-2 pt-1 border-t border-border/60">
      {onChange && (
        <button
          type="button"
          onClick={onChange}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-foreground/70 hover:bg-muted hover:text-foreground transition-colors"
        >
          <Pencil className="w-3 h-3" /> 改关系
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-destructive/80 hover:bg-destructive/10 hover:text-destructive transition-colors"
        >
          <Trash2 className="w-3 h-3" /> 删除连线
        </button>
      )}
    </div>
  );
}

export function CanvasInfoCard({
  selection, clusters, nodes, edges, onClose, onDeleteEdge, onChangeRelation, onSaveLabel,
}: CanvasInfoCardProps) {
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

  const handleDelete = onDeleteEdge ? () => onDeleteEdge(edge.id) : undefined;

  // 端点名称解析：簇 → 标题（未命名兜底）/ 节点 → label
  const endpointName = (kind: EndpointKind, id: string): string => {
    if (kind === 'cluster') return clusters.find(c => c.id === id)?.title?.trim() || '未命名图块';
    return nodes.find(n => n.id === id)?.label ?? '（已删除）';
  };

  const isClusterEdge = edge.sourceKind === 'cluster' || edge.targetKind === 'cluster';

  // ── 簇连线（朴素线）：展示两端 + 可改标签 + 删除 ───────────────────────────────
  if (isClusterEdge) {
    return (
      <ClusterEdgeCard
        edge={edge}
        sourceName={endpointName(edge.sourceKind, edge.sourceNodeId)}
        targetName={endpointName(edge.targetKind, edge.targetNodeId)}
        onClose={onClose}
        onSaveLabel={onSaveLabel}
        onDelete={handleDelete}
      />
    );
  }

  // ── 追问/锚点边（节点-节点、relationship_type=null）──────────────────────────
  if (edge.relationshipType === null) {
    const targetNode = nodes.find(n => n.id === edge.targetNodeId);
    return (
      <Shell title="追问 · 延伸" onClose={onClose}>
        <p className="text-sm font-medium text-foreground break-words">{edge.relationshipLabel?.trim() || '追问'}</p>
        <p className="text-[11px] text-muted-foreground/80 leading-relaxed">
          由你从该节点发起的追问，自动连接{targetNode ? `到「${targetNode.label}」` : ''}。无书中直接依据。
        </p>
        <EdgeActions onDelete={handleDelete} />
      </Shell>
    );
  }

  // ── 关系边（节点-节点带 relationship_type）：关系 + 来源 + 改关系 + 删除 ─────────
  const relText = edge.relationshipLabel?.trim() || REL_TYPE_LABEL[edge.relationshipType];
  const sourceNode = nodes.find(n => n.id === edge.sourceNodeId);
  const cluster = sourceNode ? clusters.find(c => c.id === sourceNode.clusterId) : undefined;

  return (
    <Shell title="关系" onClose={onClose}>
      <p className="text-sm font-medium text-foreground break-words">{relText}</p>
      {edge.edgeSource === 'user'
        ? <Quote label="书中原文证据" text={edge.evidenceQuote} emptyHint="（无书中直接依据，用户手动指定）" />
        : <Quote label="来源 · 对话" text={cluster?.sourceQuote ?? null} />}
      <EdgeActions
        onChange={onChangeRelation ? () => onChangeRelation(edge.id) : undefined}
        onDelete={handleDelete}
      />
    </Shell>
  );
}

// 簇连线卡片：内联标签编辑（受控 input），与读取态分离便于管理输入。
function ClusterEdgeCard({
  edge, sourceName, targetName, onClose, onSaveLabel, onDelete,
}: {
  edge: CanvasEdge;
  sourceName: string;
  targetName: string;
  onClose: () => void;
  onSaveLabel?: (edgeId: string, label: string | null) => void;
  onDelete?: () => void;
}) {
  const [label, setLabel] = useState(edge.relationshipLabel ?? '');
  const dirty = (edge.relationshipLabel ?? '') !== label;
  return (
    <Shell title="连线 · 图块" onClose={onClose}>
      <p className="text-xs text-foreground/80 leading-relaxed">
        <span className="font-medium">{sourceName}</span>
        <span className="mx-1 text-muted-foreground/60">→</span>
        <span className="font-medium">{targetName}</span>
      </p>
      {onSaveLabel && (
        <div>
          <p className="text-[10px] text-muted-foreground/70 mb-1">标签（可选）</p>
          <div className="flex items-center gap-1.5">
            <input
              value={label}
              onChange={e => setLabel(e.target.value)}
              placeholder="给这条线写个说明…"
              className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-1 focus:ring-[var(--canvas-accent)]"
            />
            <button
              type="button"
              disabled={!dirty}
              onClick={() => onSaveLabel(edge.id, label.trim() || null)}
              className="rounded-md px-2 py-1 text-[11px] text-[var(--canvas-accent-title)] disabled:text-muted-foreground/30 hover:bg-muted transition-colors"
            >
              保存
            </button>
          </div>
        </div>
      )}
      <EdgeActions onDelete={onDelete} />
    </Shell>
  );
}
