import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Loader2, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import { normalizeHref } from '@/utils/hrefUtils';
import { flatToHierarchy } from './mindmapLayout';
import type { LayoutNode } from './mindmapLayout';
import type { NewMindmapNode } from '@/types/mindmap';

// ── Props ──────────────────────────────────────────────────────────────────

interface MindmapOutlineProps {
  activeHref: string | null;
  expandMode: OutlineExpandMode;
  onExpandModeChange: (mode: OutlineExpandMode) => void;
  onJumpToSource: (node: NewMindmapNode) => void;
}

export type OutlineExpandMode = 'level1' | 'level2' | 'all' | 'custom';

// ── href 比较 ──────────────────────────────────────────────────────────────

function sameHref(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const clean = (h: string) => h.split('#')[0].split('/').pop() ?? '';
  return clean(a) === clean(b);
}

function getCollapsedIdsFromDepth(root: LayoutNode, collapsedDepth: number): Set<string> {
  return new Set(
    root
      .descendants()
      .filter((node) => node.depth >= collapsedDepth && (node.children?.length ?? 0) > 0)
      .map((node) => (node.data.raw as unknown as NewMindmapNode).id),
  );
}

// ── 大纲行 ─────────────────────────────────────────────────────────────────

interface OutlineItemProps {
  layoutNode: LayoutNode;
  activeHref: string | null;
  collapsedIds: Set<string>;
  nodeIdsWithChildren: Set<string>;
  nodeIdsWithSentences: Set<string>;
  selectedNodeId: string | null;
  isChapterRead: (href: string | null | undefined) => boolean;
  onToggleCollapse: (id: string) => void;
  onJumpToSource: (node: NewMindmapNode) => void;
  onSelect: (id: string | null) => void;
}

function OutlineItem({
  layoutNode,
  activeHref,
  collapsedIds,
  nodeIdsWithChildren,
  nodeIdsWithSentences,
  selectedNodeId,
  isChapterRead,
  onToggleCollapse,
  onJumpToSource,
  onSelect,
}: OutlineItemProps) {
  const node        = layoutNode.data.raw as unknown as NewMindmapNode;
  const depth       = layoutNode.depth;
  const children    = layoutNode.children ?? [];
  const hasChildren = nodeIdsWithChildren.has(node.id);
  const isUnreadChapter = node.nodeType === 'core_argument' && !isChapterRead(node.chapterRef);
  const isCollapsed = collapsedIds.has(node.id);
  const isClickable = node.nodeType !== 'root';
  const hasSentences = node.nodeType === 'root' || nodeIdsWithSentences.has(node.id);

  // 信号 A：当前章节，由阅读位置驱动
  const isChapterActive = node.nodeType === 'core_argument' && sameHref(node.chapterRef, activeHref);
  // 信号 B：用户点击选中，精确到论点/论据节点
  const isSelected = node.id === selectedNodeId;

  // 当前章节变化时，自动滚动到高亮行
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isChapterActive && rowRef.current) {
      rowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [isChapterActive]);

  return (
    <>
      <div
        ref={rowRef}
        className={cn(
          'flex items-center gap-1 py-[3px] pr-2 rounded select-none',
          'border-l-2 transition-colors',
          isSelected         ? 'border-primary bg-primary/15 ring-1 ring-primary/20'
          : isChapterActive  ? 'border-amber-500 bg-amber-500/15'
          :                    'border-transparent',
          isClickable && 'cursor-pointer hover:bg-accent/50',
        )}
        style={{ paddingLeft: depth === 0 ? 8 : depth * 12 }}
        onClick={() => {
          if (!isClickable) return;
          onSelect(node.nodeType === 'core_argument' ? null : node.id);
          onJumpToSource(node);
        }}
      >
        {/* 折叠按钮 */}
        {hasChildren ? (
          <span
            className="shrink-0 flex items-center justify-center w-3.5 h-3.5"
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(node.id);
            }}
            title={isUnreadChapter ? '未读章节' : undefined}
          >
            <ChevronRight
              className={cn(
                'h-3 w-3 transition-transform text-muted-foreground/60',
                !isCollapsed && 'rotate-90',
              )}
            />
          </span>
        ) : (
          <span className="shrink-0 w-3.5" />
        )}

        {/* 类型指示点：选中时实心加深，无引用时空心灰 */}
        {node.nodeType !== 'root' && (
          <span
            title={!hasSentences ? '暂无原文标注' : undefined}
            className={cn(
              'shrink-0 w-1.5 h-1.5 rounded-full transition-colors',
              !hasSentences
                ? 'border border-muted-foreground/25 bg-transparent'
                : isSelected
                  ? 'bg-primary'
                  : isChapterActive
                    ? 'bg-amber-500'
                  : [
                      node.nodeType === 'core_argument' && 'bg-primary/70',
                      node.nodeType === 'sub_argument'  && 'bg-primary/40',
                      node.nodeType === 'evidence'      && 'bg-muted-foreground/30',
                    ],
            )}
          />
        )}

        {/* 标签：选中时加粗，无引用时半透明 */}
        <span
          title={!hasSentences && node.nodeType !== 'root' ? '暂无原文标注' : node.label}
          className={cn(
            'truncate min-w-0 transition-opacity',
            !hasSentences && node.nodeType !== 'root' && 'opacity-50',
            isSelected && 'font-medium',
            isChapterActive && 'text-amber-900 dark:text-amber-200',
            node.nodeType === 'root'          && 'text-xs font-bold',
            node.nodeType === 'core_argument' && 'text-xs font-semibold',
            node.nodeType === 'sub_argument'  && 'text-xs',
            node.nodeType === 'evidence'      && 'text-[11px] text-muted-foreground/80',
          )}
        >
          {node.label}
        </span>
      </div>

      {/* 子节点 */}
      {!isCollapsed &&
        children.map((child) => (
          <OutlineItem
            key={child.data.raw.id}
            layoutNode={child}
            activeHref={activeHref}
            collapsedIds={collapsedIds}
            nodeIdsWithChildren={nodeIdsWithChildren}
            nodeIdsWithSentences={nodeIdsWithSentences}
            selectedNodeId={selectedNodeId}
            isChapterRead={isChapterRead}
            onToggleCollapse={onToggleCollapse}
            onJumpToSource={onJumpToSource}
            onSelect={onSelect}
          />
        ))}
    </>
  );
}

// ── MindmapOutline ─────────────────────────────────────────────────────────

export function MindmapOutline({
  activeHref,
  expandMode,
  onExpandModeChange,
  onJumpToSource,
}: MindmapOutlineProps) {
  const allNodes              = useMindmapStore((s) => s.nodes);
  const isAnalysisRunning     = useMindmapStore((s) => s.isAnalysisRunning);
  const bookStatus            = useMindmapStore((s) => s.bookStatus);
  const phase2Progress        = useMindmapStore((s) => s.phase2Progress);
  const nodeIdsWithSentences  = useMindmapStore((s) => s.nodeIdsWithSentences);
  const readChapters          = useMindmapStore((s) => s.readChapters);

  const [collapsedIds,   setCollapsedIds]   = useState<Set<string>>(new Set());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  // 过滤：展示所有未删除的节点
  // 节点存在于 mm_nodes 本身即证明 AI 已处理该章节（用户曾阅读过），
  // 不再需要 readChapters 二次门槛——该门槛在会话边界易丢失，导致历史大纲消失
  const visibleNodes = useMemo(() => {
    return allNodes.filter((n) => !n.isDeleted && (n.nodeType === 'root' || !!n.chapterRef));
  }, [allNodes]);

  const hierarchyRoot = useMemo(
    () => flatToHierarchy(visibleNodes as unknown as import('./mindmapLayout').BaseNode[], collapsedIds),
    [collapsedIds, visibleNodes],
  );

  const expandedHierarchyRoot = useMemo(
    () => flatToHierarchy(visibleNodes as unknown as import('./mindmapLayout').BaseNode[], new Set()),
    [visibleNodes],
  );

  const nodeIdsWithChildren = useMemo(() => {
    return new Set(visibleNodes.map((node) => node.parentId).filter(Boolean) as string[]);
  }, [visibleNodes]);

  const isChapterRead = useMemo(() => {
    return (href: string | null | undefined) => {
      if (!href) return false;
      const normalized = normalizeHref(href);
      return readChapters.has(href) || readChapters.has(normalized);
    };
  }, [readChapters]);

  // expandMode 驱动折叠；叠加防剧透
  // 声明在 activeHref effect 之前，确保同一渲染周期内先跑此 effect
  useEffect(() => {
    if (expandMode === 'custom') return;

    let base: Set<string>;
    if (expandMode === 'all' || !expandedHierarchyRoot) {
      base = new Set();
    } else {
      base = getCollapsedIdsFromDepth(
        expandedHierarchyRoot as unknown as LayoutNode,
        expandMode === 'level1' ? 0 : 1,
      );
    }

    // 根节点（书名）始终展开，不参与任何折叠逻辑
    const rootNode = visibleNodes.find((n) => n.nodeType === 'root');
    if (rootNode) base.delete(rootNode.id);

    // 防剧透：无论 expandMode 是什么，未读章节节点始终折叠
    visibleNodes
      .filter((n) => n.nodeType === 'core_argument' && !isChapterRead(n.chapterRef))
      .forEach((n) => base.add(n.id));

    setCollapsedIds(base);
  }, [expandMode, expandedHierarchyRoot, visibleNodes, isChapterRead]);

  // 章节切换时自动展开当前章节（functional update，叠加在 expandMode effect 之上）
  // 声明在 expandMode effect 之后，确保同一渲染周期内后跑
  // 仅在 activeHref 真正变化时执行，用户点工具栏按钮不触发此逻辑
  const prevActiveHrefRef = useRef<string | null>(null);
  useEffect(() => {
    const chapterChanged = activeHref !== prevActiveHrefRef.current;
    prevActiveHrefRef.current = activeHref;
    if (!chapterChanged) return; // 章节未变（工具栏切换、节点更新等），直接跳过

    if (!activeHref) return;
    const activeChapter = visibleNodes.find(
      (n) => n.nodeType === 'core_argument' && sameHref(n.chapterRef, activeHref),
    );
    if (!activeChapter) return;
    setCollapsedIds((prev) => {
      if (!prev.has(activeChapter.id)) return prev;
      const next = new Set(prev);
      next.delete(activeChapter.id);
      return next;
    });
    if (expandMode !== 'custom') onExpandModeChange('custom');
  }, [activeHref, visibleNodes, expandMode, onExpandModeChange]);

  // custom 模式下，新增已读章节时自动从 collapsedIds 移除（解锁展开）
  // 非 custom 模式时由上方 expandMode useEffect 重新计算，此处无需处理
  const prevReadChaptersRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const newlyRead: string[] = [];
    readChapters.forEach((href) => {
      if (!prevReadChaptersRef.current.has(href)) newlyRead.push(href);
    });
    prevReadChaptersRef.current = new Set(readChapters);
    if (newlyRead.length === 0 || expandMode !== 'custom') return;

    setCollapsedIds((prev) => {
      const next = new Set(prev);
      visibleNodes
        .filter(
          (n) =>
            n.nodeType === 'core_argument' &&
            newlyRead.some((h) => sameHref(h, n.chapterRef)),
        )
        .forEach((n) => next.delete(n.id));
      return next;
    });
  }, [readChapters, visibleNodes, expandMode]);

  const toggleCollapse = (id: string) => {
    onExpandModeChange('custom');
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isEmpty = visibleNodes.filter((n) => n.nodeType !== 'root').length === 0;
  const isProcessing = isAnalysisRunning || (bookStatus ? !bookStatus.phase2Done : false);

  // 状态文本
  let statusText = '';
  if (phase2Progress && !bookStatus?.phase2Done) {
    statusText = `已分析 ${phase2Progress.done} / ${phase2Progress.total} 章`;
  } else if (bookStatus?.phase2Done) {
    const chapterCount = new Set(
      allNodes
        .filter((n) => n.nodeType === 'core_argument' && n.chapterRef)
        .map((n) => n.chapterRef),
    ).size;
    if (chapterCount > 0) statusText = `已覆盖 ${chapterCount} 章内容`;
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* 可滚动节点列表 */}
      <div className="flex-1 overflow-y-auto py-2 min-h-0">
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground px-4">
            {isProcessing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <p className="text-xs text-center leading-relaxed">
                  {bookStatus && !bookStatus.phase1Done
                    ? '正在标注原文句子…'
                    : 'AI 正在分析论点…'}
                </p>
              </>
            ) : (
              <>
                <Clock className="h-4 w-4 text-muted-foreground/40" />
                <p className="text-xs text-center leading-relaxed">
                  本章暂无大纲
                </p>
              </>
            )}
          </div>
        ) : hierarchyRoot ? (
          <OutlineItem
            layoutNode={hierarchyRoot as unknown as LayoutNode}
            activeHref={activeHref}
            collapsedIds={collapsedIds}
            nodeIdsWithChildren={nodeIdsWithChildren}
            nodeIdsWithSentences={nodeIdsWithSentences}
            selectedNodeId={selectedNodeId}
            isChapterRead={isChapterRead}
            onToggleCollapse={toggleCollapse}
            onJumpToSource={onJumpToSource}
            onSelect={setSelectedNodeId}
          />
        ) : null}
      </div>

      {/* 状态栏 */}
      {statusText && (
        <div className="shrink-0 border-t border-border/30 px-3 py-1.5">
          <p className="text-[10px] text-muted-foreground/60 truncate">{statusText}</p>
        </div>
      )}
    </div>
  );
}
