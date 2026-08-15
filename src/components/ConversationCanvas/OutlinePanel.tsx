/**
 * OutlinePanel — 研究侧栏「大纲」Tab 的内容（大纲 2.0 · 阶段 3b）
 *
 * 呈现「章节 → 观点 / 问题 → 材料」的写作层级与顺序（PRD 12.3）：
 *  - 每行主体 = 陈述句（簇标题，未命名回退代表节点 label）；问题行走低饱和暖色，不上类型标签；
 *  - 行尾「N 条材料」是折叠入口，点开就地展开材料正文（canvas_materials，旧卡回退节点详情）；
 *  - 每条语义关系只在**起点观点**下显示一次，点击定位画布到目标观点；
 *  - 底部固定「待整理区」折叠段：inbox 哨兵岛下的簇 + 无岛簇。
 *
 * 编辑（第二批）：双击行 / 章题就地改陈述；章头与待整理区头的「+」新增观点或问题；
 * 行菜单「上移 / 下移 / 移到章节… / 移入待整理区」，章头菜单「上移 / 下移」。
 * 全部落库走 canvasStore 的 outlineEdit 切片（与 Agent 执行器同一批原语、同一个版本时钟）。
 * 调层级与兄弟顺序用菜单而非自由拖拽：侧栏树在本仓库没有拖拽先例，MVP 不为此新造一套手势。
 *
 * 数据全部来自 canvasStore（store 一变即重算）+ 一次 canvas_materials 批量取数；
 * 顺序口径走 services/canvas/order.ts 的比较器（见 buildSidebarOutline）。
 * 版本号 / 统计不进 UI——那是给模型的（services/canvas/outlineRead.ts）。
 *
 * 阶段 5：顶部「生成文章」与章头菜单「生成本章草稿」是文章草稿的两个入口，
 * 生成本身在 ArticleDraftPanel（模态）里，本文件只负责定范围与置灰。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Inbox, Loader2, MoreHorizontal, Plus, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useCanvasStore } from '@/stores/canvasStore';
import { loadMaterialsByClusters } from '@/services/canvas/materials';
import { legacyMaterialsOf, type OutlineMaterialView } from '@/services/canvas/outlineRead';
import { REL_LABEL_CN, type CanvasCluster, type ClusterNodeKind } from '@/services/canvasService';
import { ArticleDraftPanel } from './ArticleDraftPanel';
import { canDraftChapter, canDraftOutline, EMPTY_DRAFT_HINT } from './articleDraft';
import { buildSidebarOutline, type SidebarOutlineChapter, type SidebarOutlineNode } from './canvasOutline';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const chapterNo = (i: number): string => CN_NUM[i] ?? String(i + 1);

/** 待整理区折叠段的分组键（与章节 id 同一套 collapsed 集合共用）。 */
const INBOX_KEY = '__inbox__';

/** 新增观点 / 问题的占位陈述（建完立刻进入行内编辑，用户直接改写）。 */
const NEW_TEXT: Record<ClusterNodeKind, string> = { claim: '新观点', question: '新问题' };

/** 一行的语义关系（只取本节点为起点的那些：每条关系在大纲里只露一次）。 */
interface OutgoingRelation {
  id: string;
  label: string;
  targetId: string;
  targetText: string;
}

/** 行 / 章头共用的编辑与移动回调集合（逐个透传太吵，打成一包）。 */
interface OutlineActions {
  rename: (clusterId: string, text: string) => void;
  reorder: (clusterId: string, direction: 'up' | 'down') => void;
  moveToChapter: (clusterId: string, islandId: string) => void;
  moveToInbox: (clusterId: string) => void;
  chapters: Array<{ islandId: string; title: string }>;
}

export function OutlinePanel() {
  const scope = useCanvasStore(s => s.scope);
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const activeClusterId = useCanvasStore(s => s.activeClusterId);
  const setActiveClusterId = useCanvasStore(s => s.setActiveClusterId);
  const requestFocusCluster = useCanvasStore(s => s.requestFocusCluster);
  const renameOutlineNode = useCanvasStore(s => s.renameOutlineNode);
  const renameOutlineChapter = useCanvasStore(s => s.renameOutlineChapter);
  const createOutlineNode = useCanvasStore(s => s.createOutlineNode);
  const reorderOutlineNode = useCanvasStore(s => s.reorderOutlineNode);
  const moveOutlineNodeToChapter = useCanvasStore(s => s.moveOutlineNodeToChapter);
  const moveOutlineNodeToInbox = useCanvasStore(s => s.moveOutlineNodeToInbox);
  const reorderOutlineChapter = useCanvasStore(s => s.reorderOutlineChapter);
  // 大纲 2.0 阶段 4：Agent 变更标记与最近一次变更（与画布绿标同一份数据，见 services/canvas/changeMarks）
  const changeMarkClusterIds = useCanvasStore(s => s.changeMarkClusterIds);
  const latestOutlineChange = useCanvasStore(s => s.latestOutlineChange);
  const acknowledgeChangeMark = useCanvasStore(s => s.acknowledgeChangeMark);
  const undoLatestOutlineChange = useCanvasStore(s => s.undoLatestOutlineChange);

  const outline = useMemo(() => buildSidebarOutline(islands, clusters, nodes), [islands, clusters, nodes]);
  const clusterById = useMemo(() => new Map<string, CanvasCluster>(clusters.map(c => [c.id, c])), [clusters]);

  // 材料：一次批量取本镜头全部（内容是归纳后的短文本，取回即可同时喂计数与展开）。
  // 没有 canvas_materials 行的旧卡回退节点详情——口径复用 outlineRead 的详情档，不另写一套。
  const clusterIdsKey = useMemo(() => clusters.map(c => c.id).sort().join(','), [clusters]);
  const [materialRows, setMaterialRows] = useState<Map<string, OutlineMaterialView[]>>(new Map());
  useEffect(() => {
    let alive = true;
    const ids = clusterIdsKey ? clusterIdsKey.split(',') : [];
    loadMaterialsByClusters(ids)
      .then(rows => {
        if (!alive) return;
        const byCluster = new Map<string, OutlineMaterialView[]>();
        for (const m of rows) {
          const arr = byCluster.get(m.clusterId) ?? [];
          arr.push({ id: m.id, content: m.content, ...(m.role ? { role: m.role } : {}) });
          byCluster.set(m.clusterId, arr);
        }
        setMaterialRows(byCluster);
      })
      .catch(e => console.warn('[outline] 读取材料失败:', e));
    return () => { alive = false; };
  }, [clusterIdsKey]);

  const materialsOf = useCallback((clusterId: string): OutlineMaterialView[] => {
    const rows = materialRows.get(clusterId);
    if (rows && rows.length > 0) return rows;
    const cluster = clusterById.get(clusterId);
    return cluster ? legacyMaterialsOf(cluster, nodes) : [];
  }, [materialRows, clusterById, nodes]);

  // 陈述句索引（关系行的目标摘要用它，避免另写一套标题兜底口径）
  const textById = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (list: SidebarOutlineNode[]) => {
      for (const n of list) { map.set(n.id, n.title); walk(n.children); }
    };
    outline.chapters.forEach(ch => walk(ch.nodes));
    walk(outline.inbox);
    return map;
  }, [outline]);

  // 语义关系：只按起点归集（终点侧不重复占大纲空间，PRD 12.3）
  const relationsBySource = useMemo(() => {
    const map = new Map<string, OutgoingRelation[]>();
    for (const edge of edges) {
      if (edge.sourceKind !== 'cluster' || edge.targetKind !== 'cluster') continue;
      if (!textById.has(edge.targetNodeId)) continue; // 端点已不在本主题
      const label = edge.relationshipLabel?.trim()
        || (edge.relationshipType ? REL_LABEL_CN[edge.relationshipType] : '')
        || '关联';
      const arr = map.get(edge.sourceNodeId) ?? [];
      arr.push({
        id: edge.id,
        label,
        targetId: edge.targetNodeId,
        targetText: textById.get(edge.targetNodeId)!,
      });
      map.set(edge.sourceNodeId, arr);
    }
    return map;
  }, [edges, textById]);

  // 折叠态（章 / 节点 / 待整理区共用一套；默认全展开）与材料展开态，均为侧栏私有视图态、不落库
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const toggleCollapsed = useCallback((id: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const [materialsOpenIds, setMaterialsOpenIds] = useState<Set<string>>(new Set());
  const toggleMaterials = useCallback((id: string) => {
    setMaterialsOpenIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // 正在行内编辑的对象（簇 id 或岛 id；新建的节点建完即进编辑）
  const [editingId, setEditingId] = useState<string | null>(null);

  // 点大纲行 / 关系行 = 画布定位到那个簇；顺带知悉这一处的 Agent 变更标记（与画布点开卡片同口径）
  const locate = useCallback((clusterId: string) => {
    acknowledgeChangeMark(clusterId);
    setActiveClusterId(clusterId);
    requestFocusCluster(clusterId);
  }, [acknowledgeChangeMark, setActiveClusterId, requestFocusCluster]);

  const chapterTargets = useMemo(
    () => outline.chapters.map(ch => ({ islandId: ch.islandId, title: ch.title })),
    [outline.chapters],
  );

  const actions = useMemo<OutlineActions>(() => ({
    rename: (clusterId, text) => { void renameOutlineNode(clusterId, text); },
    reorder: (clusterId, direction) => { void reorderOutlineNode(clusterId, direction); },
    moveToChapter: (clusterId, islandId) => { void moveOutlineNodeToChapter(clusterId, islandId); },
    moveToInbox: (clusterId) => { void moveOutlineNodeToInbox(clusterId); },
    chapters: chapterTargets,
  }), [renameOutlineNode, reorderOutlineNode, moveOutlineNodeToChapter, moveOutlineNodeToInbox, chapterTargets]);

  // 新增观点 / 问题：建完即选中 + 进入行内编辑（占位陈述直接改写）
  const handleCreate = useCallback(async (islandId: string | null, nodeKind: ClusterNodeKind) => {
    const clusterId = await createOutlineNode({ islandId, nodeKind, text: NEW_TEXT[nodeKind] });
    if (!clusterId) return;
    setActiveClusterId(clusterId);
    setEditingId(clusterId);
  }, [createOutlineNode, setActiveClusterId]);

  const empty = outline.chapters.length === 0 && outline.inbox.length === 0;

  // 文章草稿（阶段 5）：范围一确定就开面板，生成、停止、复制、导出都在面板里。
  // 大纲只在研究主题镜头存在，topicId 拿不到就没有生成入口（同 outlineEdit 的口径）。
  const topicId = scope?.kind === 'project' ? scope.id : null;
  const [draftScope, setDraftScope] = useState<{ islandId?: string; title: string } | null>(null);
  const canDraft = !!topicId && canDraftOutline(outline);

  const renderNodes = (list: SidebarOutlineNode[], depth: number, inInbox: boolean) => list.map(node => (
    <OutlineRow
      key={node.id}
      node={node}
      depth={depth}
      inInbox={inInbox}
      changed={changeMarkClusterIds.has(node.id)}
      activeId={activeClusterId}
      collapsed={collapsedIds.has(node.id)}
      onToggleCollapse={toggleCollapsed}
      materials={materialsOf(node.id)}
      materialsOpen={materialsOpenIds.has(node.id)}
      onToggleMaterials={toggleMaterials}
      relations={relationsBySource.get(node.id) ?? []}
      onLocate={locate}
      actions={actions}
      editing={editingId === node.id}
      onEditingChange={setEditingId}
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
            {outline.chapters.map((ch, i) => (
              <div key={ch.islandId} className="group/chapter mb-3">
                <ChapterHeader
                  chapter={ch}
                  index={i}
                  collapsed={collapsedIds.has(ch.islandId)}
                  onToggleCollapse={toggleCollapsed}
                  editing={editingId === ch.islandId}
                  onEditingChange={setEditingId}
                  onRename={(islandId, title) => { void renameOutlineChapter(islandId, title); }}
                  onReorder={(islandId, direction) => { void reorderOutlineChapter(islandId, direction); }}
                  onCreate={handleCreate}
                  canDraft={!!topicId && canDraftChapter(ch)}
                  onDraft={() => setDraftScope({ islandId: ch.islandId, title: ch.title })}
                />
                {!collapsedIds.has(ch.islandId) && <div className="mt-0.5">{renderNodes(ch.nodes, 0, false)}</div>}
              </div>
            ))}

            {/* 待整理区：正式章节之外的折叠段，恒在底部（PRD 5.7；空着就不占地方） */}
            {outline.inbox.length > 0 && (
              <div className="group/chapter mt-1 border-t border-[var(--canvas-rule)] pt-2">
                <div className="flex items-center gap-1 rounded-md px-1 py-0.5 text-[13px] font-semibold text-[var(--canvas-sum)]">
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(INBOX_KEY)}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-[var(--canvas-title)]"
                  >
                    {collapsedIds.has(INBOX_KEY)
                      ? <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                      : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                    <Inbox className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">待整理区</span>
                    <span className="ml-auto text-[11px] font-normal tabular-nums">{outline.inbox.length}</span>
                  </button>
                  <AddNodeButton onCreate={kind => { void handleCreate(null, kind); }} />
                </div>
                {!collapsedIds.has(INBOX_KEY) && <div className="mt-0.5">{renderNodes(outline.inbox, 0, true)}</div>}
              </div>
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

/**
 * 侧栏顶部的「最近一次 Agent 变更」摘要行 + 按次撤销（PRD 八章：撤销入口在结果卡与大纲各一个）。
 *
 * 撤销走 store 的 undoLatestOutlineChange —— 与对话里那张结果卡是**同一条**确定性命令
 * （undoChangeSet），不调模型、也不各写一套回滚。撤销后 ChangeSet 翻成 rolled_back，
 * 本行与所有绿点随下一次 refreshChangeMarks 一起消失。
 */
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
      // 撤销失败必须看得见：静默失败会让用户以为大纲已经回滚了
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      data-testid="outline-change-summary"
      className="mb-2 rounded-md border border-[#cce4d7] bg-[#eaf6ef]/60 px-2 py-1.5"
    >
      <div className="flex items-center gap-1.5">
        <span aria-hidden className="h-[7px] w-[7px] shrink-0 rounded-full bg-[#31905d]" />
        <span className="min-w-0 flex-1 truncate text-[12px] text-[#28734b]" title={change.summary}>
          {change.summary}
        </span>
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
      <div className="mt-0.5 pl-3 text-[11px] text-[var(--canvas-sum)]">
        Agent 本次写入 {change.opCount} 项，绿点标出改动位置
      </div>
      {error && <div className="mt-0.5 pl-3 text-[11px] text-destructive">撤销没成功：{error}</div>}
    </div>
  );
}

/** 行内编辑：Enter / 失焦提交，Esc 放弃（同画布卡头 EditableText 的手势口径）。 */
function InlineEdit({ value, onCommit, onCancel, className }: {
  value: string;
  onCommit: (text: string) => void;
  onCancel: () => void;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  const commit = () => {
    const t = text.trim();
    if (t && t !== value) onCommit(t);
    onCancel();
  };
  return (
    <input
      ref={ref}
      value={text}
      onChange={e => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') onCancel();
      }}
      className={cn(
        'min-w-0 flex-1 rounded border border-[var(--canvas-accent)] bg-[var(--canvas-node)] px-1 py-0 text-[13px] text-[var(--canvas-body)] outline-none',
        className,
      )}
    />
  );
}

/** 「+」新增入口：点开选观点还是问题（两者只差 nodeKind，不做二级弹层）。 */
function AddNodeButton({ onCreate }: { onCreate: (kind: ClusterNodeKind) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative shrink-0">
      <button
        type="button"
        title="新增观点或问题"
        onClick={() => setOpen(o => !o)}
        className="grid h-5 w-5 place-items-center rounded text-[var(--canvas-sum)] opacity-0 transition-opacity hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)] focus:opacity-100 group-hover/chapter:opacity-100"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      {open && (
        <MenuPanel onClose={() => setOpen(false)}>
          <MenuItem onSelect={() => { setOpen(false); onCreate('claim'); }}>新增观点</MenuItem>
          <MenuItem onSelect={() => { setOpen(false); onCreate('question'); }}>新增问题</MenuItem>
        </MenuPanel>
      )}
    </span>
  );
}

/** 行 / 章头的「⋯」菜单外壳（就近浮层，不走 Portal——侧栏本身就是滚动容器，跟随滚动更稳）。 */
function MenuPanel({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <>
      <span className="fixed inset-0 z-40" onClick={onClose} />
      <span className="absolute right-0 top-full z-50 mt-0.5 flex w-36 flex-col rounded-md border border-border bg-popover py-1 text-[12px] shadow-md">
        {children}
      </span>
    </>
  );
}

function MenuItem({ children, onSelect, disabled, title }: {
  children: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      title={title}
      className="w-full truncate px-2 py-1 text-left text-[var(--canvas-body)] hover:bg-[var(--canvas-th)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function ChapterHeader({
  chapter, index, collapsed, onToggleCollapse, editing, onEditingChange, onRename, onReorder, onCreate,
  canDraft, onDraft,
}: {
  chapter: SidebarOutlineChapter;
  index: number;
  collapsed: boolean;
  onToggleCollapse: (id: string) => void;
  editing: boolean;
  onEditingChange: (id: string | null) => void;
  onRename: (islandId: string, title: string) => void;
  onReorder: (islandId: string, direction: 'up' | 'down') => void;
  onCreate: (islandId: string | null, kind: ClusterNodeKind) => void;
  /** 本章有没有观点（空章不发起生成，菜单项置灰） */
  canDraft: boolean;
  onDraft: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="flex items-center gap-1 rounded-md px-1 py-0.5 text-[13px] font-semibold text-[var(--canvas-title)]">
      {editing ? (
        <InlineEdit
          value={chapter.title}
          onCommit={title => onRename(chapter.islandId, title)}
          onCancel={() => onEditingChange(null)}
          className="font-semibold"
        />
      ) : (
        <button
          type="button"
          onClick={() => onToggleCollapse(chapter.islandId)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left hover:bg-[var(--canvas-th)]"
        >
          {collapsed
            ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" />
            : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" />}
          <span
            className="truncate"
            title="双击改章题"
            onDoubleClick={e => { e.stopPropagation(); onEditingChange(chapter.islandId); }}
          >{chapterNo(index)}、{chapter.title}</span>
        </button>
      )}
      <AddNodeButton onCreate={kind => onCreate(chapter.islandId, kind)} />
      <span className="relative shrink-0">
        <button
          type="button"
          title="章节操作"
          onClick={() => setMenuOpen(o => !o)}
          className="grid h-5 w-5 place-items-center rounded text-[var(--canvas-sum)] opacity-0 transition-opacity hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)] focus:opacity-100 group-hover/chapter:opacity-100"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
        {menuOpen && (
          <MenuPanel onClose={() => setMenuOpen(false)}>
            <MenuItem onSelect={() => { setMenuOpen(false); onEditingChange(chapter.islandId); }}>重命名</MenuItem>
            <MenuItem onSelect={() => { setMenuOpen(false); onReorder(chapter.islandId, 'up'); }}>上移一章</MenuItem>
            <MenuItem onSelect={() => { setMenuOpen(false); onReorder(chapter.islandId, 'down'); }}>下移一章</MenuItem>
            <MenuItem
              disabled={!canDraft}
              title={canDraft ? '按本章结构生成一节草稿' : EMPTY_DRAFT_HINT}
              onSelect={() => { setMenuOpen(false); onDraft(); }}
            >
              生成本章草稿
            </MenuItem>
          </MenuPanel>
        )}
      </span>
    </div>
  );
}

function OutlineRow({
  node, depth, inInbox, changed, activeId, collapsed, onToggleCollapse,
  materials, materialsOpen, onToggleMaterials, relations, onLocate,
  actions, editing, onEditingChange, renderChildren,
}: {
  node: SidebarOutlineNode;
  depth: number;
  /** 本行是否落在待整理区（决定菜单里出「移到章节…」还是「移入待整理区」） */
  inInbox: boolean;
  /** Agent 本次改动到这一处（画布是绿边框 + 变更点，大纲弱化成一颗绿点） */
  changed: boolean;
  activeId: string | null;
  collapsed: boolean;
  onToggleCollapse: (id: string) => void;
  materials: OutlineMaterialView[];
  materialsOpen: boolean;
  onToggleMaterials: (id: string) => void;
  relations: OutgoingRelation[];
  onLocate: (clusterId: string) => void;
  actions: OutlineActions;
  editing: boolean;
  onEditingChange: (id: string | null) => void;
  renderChildren: (list: SidebarOutlineNode[], depth: number, inInbox: boolean) => React.ReactNode;
}) {
  const isQuestion = node.kind === 'question';
  const isActive = activeId === node.id;
  const hasKids = node.children.length > 0;
  const indent = 10 + depth * 12;
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickChapter, setPickChapter] = useState(false);
  const closeMenu = () => { setMenuOpen(false); setPickChapter(false); };

  return (
    <div className="group/row">
      <div
        className={cn(
          'group flex items-start gap-1 rounded-md py-1 pr-1.5 text-[13px] leading-[1.5] transition-colors',
          // 问题：低饱和暖色（同 PRD 12.7 问题卡的同色系弱化版），不上类型标签
          isQuestion && 'bg-[var(--canvas-question-bg)] text-[var(--canvas-question-tx)] ring-1 ring-inset ring-[var(--canvas-question-bd)]/45',
          !isQuestion && 'text-[var(--canvas-body)]',
          isActive && 'bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent-title)]',
          !isActive && !isQuestion && 'hover:bg-[var(--canvas-th)]',
        )}
        style={{ paddingLeft: indent }}
      >
        {hasKids ? (
          <button
            type="button"
            onClick={() => onToggleCollapse(node.id)}
            title={collapsed ? '展开' : '折叠'}
            className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]"
          >
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <span className="mt-0.5 h-4 w-4 shrink-0" />
        )}
        {/* Agent 变更点（DESIGN_SPEC 9.3 的大纲侧）：7px 绿点，比画布那圈边框弱一档 */}
        {changed && (
          <span
            data-testid="outline-change-dot"
            title="Agent 本次改动"
            className="mt-[7px] h-[7px] w-[7px] shrink-0 rounded-full bg-[#31905d]"
          />
        )}
        {editing ? (
          <InlineEdit
            value={node.title}
            onCommit={text => actions.rename(node.id, text)}
            onCancel={() => onEditingChange(null)}
          />
        ) : (
          <button
            type="button"
            onClick={() => onLocate(node.id)}
            onDoubleClick={() => onEditingChange(node.id)}
            title="双击改陈述"
            className="min-w-0 flex-1 text-left"
          >
            {node.title}
          </button>
        )}
        {materials.length > 0 && (
          <button
            type="button"
            onClick={() => onToggleMaterials(node.id)}
            title={materialsOpen ? '收起材料' : '展开材料'}
            className="mt-0.5 shrink-0 rounded px-1 text-[11px] tabular-nums text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)]"
          >
            {materials.length} 条材料
          </button>
        )}
        <span className="relative mt-0.5 shrink-0">
          <button
            type="button"
            title="调整位置"
            onClick={() => setMenuOpen(o => !o)}
            className="grid h-4 w-4 place-items-center rounded text-[var(--canvas-sum)] opacity-0 transition-opacity hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)] focus:opacity-100 group-hover/row:opacity-100"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
          {menuOpen && (
            <MenuPanel onClose={closeMenu}>
              {pickChapter ? (
                actions.chapters.length === 0
                  ? <MenuItem onSelect={closeMenu}>还没有章节</MenuItem>
                  : actions.chapters.map(ch => (
                    <MenuItem key={ch.islandId} onSelect={() => { closeMenu(); actions.moveToChapter(node.id, ch.islandId); }}>
                      {ch.title}
                    </MenuItem>
                  ))
              ) : (
                <>
                  <MenuItem onSelect={() => { closeMenu(); onEditingChange(node.id); }}>改写陈述</MenuItem>
                  <MenuItem onSelect={() => { closeMenu(); actions.reorder(node.id, 'up'); }}>上移</MenuItem>
                  <MenuItem onSelect={() => { closeMenu(); actions.reorder(node.id, 'down'); }}>下移</MenuItem>
                  <MenuItem onSelect={() => setPickChapter(true)}>移到章节…</MenuItem>
                  {!inInbox && (
                    <MenuItem onSelect={() => { closeMenu(); actions.moveToInbox(node.id); }}>移入待整理区</MenuItem>
                  )}
                </>
              )}
            </MenuPanel>
          )}
        </span>
      </div>

      {materialsOpen && materials.length > 0 && (
        <ul className="mb-0.5 space-y-1 pr-1.5" style={{ paddingLeft: indent + 20 }}>
          {materials.map(m => (
            <li key={m.id} className="border-l-2 border-[var(--canvas-rule)] pl-2 text-[12px] leading-[1.55] text-[var(--canvas-sum)]">
              {m.content}
            </li>
          ))}
        </ul>
      )}

      {relations.map(rel => (
        <button
          key={rel.id}
          type="button"
          onClick={() => onLocate(rel.targetId)}
          title={`定位到「${rel.targetText}」`}
          className="flex w-full items-baseline gap-1 rounded-md py-0.5 pr-1.5 text-left text-[11px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)]"
          style={{ paddingLeft: indent + 20 }}
        >
          <span className="shrink-0">→ {rel.label}</span>
          <span className="truncate">{rel.targetText}</span>
        </button>
      ))}

      {hasKids && !collapsed && renderChildren(node.children, depth + 1, inInbox)}
    </div>
  );
}
