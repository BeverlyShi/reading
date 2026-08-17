/**
 * OutlinePanel — 研究侧栏的轻量目录。
 *
 * 大纲与画布共享同一份 island / cluster 数据；结构编辑统一留在画布岛与卡片上。
 * 侧栏只负责折叠浏览、定位、文章生成，以及展示最近一次 Agent 变更。
 */

import { useCallback, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Inbox, Loader2, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useCanvasStore } from '@/stores/canvasStore';
import { ArticleDraftPanel } from './ArticleDraftPanel';
import { canDraftChapter, canDraftOutline, EMPTY_DRAFT_HINT } from './articleDraft';
import { buildSidebarOutline, type SidebarOutlineNode } from './canvasOutline';
import { useClusterMaterials } from './hooks/useClusterMaterials';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const chapterNo = (i: number): string => CN_NUM[i] ?? String(i + 1);
const INBOX_KEY = '__inbox__';

export function OutlinePanel() {
  const scope = useCanvasStore(s => s.scope);
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const activeClusterId = useCanvasStore(s => s.activeClusterId);
  const setActiveClusterId = useCanvasStore(s => s.setActiveClusterId);
  const requestFocusCluster = useCanvasStore(s => s.requestFocusCluster);
  const setDetailClusterId = useCanvasStore(s => s.setDetailClusterId);
  const changeMarkClusterIds = useCanvasStore(s => s.changeMarkClusterIds);
  const latestOutlineChange = useCanvasStore(s => s.latestOutlineChange);
  const acknowledgeChangeMark = useCanvasStore(s => s.acknowledgeChangeMark);
  const undoLatestOutlineChange = useCanvasStore(s => s.undoLatestOutlineChange);

  const outline = useMemo(() => buildSidebarOutline(islands, clusters, nodes), [islands, clusters, nodes]);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const toggleCollapsed = useCallback((id: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const locate = useCallback((clusterId: string) => {
    acknowledgeChangeMark(clusterId);
    setActiveClusterId(clusterId);
    requestFocusCluster(clusterId);
  }, [acknowledgeChangeMark, requestFocusCluster, setActiveClusterId]);

  // 大纲 2.0 批次二：材料计数入口 —— 点开该观点的内容卡（材料的唯一正式呈现，同 OutlineSidebar 口径）
  const materialsByCluster = useClusterMaterials(clusters, nodes);
  const openDetail = useCallback((clusterId: string) => {
    acknowledgeChangeMark(clusterId);
    setActiveClusterId(clusterId);
    setDetailClusterId(clusterId);
  }, [acknowledgeChangeMark, setActiveClusterId, setDetailClusterId]);

  const topicId = scope?.kind === 'project' ? scope.id : null;
  const [draftScope, setDraftScope] = useState<{ islandId?: string; title: string } | null>(null);
  const canDraft = !!topicId && canDraftOutline(outline);
  const empty = outline.chapters.length === 0 && outline.inbox.length === 0;

  const renderNodes = (list: SidebarOutlineNode[], depth: number) => list.map(node => (
    <DirectoryRow
      key={node.id}
      node={node}
      depth={depth}
      active={activeClusterId === node.id}
      changed={changeMarkClusterIds.has(node.id)}
      collapsed={collapsedIds.has(node.id)}
      materialCount={materialsByCluster.get(node.id)?.length ?? 0}
      onToggleCollapse={toggleCollapsed}
      onLocate={locate}
      onOpenDetail={openDetail}
      renderChildren={renderNodes}
    />
  ));

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-end border-b border-[var(--canvas-rule)] px-2.5 py-1.5">
        <button
          type="button"
          data-testid="outline-draft-entry"
          disabled={!canDraft}
          title={canDraft ? '按大纲结构生成整篇文章草稿' : EMPTY_DRAFT_HINT}
          onClick={() => setDraftScope({ title: '整份大纲' })}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
        >
          <FileText className="h-3.5 w-3.5" />
          生成文章
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        {latestOutlineChange && <ChangeSummaryRow change={latestOutlineChange} onUndo={undoLatestOutlineChange} />}
        {empty ? (
          <div className="px-3 py-10 text-center text-xs leading-relaxed text-muted-foreground/70">
            还没有内容。<br />在画布里提炼一些卡片，<br />大纲会自动浮现。
          </div>
        ) : (
          <>
            {outline.chapters.map((chapter, index) => {
              const collapsed = collapsedIds.has(chapter.islandId);
              const chapterCanDraft = !!topicId && canDraftChapter(chapter);
              return (
                <section key={chapter.islandId} className="mb-3">
                  <div className="group/chapter flex items-center gap-1 rounded-md px-1 py-0.5 text-[13.5px] font-semibold text-[var(--canvas-title)]">
                    <button
                      type="button"
                      onClick={() => toggleCollapsed(chapter.islandId)}
                      className="flex min-w-0 flex-1 items-center gap-1 rounded text-left hover:bg-[var(--canvas-th)]"
                    >
                      {collapsed
                        ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" />
                        : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" />}
                      <span className="truncate">{chapterNo(index)}、{chapter.title}</span>
                      <span className="ml-auto shrink-0 text-[11px] font-normal tabular-nums text-[var(--canvas-sum)]">{chapter.nodes.length}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!chapterCanDraft}
                      title={chapterCanDraft ? '生成本章草稿' : EMPTY_DRAFT_HINT}
                      onClick={() => setDraftScope({ islandId: chapter.islandId, title: chapter.title })}
                      className="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--canvas-sum)] opacity-0 transition-opacity hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)] focus:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 group-hover/chapter:opacity-100"
                    >
                      <FileText className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {!collapsed && <div className="mt-0.5">{renderNodes(chapter.nodes, 0)}</div>}
                </section>
              );
            })}

            {outline.inbox.length > 0 && (
              <section className="mt-1 border-t border-[var(--canvas-rule)] pt-2">
                <button
                  type="button"
                  onClick={() => toggleCollapsed(INBOX_KEY)}
                  className="flex w-full items-center gap-1 rounded-md px-1 py-0.5 text-left text-[13px] font-semibold text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-title)]"
                >
                  {collapsedIds.has(INBOX_KEY)
                    ? <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                  <Inbox className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">待整理区</span>
                  <span className="ml-auto text-[11px] font-normal tabular-nums">{outline.inbox.length}</span>
                </button>
                {!collapsedIds.has(INBOX_KEY) && <div className="mt-0.5">{renderNodes(outline.inbox, 0)}</div>}
              </section>
            )}
          </>
        )}
      </div>

      {topicId && draftScope && (
        <ArticleDraftPanel
          open
          onOpenChange={open => { if (!open) setDraftScope(null); }}
          scope={{ topicId, ...(draftScope.islandId ? { islandId: draftScope.islandId } : {}) }}
          title={draftScope.title}
        />
      )}
    </div>
  );
}

function DirectoryRow({
  node, depth, active, changed, collapsed, materialCount,
  onToggleCollapse, onLocate, onOpenDetail, renderChildren,
}: {
  node: SidebarOutlineNode;
  depth: number;
  active: boolean;
  changed: boolean;
  collapsed: boolean;
  /** 本观点的材料条数；0 不出入口 */
  materialCount: number;
  onToggleCollapse: (id: string) => void;
  onLocate: (id: string) => void;
  onOpenDetail: (id: string) => void;
  renderChildren: (list: SidebarOutlineNode[], depth: number) => React.ReactNode;
}) {
  const hasChildren = node.children.length > 0;
  const isQuestion = node.kind === 'question';
  return (
    <div>
      <div
        className={cn(
          'flex items-start gap-1 rounded-md py-1 pr-1.5 text-[13px] leading-[1.5] transition-colors',
          isQuestion && 'bg-[var(--canvas-question-bg)] text-[var(--canvas-question-tx)] ring-1 ring-inset ring-[var(--canvas-question-bd)]/45',
          !isQuestion && 'text-[var(--canvas-body)]',
          active && 'bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent-title)]',
          !active && !isQuestion && 'hover:bg-[var(--canvas-th)]',
        )}
        style={{ paddingLeft: 10 + depth * 12 }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => onToggleCollapse(node.id)}
            title={collapsed ? '展开' : '折叠'}
            className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]"
          >
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        ) : <span className="mt-0.5 h-4 w-4 shrink-0" />}
        {changed && <span data-testid="outline-change-dot" title="Agent 本次改动" className="mt-[7px] h-[7px] w-[7px] shrink-0 rounded-full bg-[#31905d]" />}
        <button type="button" onClick={() => onLocate(node.id)} title="在画布中定位" className="min-w-0 flex-1 text-left">
          {node.title}
        </button>
        {materialCount > 0 && (
          <button
            type="button"
            onClick={() => onOpenDetail(node.id)}
            title="打开内容卡看材料"
            className="mt-px shrink-0 rounded px-1 text-[11px] tabular-nums text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)]"
          >
            {materialCount} 条材料
          </button>
        )}
      </div>
      {hasChildren && !collapsed && renderChildren(node.children, depth + 1)}
    </div>
  );
}

function ChangeSummaryRow({ change, onUndo }: {
  change: { changeSetId: string; summary: string; opCount: number };
  onUndo: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onUndo();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="outline-change-summary" className="mb-2 rounded-md border border-[#cce4d7] bg-[#eaf6ef]/60 px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <span aria-hidden className="h-[7px] w-[7px] shrink-0 rounded-full bg-[#31905d]" />
        <span className="min-w-0 flex-1 truncate text-[12px] text-[#28734b]" title={change.summary}>{change.summary}</span>
        <button
          type="button"
          onClick={() => { void run(); }}
          disabled={busy}
          title="撤销最近一次 Agent 变更（只覆盖那一次写入的内容）"
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-destructive disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />}
          撤销
        </button>
      </div>
      <div className="mt-0.5 pl-3 text-[11px] text-[var(--canvas-sum)]">Agent 本次写入 {change.opCount} 项，绿点标出改动位置</div>
      {error && <div className="mt-0.5 pl-3 text-[11px] text-destructive">撤销没成功：{error}</div>}
    </div>
  );
}
