import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { KgNode, KgRelation, KgNodeSource } from '@/services/knowledgeGraphService';
import { knowledgeGraphService } from '@/services/knowledgeGraphService';

const TYPE_META: Record<string, { label: string; badge: string; dot: string }> = {
  concept:  { label: '概念', badge: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-300',  dot: '#818cf8' },
  claim:    { label: '观点', badge: 'bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-300',      dot: '#fbbf24' },
  evidence: { label: '证据', badge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300', dot: '#34d399' },
  action:   { label: '行动', badge: 'bg-pink-50 text-pink-700 dark:bg-pink-950/30 dark:text-pink-300',          dot: '#f472b6' },
  theme:    { label: '主题', badge: 'bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-300',  dot: '#a78bfa' },
};

const REL_META: Record<string, { label: string; badge: string }> = {
  contains:   { label: '包含',    badge: 'bg-slate-100 text-slate-600' },
  supports:   { label: '支撑',    badge: 'bg-indigo-50 text-indigo-700' },
  similar:    { label: '相似',    badge: 'bg-emerald-50 text-emerald-700' },
  tension:    { label: '张力',    badge: 'bg-red-50 text-red-700' },
  applies_to: { label: '可应用于', badge: 'bg-pink-50 text-pink-700' },
};

interface NodeDetailPanelProps {
  selectedNode: KgNode | null;
  nodes: KgNode[];
  relations: KgRelation[];
  onClose: () => void;
}

export function NodeDetailPanel({
  selectedNode,
  nodes,
  relations,
  onClose,
}: NodeDetailPanelProps) {
  const [sources, setSources] = useState<KgNodeSource[]>([]);

  useEffect(() => {
    if (!selectedNode) { setSources([]); return; }
    knowledgeGraphService
      .getSourcesForNode(selectedNode.id)
      .then(setSources)
      .catch(() => setSources([]));
  }, [selectedNode?.id]);

  const connectedRelations = selectedNode
    ? relations.filter(
        (r) => r.from_node_id === selectedNode.id || r.to_node_id === selectedNode.id,
      )
    : [];

  const typeMeta = selectedNode ? (TYPE_META[selectedNode.type] ?? TYPE_META.concept) : null;

  return (
    <div
      className={cn(
        'h-full flex flex-col shrink-0 border-l border-border/40 bg-white dark:bg-card overflow-hidden transition-[width] duration-200 ease-in-out',
        selectedNode ? 'w-[276px]' : 'w-0',
      )}
    >
      {selectedNode && typeMeta && (
        <div className="w-[276px] flex flex-col h-full overflow-y-auto">
          {/* Header */}
          <div className="px-5 pt-5 pb-4 border-b border-border/30 shrink-0">
            <div className="flex items-start justify-between mb-2.5">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium',
                  typeMeta.badge,
                )}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: typeMeta.dot }}
                />
                {typeMeta.label}
              </span>
              <button
                onClick={onClose}
                className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent transition-colors -mt-0.5 -mr-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <h3 className="text-[18px] font-semibold text-foreground tracking-tight leading-snug mb-2">
              {selectedNode.name}
            </h3>

            {selectedNode.summary && (
              <p className="text-[12.5px] text-muted-foreground leading-[1.65]">
                {selectedNode.summary}
              </p>
            )}
          </div>

          {/* Relations */}
          {connectedRelations.length > 0 && (
            <div className="px-5 py-4 border-b border-border/30 shrink-0">
              <p className="text-[10.5px] font-semibold text-muted-foreground/60 uppercase tracking-[0.06em] mb-3">
                关系
              </p>
              <div className="flex flex-col">
                {connectedRelations.map((rel) => {
                  const isFrom = rel.from_node_id === selectedNode.id;
                  const otherId = isFrom ? rel.to_node_id : rel.from_node_id;
                  const other = nodes.find((n) => n.id === otherId);
                  const relMeta = REL_META[rel.type] ?? REL_META.contains;
                  return (
                    <div
                      key={rel.id}
                      className="flex items-center gap-2 py-[7px] border-b border-border/20 last:border-0"
                    >
                      <span
                        className={cn(
                          'text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0',
                          relMeta.badge,
                        )}
                      >
                        {relMeta.label}
                      </span>
                      <span className="text-[10px] text-muted-foreground/40 shrink-0">
                        {isFrom ? '→' : '←'}
                      </span>
                      <span className="text-[12.5px] text-foreground/80 font-medium truncate">
                        {other?.name ?? otherId}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Sources */}
          {sources.length > 0 && (
            <div className="px-5 py-4 shrink-0">
              <p className="text-[10.5px] font-semibold text-muted-foreground/60 uppercase tracking-[0.06em] mb-3">
                来源
              </p>
              <div className="flex flex-col gap-2">
                {sources.map((src) => (
                  <div
                    key={src.book_id}
                    className="flex items-center gap-2 text-[12px] text-muted-foreground"
                  >
                    <span className="text-[13px]">📖</span>
                    <span className="truncate">{src.book_title}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
