import { useMemo, useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import { flatToHierarchy } from './mindmapLayout';
import type { LayoutNode } from './mindmapLayout';

// ── Props ──────────────────────────────────────────────────────────────────

interface MindmapOutlineProps {
  activeHref: string | null;
  orderedHrefs: string[];
}

// ── href comparison (mirrors ReaderPage's matchesLocation) ─────────────────

function sameHref(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const clean = (h: string) => h.split('#')[0].split('/').pop() ?? '';
  return clean(a) === clean(b);
}

// ── Status bar text ────────────────────────────────────────────────────────

function getStatusText(lastGeneratedAt: number | null, chapterCount: number): string {
  if (!lastGeneratedAt) return '';
  const mins = Math.floor((Date.now() - lastGeneratedAt) / 60_000);
  const time = mins < 1 ? '刚刚' : mins < 60 ? `${mins} 分钟前` : `${Math.floor(mins / 60)} 小时前`;
  return `已覆盖 ${chapterCount} 章 · ${time}更新`;
}

// ── Outline row ────────────────────────────────────────────────────────────

interface OutlineItemProps {
  layoutNode: LayoutNode;
  activeHref: string | null;
  orderedHrefs: string[];
  activeHrefIndex: number;
  collapsedIds: Set<string>;
  onToggleCollapse: (id: string) => void;
}

function OutlineItem({
  layoutNode,
  activeHref,
  orderedHrefs,
  activeHrefIndex,
  collapsedIds,
  onToggleCollapse,
}: OutlineItemProps) {
  const node      = layoutNode.data.raw;
  const depth     = layoutNode.depth;
  const children  = layoutNode.children ?? [];
  const hasChildren = children.length > 0;
  const isCollapsed = collapsedIds.has(node.id);

  const isActive = sameHref(node.chapterRef, activeHref);

  const isUnread = useMemo(() => {
    if (!node.chapterRef || activeHrefIndex < 0) return false;
    const nodeIdx = orderedHrefs.findIndex(h => sameHref(h, node.chapterRef));
    return nodeIdx > activeHrefIndex;
  }, [node.chapterRef, activeHrefIndex, orderedHrefs]);

  return (
    <>
      <div
        className={cn(
          'flex items-center gap-1 py-[3px] pr-2 rounded select-none',
          isActive && 'border-l-2 border-primary bg-primary/8',
          !isActive && 'border-l-2 border-transparent',
          isUnread && 'opacity-45',
        )}
        style={{ paddingLeft: depth === 0 ? 8 : depth * 12 }}
      >
        {/* Collapse toggle */}
        {hasChildren ? (
          <span
            className="shrink-0 flex items-center justify-center w-3.5 h-3.5"
            onClick={e => { e.stopPropagation(); onToggleCollapse(node.id); }}
          >
            <ChevronRight className={cn('h-3 w-3 transition-transform text-muted-foreground/60',
              !isCollapsed && 'rotate-90')} />
          </span>
        ) : (
          <span className="shrink-0 w-3.5" />
        )}

        {/* Label */}
        <span
          title={node.label}
          className={cn(
            'truncate min-w-0',
            depth === 0 && 'text-xs font-semibold',
            depth === 1 && 'text-xs',
            depth >= 2 && 'text-[11px]',
          )}
        >
          {node.label}
        </span>
      </div>

      {/* Children */}
      {!isCollapsed && children.map(child => (
        <OutlineItem
          key={child.data.raw.id}
          layoutNode={child}
          activeHref={activeHref}
          orderedHrefs={orderedHrefs}
          activeHrefIndex={activeHrefIndex}
          collapsedIds={collapsedIds}
          onToggleCollapse={onToggleCollapse}
        />
      ))}
    </>
  );
}

// ── MindmapOutline ─────────────────────────────────────────────────────────

export function MindmapOutline({ activeHref, orderedHrefs }: MindmapOutlineProps) {
  const nodes    = useMindmapStore(s => s.nodes);
  const meta     = useMindmapStore(s => s.meta);
  const isAiRunning  = useMindmapStore(s => s.isAiRunning);
  const syncStatus   = useMindmapStore(s => s.syncStatus);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  const hierarchyRoot = useMemo(() => flatToHierarchy(nodes, new Set()), [nodes]);

  const activeHrefIndex = useMemo(
    () => activeHref ? orderedHrefs.findIndex(h => sameHref(h, activeHref)) : -1,
    [activeHref, orderedHrefs],
  );

  const toggleCollapse = (id: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const visibleNodes = nodes.filter(n => !n.isDeleted);
  const isEmpty = visibleNodes.length === 0;
  const isLoading = isEmpty && (isAiRunning || syncStatus === 'running');

  const statusText = getStatusText(
    meta?.lastGeneratedAt ?? null,
    meta?.generatedChapters.length ?? 0,
  );

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Scrollable node list */}
      <div className="flex-1 overflow-y-auto py-2 min-h-0">
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground px-4">
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <p className="text-xs text-center">AI 正在分析中…</p>
              </>
            ) : (
              <p className="text-xs text-center leading-relaxed">
                继续阅读，脑图将自动生成
              </p>
            )}
          </div>
        ) : hierarchyRoot ? (
          <OutlineItem
            layoutNode={hierarchyRoot as unknown as LayoutNode}
            activeHref={activeHref}
            orderedHrefs={orderedHrefs}
            activeHrefIndex={activeHrefIndex}
            collapsedIds={collapsedIds}
            onToggleCollapse={toggleCollapse}
          />
        ) : null}
      </div>

      {/* Status bar */}
      {statusText && (
        <div className="shrink-0 border-t border-border/30 px-3 py-1.5">
          <p className="text-[10px] text-muted-foreground/60 truncate">{statusText}</p>
        </div>
      )}
    </div>
  );
}
