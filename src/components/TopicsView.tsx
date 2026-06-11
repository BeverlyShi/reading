/**
 * TopicsView — 内容库「主题视图」（BEV-159 / C · S2 + 方案A 动效）
 *
 * 主题 = 内容库的浏览镜头：AI 聚类 + 用户组织（改名 / 新建 / 移动），不承载研究。
 * - 主题卡：来源 chip（手动管理 / AI 自动归类）、N 项、「展开研究 →」/「进入项目 →」+ 解散
 * - 「未归类」分组兜底——主题视图同样「一个不丢」（AC7）
 * - 改名置 source='user'（AC4）；研究入口复用 BEV-176 projectService（一主题一项目）
 * - 「展开研究」降级行为（AC8）：D/BEV-160 全景落地前 = 建项目 → 进首本书读书页；
 *   D 合并后切换为整主题直接进全景。
 *
 * 方案A「原位生长 · 直接操作」（验收补充设计，原型见 prototype/BEV-159-主题管理动效-三方案.html）：
 * - 新建：行内出生——编辑卡从列表顶部高度 0 生长（260ms），创建后就地落位 + 描边脉冲
 * - 改名：双击或铅笔进入行内编辑，下划线从左展开；副作用前置告知（"保存后转为手动管理"）；
 *   重名行内校验；保存后来源 chip 带过冲弹入
 * - 移动：拖内容卡到主题卡（主路径），松手后书卡 FLIP 飞行落位（380ms）+ 目标脉冲回执；
 *   toast 带「撤销」；「⋯」菜单二级列表保留为辅路径
 * - 动效全部 transform/opacity（WAAPI，无新依赖），prefers-reduced-motion 下降级为瞬切
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ContentCard } from '@/components/ContentCard';
import { useBookStore } from '@/stores/bookStore';
import { DeleteTopicDialog } from '@/components/DeleteTopicDialog';
import { DissolveProjectDialog } from '@/components/Workspace/DissolveProjectDialog';
import {
  listProjects, promoteTopicToProject, dissolveProject, restoreProject,
  type ProjectSummary, type DissolveImpact,
} from '@/services/projectService';
import {
  renameTopic, createTopic,
  getLibraryCollapsedTopics, saveLibraryCollapsedTopics,
} from '@/services/bookService';
import { getPlaceholderColor } from '@/lib/cover';
import { cn } from '@/lib/utils';
import type { Book, Topic } from '@/types/book';
import {
  Sparkles, FolderKanban, Trash2, Pencil, User, FolderInput, Check, X, ChevronRight,
} from 'lucide-react';

const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const UNCLASSIFIED = '__none__';

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface TopicsViewProps {
  /** 原始全集：用于「每组未筛选总数」与「空组判定」，不受筛选影响 */
  books: Book[];
  topics: Topic[];
  /** 父级已筛选 + 已排序的渲染集（共享 search/状态/类型筛选 + 排序，BEV-185）。
   *  分桶到各主题即「组内排序」；无命中的组按 filtering 决定隐藏/占位 */
  filteredBooks: Book[];
  /** 是否有筛选生效（search / 状态 / 类型 任一）：决定空组隐藏 vs 显示拖入占位 */
  filtering: boolean;
  onOpenBook: (bookId: string, projectId?: string) => void;
  /** BEV-190：主题「深入研究」→ 画布主壳（传入则替代旧「进首本书/全景」路径） */
  onOpenTopicCanvas?: (projectId: string) => void;
  onRemoveBook: (id: string) => void;
  onReanalyzeBook: (id: string) => void;
  onMoveToTopic: (bookId: string, topicId: string | null) => void;
  /** 「新建主题并移入」：弹窗由父级承载 */
  onNewTopicAndMove: (bookId: string) => void;
  /** 删除主题：父级负责调服务 + 回填书籍状态（书回未归类、解除钉住） */
  onDeleteTopic: (topicId: string) => void;
  /** 「新建主题」触发态由父级承载——按钮已移到 Tab 行（只在主题视图出现） */
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
  /** 改名/新建等主题写操作后通知父级刷新 topics */
  onTopicsChanged: () => void;
}

/** 来源标识 chip（AC9）：声明的是保护状态而非出处——'user' = 手动管理（AI 不覆盖） */
function SourceChip({ source }: { source: Topic['source'] }) {
  return source === 'user' ? (
    <span data-source-chip className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-violet-700 dark:text-violet-300 bg-violet-500/10 rounded-full px-2 py-0.5">
      <User className="h-2.5 w-2.5" /> 手动管理
    </span>
  ) : (
    <span data-source-chip className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-muted-foreground bg-muted rounded-full px-2 py-0.5">
      <Sparkles className="h-2.5 w-2.5" /> AI 自动归类
    </span>
  );
}

/** 方案A · 新建主题行内出生卡：高度 0 生长进场，Enter 创建 / Esc 取消 / 空内容失焦自动消失 */
function NewTopicInlineCard({
  topics, onCancel, onCreated,
}: {
  topics: Topic[];
  onCancel: () => void;
  onCreated: (topic: Topic) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || prefersReducedMotion()) return;
    const h = el.offsetHeight;
    el.style.overflow = 'hidden';
    const anim = el.animate(
      [{ height: '0px', opacity: 0 }, { height: `${h}px`, opacity: 1 }],
      { duration: 260, easing: EASE_OUT },
    );
    anim.onfinish = () => { el.style.overflow = ''; };
    return () => anim.cancel();
  }, []);

  const trimmed = name.trim();
  const dup = !!trimmed && topics.some(t => t.name.toLowerCase() === trimmed.toLowerCase());

  const submit = async () => {
    if (!trimmed) { onCancel(); return; }
    if (dup || busy) return;
    setBusy(true);
    try {
      const topic = await createTopic(trimmed);
      onCreated(topic);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
      setBusy(false);
    }
  };

  return (
    <div ref={cardRef} className="rounded-2xl border border-primary ring-[3px] ring-primary/10 bg-card p-4">
      <div className="flex items-center gap-2.5">
        <span className="w-2 h-2 rounded-full bg-primary/30 shrink-0" />
        <input
          autoFocus
          value={name}
          onChange={e => setName(e.target.value)}
          maxLength={20}
          placeholder="输入主题名，如：注意力与睡眠"
          className="flex-1 min-w-0 text-[14.5px] font-[650] tracking-[-0.01em] bg-transparent outline-none placeholder:text-muted-foreground/50 placeholder:font-medium"
          onKeyDown={e => {
            if (e.key === 'Enter') void submit();
            if (e.key === 'Escape') onCancel();
          }}
          onBlur={() => setTimeout(() => { if (!name.trim()) onCancel(); }, 120)}
        />
        <SourceChip source="user" />
      </div>
      <p className={cn(
        'text-[11.5px] mt-2 pl-5',
        dup ? 'text-destructive font-medium' : 'text-muted-foreground/70',
      )}>
        {dup
          ? `已有同名主题「${trimmed}」，换个名字吧`
          : 'Enter 创建 · Esc 取消，新建主题由你手动管理，AI 不会解散或改名'}
      </p>
    </div>
  );
}

/** 方案A · 主题改名行内编辑器：下划线从左展开 + 重名校验 + 副作用前置告知 */
function TopicRenameEditor({
  topic, topics, onCancel, onSave,
}: {
  topic: Topic;
  topics: Topic[];
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [value, setValue] = useState(topic.name);
  const [lineOn, setLineOn] = useState(false);

  useEffect(() => {
    const id = requestAnimationFrame(() => setLineOn(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const trimmed = value.trim();
  const dup = !!trimmed && topics.some(o => o.id !== topic.id && o.name.toLowerCase() === trimmed.toLowerCase());
  const noop = !trimmed || trimmed === topic.name;

  const commit = () => {
    if (noop) { onCancel(); return; }
    if (dup) return;
    onSave(trimmed);
  };

  return (
    <div className="flex-1 min-w-0 max-w-[340px] animate-in fade-in-0 slide-in-from-bottom-1 duration-150">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <input
            autoFocus
            value={value}
            onChange={e => setValue(e.target.value)}
            maxLength={20}
            className="w-full text-[14.5px] font-[650] tracking-[-0.01em] bg-transparent outline-none pb-1"
            onKeyDown={e => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') onCancel();
            }}
            onBlur={() => setTimeout(() => { if (noop || dup) onCancel(); else commit(); }, 120)}
          />
          <div className={cn(
            'h-[1.5px] bg-primary origin-left transition-transform duration-300 ease-out',
            lineOn ? 'scale-x-100' : 'scale-x-0',
          )} />
        </div>
        <button
          title="保存（Enter）"
          disabled={dup}
          onMouseDown={e => { e.preventDefault(); commit(); }}
          className="w-6 h-6 flex items-center justify-center rounded-md bg-primary text-primary-foreground disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          title="取消（Esc）"
          onMouseDown={e => { e.preventDefault(); onCancel(); }}
          className="w-6 h-6 flex items-center justify-center rounded-md bg-muted text-muted-foreground shrink-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* 副作用前置告知（方案A）：状态变化要在动作发生前看见，而不是事后 toast 惊讶 */}
      <p className={cn(
        'text-[11.5px] mt-1',
        dup ? 'text-destructive font-medium' : 'text-muted-foreground/70',
      )}>
        {dup
          ? `已有同名主题「${trimmed}」`
          : topic.source === 'ai'
            ? '保存后此主题转为手动管理，AI 不再自动调整它'
            : '此主题已是手动管理'}
      </p>
    </div>
  );
}

export function TopicsView({
  books, topics, filteredBooks, filtering,
  onOpenBook, onOpenTopicCanvas, onRemoveBook, onReanalyzeBook,
  onMoveToTopic, onNewTopicAndMove, onDeleteTopic,
  creating, onCreatingChange, onTopicsChanged,
}: TopicsViewProps) {
  // BEV-189：分类动效状态——暂存区极光呼吸 / slot-in 落组 / 新分组生长扫光
  const classifyingIds = useBookStore(s => s.classifyingIds);
  const arrivedIds = useBookStore(s => s.arrivedIds);
  const bornTopicIds = useBookStore(s => s.bornTopicIds);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [dissolveId, setDissolveId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // 分组折叠态（BEV-185）：Set 内为「已折叠」的分组键（topic.id / 未归类用 UNCLASSIFIED），持久化到 settings
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => { getLibraryCollapsedTopics().then(ids => setCollapsed(new Set(ids))).catch(() => {}); }, []);
  const toggleCollapse = useCallback((key: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      void saveLibraryCollapsedTopics([...next]);
      return next;
    });
  }, []);
  // 删除主题确认（仅非空主题；空主题直接删，有项目的主题入口隐藏）
  const [deleteTarget, setDeleteTarget] = useState<{ topic: Topic; count: number } | null>(null);
  // 拖拽态：draggingId = 正在拖的书（全部主题卡点亮可投放）；dragOver = 悬停的目标（高亮 + 移入提示）
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  // ── 方案A 动效底座（WAAPI，无新依赖）────────────────────────────────────
  // FLIP：书卡在两次渲染间的位置差 → 反向位移后归位（"飞行落位"）。
  // 位置以容器为参照记录，滚动不会产生假位移。
  const rootRef = useRef<HTMLDivElement>(null);
  const bookEls = useRef(new Map<string, HTMLElement>());
  const topicEls = useRef(new Map<string, HTMLElement>());
  const prevRects = useRef(new Map<string, { left: number; top: number }>());
  const pendingPulse = useRef<string | null>(null);     // 移动落地后目标主题的"收到"脉冲
  const pendingNewTopic = useRef<string | null>(null);  // 新建后新卡落位动画
  const pendingChipPop = useRef<string | null>(null);   // 改名后来源 chip 弹入

  const registerBookEl = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) bookEls.current.set(id, el);
    else bookEls.current.delete(id);
  }, []);
  const registerTopicEl = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) topicEls.current.set(id, el);
    else topicEls.current.delete(id);
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = prefersReducedMotion();

    // 用 offsetTop/offsetLeft 链测量布局坐标：它不包含 transform，
    // 飞行动画进行中的重渲染（如拖拽 dragover）不会读到中间帧，从而不会反复触发假动画
    const layoutPos = (el: HTMLElement) => {
      let x = 0, y = 0;
      let n: HTMLElement | null = el;
      while (n && n !== root) {
        x += n.offsetLeft;
        y += n.offsetTop;
        n = n.offsetParent as HTMLElement | null;
      }
      return { left: x, top: y };
    };

    const moves: Array<{ el: HTMLElement; dx: number; dy: number }> = [];
    const nextRects = new Map<string, { left: number; top: number }>();
    bookEls.current.forEach((el, id) => {
      const after = layoutPos(el);
      nextRects.set(id, after);
      const before = prevRects.current.get(id);
      if (!before) return;
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) moves.push({ el, dx, dy });
    });
    prevRects.current = nextRects;

    if (!reduced) {
      moves.forEach(({ el, dx, dy }) => {
        el.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: 380, easing: EASE_OUT },
        );
      });
    }

    if (pendingPulse.current) {
      const el = topicEls.current.get(pendingPulse.current);
      pendingPulse.current = null;
      if (el && !reduced) {
        el.animate([
          { boxShadow: '0 0 0 0 rgba(99,102,241,0)' },
          { boxShadow: '0 0 0 5px rgba(99,102,241,0.14)' },
          { boxShadow: '0 0 0 0 rgba(99,102,241,0)' },
        ], { duration: 650, easing: 'ease-out' });
      }
    }

    if (pendingNewTopic.current) {
      const el = topicEls.current.get(pendingNewTopic.current);
      if (el) {
        pendingNewTopic.current = null;
        if (!reduced) {
          el.animate(
            [{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }],
            { duration: 240, easing: EASE_OUT },
          );
        }
      }
    }

    if (pendingChipPop.current) {
      const host = topicEls.current.get(pendingChipPop.current);
      pendingChipPop.current = null;
      const chip = host?.querySelector<HTMLElement>('[data-source-chip]');
      if (chip && !reduced) {
        chip.animate([
          { transform: 'scale(0.6)', opacity: 0 },
          { transform: 'scale(1.08)', opacity: 1, offset: 0.7 },
          { transform: 'scale(1)', opacity: 1 },
        ], { duration: 320, easing: EASE_OUT });
      }
    }
  });

  const refreshProjects = useCallback(async () => {
    setProjects(await listProjects());
  }, []);
  useEffect(() => { void refreshProjects(); }, [refreshProjects]);

  // 分桶：渲染用 filteredBooks（父级已筛序），总数/空组判定用原始 books（未筛选）。
  const rows = useMemo(() => topics.map(topic => ({
    topic,
    books: filteredBooks.filter(b => b.topicId === topic.id),
    total: books.filter(b => b.topicId === topic.id).length,
    project: projects.find(p => p.kind === 'research' && p.sourceTopicId === topic.id) ?? null,
  // 有筛选生效时无命中的主题整卡隐藏；无筛选时空主题保留（显示移入引导，AC10）
  })).filter(r => (filtering ? r.books.length > 0 : true)), [topics, books, filteredBooks, projects, filtering]);

  // BEV-189：分类中的书进顶部暂存区，不落「未归类」——未归类只收 AI 明确无法识别的书
  const classifying = useMemo(
    () => filteredBooks.filter(b => classifyingIds.has(b.id)),
    [filteredBooks, classifyingIds],
  );
  const unclassified = useMemo(
    () => filteredBooks.filter(b => b.topicId == null && !classifyingIds.has(b.id)),
    [filteredBooks, classifyingIds],
  );

  // 「展开研究 / 深入研究」：复用 BEV-176 升级逻辑（一主题一项目幂等）。
  // BEV-190 阶段一：ensure 项目后进画布主壳（静默创建，无需用户感知「升级」动作）；
  // 未接入画布主壳的旧调用方保留进首本书的降级路径。
  const expand = useCallback(async (topicId: string, firstBookId: string | null) => {
    try {
      const r = await promoteTopicToProject(topicId);
      await refreshProjects();
      if (onOpenTopicCanvas) {
        onOpenTopicCanvas(r.id);
        return;
      }
      if (r.created) toast.success(`已升级为研究项目「${r.name}」`);
      const target = firstBookId
        ?? (await listProjects()).find(p => p.id === r.id)?.sourceBookIds[0]
        ?? null;
      if (target) onOpenBook(target, r.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '升级失败，请重试');
    }
  }, [refreshProjects, onOpenBook, onOpenTopicCanvas]);

  const handleConfirmDissolve = useCallback(async (impact: DissolveImpact) => {
    setDissolveId(null);
    await dissolveProject(impact.projectId);
    await refreshProjects();
    toast(`已解散「${impact.name}」`, {
      duration: 3000,
      action: {
        label: '撤销',
        onClick: async () => { await restoreProject(impact.projectId); await refreshProjects(); },
      },
    });
  }, [refreshProjects]);

  // ── 新建（方案A 行内出生）──────────────────────────────────────────────
  const handleCreated = useCallback((topic: Topic) => {
    onCreatingChange(false);
    pendingNewTopic.current = topic.id;
    onTopicsChanged();
    toast.success(`已新建主题「${topic.name}」· 把内容移进来吧`);
  }, [onCreatingChange, onTopicsChanged]);

  // ── 改名（方案A 行内编辑）──────────────────────────────────────────────
  const handleRenameSave = useCallback(async (topic: Topic, name: string) => {
    setRenamingId(null);
    try {
      await renameTopic(topic.id, name);
      pendingChipPop.current = topic.id;
      onTopicsChanged();
      toast.success(topic.source === 'ai'
        ? `已改名为「${name}」· 此主题转为手动管理`
        : `已改名为「${name}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改名失败，请重试');
    }
  }, [onTopicsChanged]);

  // ── 移动（方案A 拖拽主路径）────────────────────────────────────────────
  const handleDrop = useCallback((zoneId: string) => (e: React.DragEvent) => {
    e.preventDefault();
    const bookId = e.dataTransfer.getData('text/plain');
    setDragOver(null);
    setDraggingId(null);
    if (!bookId) return;
    const targetId = zoneId === UNCLASSIFIED ? null : zoneId;
    const book = books.find(b => b.id === bookId);
    if (!book || book.topicId === targetId) return; // 拖回原主题 = 无操作
    pendingPulse.current = zoneId;
    onMoveToTopic(bookId, targetId);
  }, [books, onMoveToTopic]);

  const dropZoneProps = useCallback((zoneId: string) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDragOver(zoneId);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setDragOver(prev => (prev === zoneId ? null : prev));
      }
    },
    onDrop: handleDrop(zoneId),
  }), [handleDrop]);

  /** 可拖拽的内容卡包装：dragstart 记 bookId，拖动中原卡半透明、克隆拖影跟随指针 */
  const draggableBook = (b: Book) => (
    <div
      key={b.id}
      ref={registerBookEl(b.id)}
      draggable
      onDragStart={e => {
        e.dataTransfer.setData('text/plain', b.id);
        e.dataTransfer.effectAllowed = 'move';
        // 自定义拖影（方案A「卡片被拖着走」）：WKWebView 的默认拖拽快照不可靠，
        // 且原卡随后会变半透明——克隆一张实底卡片作为跟手影像，下一帧即可移除
        const src = e.currentTarget as HTMLElement;
        const rect = src.getBoundingClientRect();
        const ghost = src.cloneNode(true) as HTMLElement;
        ghost.style.position = 'fixed';
        ghost.style.top = '-1000px';
        ghost.style.left = '-1000px';
        ghost.style.width = `${rect.width}px`;
        ghost.style.margin = '0';
        ghost.style.pointerEvents = 'none';
        ghost.classList.add('bg-card', 'border', 'border-border', 'shadow-xl', 'rounded-xl');
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
        requestAnimationFrame(() => {
          ghost.remove();
          setDraggingId(b.id);
        });
      }}
      onDragEnd={() => { setDraggingId(null); setDragOver(null); }}
      className={cn(
        'cursor-grab active:cursor-grabbing transition-opacity duration-150',
        draggingId === b.id && 'opacity-30',
      )}
    >
      <ContentCard
        book={b}
        onOpen={onOpenBook}
        onRemove={onRemoveBook}
        onReanalyze={onReanalyzeBook}
        topics={topics}
        onMoveToTopic={onMoveToTopic}
        onNewTopicAndMove={onNewTopicAndMove}
        showPin
        compact
        arriving={arrivedIds.has(b.id)}
      />
    </div>
  );

  /** 拖拽中悬停目标时的「移入」提示 chip */
  const dropHint = (label: string) => (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary bg-primary/10 rounded-full px-2.5 py-1 shrink-0">
      <FolderInput className="h-3 w-3" /> {label}
    </span>
  );

  return (
    <div ref={rootRef} className="space-y-4">
      {/* 方案A：新建主题行内出生卡（出现在它将来的位置——列表顶部）。
          触发按钮已移到 Tab 行（BookshelfPage），故此处不再有工具栏 */}
      {creating && (
        <NewTopicInlineCard
          topics={topics}
          onCancel={() => onCreatingChange(false)}
          onCreated={handleCreated}
        />
      )}

      {/* BEV-189 暂存区：刚导入、AI 分类中的书停在这里（极光呼吸），不进未归类；清空后整区消失 */}
      {classifying.length > 0 && (
        <div className="rounded-2xl border-[1.5px] border-dashed border-[#5e5ce6]/45 bg-[#5e5ce6]/[0.03] p-4">
          <div className="flex items-center gap-2 mb-2.5 text-[13px] font-[650] text-[#5e5ce6]">
            <span className="w-[7px] h-[7px] rounded-full bg-[#5e5ce6] animate-pulse" />
            刚导入 · AI 分类中
          </div>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(232px, 1fr))' }}>
            {classifying.map(b => (
              <ContentCard
                key={b.id}
                book={b}
                onOpen={onOpenBook}
                compact
                classifying
              />
            ))}
          </div>
        </div>
      )}

      {/* 主题卡列表 */}
      {rows.map(({ topic, books: topicBooks, total, project }) => (
        <div
          key={topic.id}
          ref={registerTopicEl(topic.id)}
          {...dropZoneProps(topic.id)}
          className={cn(
            'rounded-2xl border bg-card p-4 transition-colors duration-200',
            dragOver === topic.id
              ? 'border-primary bg-primary/[0.03] ring-[3px] ring-primary/10'
              : draggingId ? 'border-primary/40' : 'border-border',
            // BEV-189：AI 刚新建的主题——分组生长 + 一次性极光扫光
            bornTopicIds.has(topic.id) && 'group-born group-shine',
          )}
        >
          <div className="flex items-center gap-2.5 mb-1">
            <button
              title={collapsed.has(topic.id) ? '展开' : '折叠'}
              onClick={() => toggleCollapse(topic.id)}
              className="w-5 h-5 -ml-1 flex items-center justify-center rounded text-muted-foreground/50 hover:text-foreground hover:bg-muted transition-colors shrink-0"
            >
              <ChevronRight className={cn('h-4 w-4 transition-transform', !collapsed.has(topic.id) && 'rotate-90')} />
            </button>
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: getPlaceholderColor(topic.name) }}
            />
            {renamingId === topic.id ? (
              <TopicRenameEditor
                topic={topic}
                topics={topics}
                onCancel={() => setRenamingId(null)}
                onSave={name => void handleRenameSave(topic, name)}
              />
            ) : (
              <span
                className="text-[14.5px] font-[650] tracking-[-0.01em] truncate"
                title="双击改名"
                onDoubleClick={() => setRenamingId(topic.id)}
              >
                {topic.name}
              </span>
            )}
            <span className="text-[12px] text-muted-foreground tabular-nums shrink-0">{total} 项</span>
            <SourceChip source={topic.source} />
            {/* BEV-189：AI 刚创建的主题——「新」角标，2s 后随 bornTopicIds 清除 */}
            {bornTopicIds.has(topic.id) && (
              <span className="chip-stamp text-[9px] font-bold text-violet-600 dark:text-violet-400 bg-violet-500/12 rounded px-1.5 py-px shrink-0">新</span>
            )}
            {renamingId !== topic.id && (
              <>
                <button
                  title="改名"
                  onClick={() => setRenamingId(topic.id)}
                  className="w-7 h-7 flex items-center justify-center rounded-lg text-muted-foreground/60 hover:text-foreground hover:bg-muted transition-colors shrink-0"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                {/* 删除主题：空主题直接删；非空主题弹确认；有活跃项目的主题入口隐藏（先解散项目） */}
                {!project && (
                  <button
                    title="删除主题"
                    onClick={() => total === 0
                      ? onDeleteTopic(topic.id)
                      : setDeleteTarget({ topic, count: total })}
                    className="w-7 h-7 flex items-center justify-center rounded-lg text-muted-foreground/60 hover:text-destructive hover:bg-destructive/10 transition-colors shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
            {dragOver === topic.id && dropHint(`移入「${topic.name}」`)}

            {/* 研究入口（AC2/AC8）：有活项目 = 进入项目 + 解散；有内容 = 展开研究；空主题无按钮（AC10） */}
            <div className="ml-auto flex items-center gap-1.5 shrink-0">
              {project ? (
                <>
                  <button
                    onClick={() => {
                      // BEV-190：已有项目 → 直接进画布主壳；未接入时保留旧「进入项目」路径
                      if (onOpenTopicCanvas) { onOpenTopicCanvas(project.id); return; }
                      const t = project.sourceBookIds[0] ?? topicBooks[0]?.id;
                      if (t) onOpenBook(t, project.id);
                    }}
                    className="inline-flex items-center gap-1.5 text-[12px] font-bold rounded-lg px-3 py-1.5 bg-emerald-600 text-white hover:bg-emerald-600/90 transition-colors"
                  >
                    <FolderKanban className="h-3.5 w-3.5" /> {onOpenTopicCanvas ? '深入研究 →' : '进入项目 →'}
                  </button>
                  <button
                    title="解散项目"
                    onClick={() => setDissolveId(project.id)}
                    className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground/60 hover:text-destructive hover:bg-destructive/10 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              ) : total > 0 ? (
                <button
                  onClick={() => void expand(topic.id, topicBooks[0]?.id ?? null)}
                  className="inline-flex items-center gap-1.5 text-[12px] font-bold rounded-lg px-3 py-1.5 bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                >
                  <Sparkles className="h-3.5 w-3.5" /> {onOpenTopicCanvas ? '深入研究 →' : '展开研究 →'}
                </button>
              ) : null}
            </div>
          </div>

          {/* 卡体：内容卡（方案C 紧凑卡，232px 多列铺满）/ 空主题极简单行（方案A）。
              空态只一行轻提示，不展开大投放框；拖拽中变成「松手移入」并高亮。折叠时整体收起（BEV-185） */}
          {!collapsed.has(topic.id) && (
            total === 0 ? (
              <div className={cn(
                'flex items-center gap-2 text-[12px] mt-2 px-1 py-1.5 transition-colors',
                dragOver === topic.id ? 'text-primary font-medium' : 'text-muted-foreground/60',
              )}>
                <FolderInput className="h-3.5 w-3.5 opacity-70" />
                {dragOver === topic.id ? `松手移入「${topic.name}」` : '还没有内容，把书拖到这里'}
              </div>
            ) : (
              <div className="grid gap-2 mt-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(232px, 1fr))' }}>
                {topicBooks.map(draggableBook)}
              </div>
            )
          )}
        </div>
      ))}

      {/* 未归类（AC7）：兜底分组，一个不丢；无来源标识、无研究入口；同样是投放区 */}
      {unclassified.length > 0 && (
        <div
          ref={registerTopicEl(UNCLASSIFIED)}
          {...dropZoneProps(UNCLASSIFIED)}
          className={cn(
            'rounded-2xl border border-dashed p-4 transition-colors duration-200',
            dragOver === UNCLASSIFIED
              ? 'border-primary bg-primary/[0.03] ring-[3px] ring-primary/10'
              : draggingId ? 'border-primary/40' : 'border-border',
          )}
        >
          <div className="flex items-center gap-2.5 mb-1">
            <button
              title={collapsed.has(UNCLASSIFIED) ? '展开' : '折叠'}
              onClick={() => toggleCollapse(UNCLASSIFIED)}
              className="w-5 h-5 -ml-1 flex items-center justify-center rounded text-muted-foreground/50 hover:text-foreground hover:bg-muted transition-colors shrink-0"
            >
              <ChevronRight className={cn('h-4 w-4 transition-transform', !collapsed.has(UNCLASSIFIED) && 'rotate-90')} />
            </button>
            <span className="w-2 h-2 rounded-full border border-muted-foreground/40 shrink-0" />
            <span className="text-[14.5px] font-[650] tracking-[-0.01em] text-muted-foreground">未归类</span>
            <span className="text-[12px] text-muted-foreground tabular-nums">{unclassified.length} 项</span>
            <span className="text-[11.5px] text-muted-foreground/60">导入后 AI 会自动归类；也可手动拖入主题</span>
            {dragOver === UNCLASSIFIED && <span className="ml-auto">{dropHint('移回「未归类」')}</span>}
          </div>
          {!collapsed.has(UNCLASSIFIED) && (
            <div className="grid gap-2 mt-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(232px, 1fr))' }}>
              {unclassified.map(draggableBook)}
            </div>
          )}
        </div>
      )}

      {/* 筛选无命中（搜索 / 状态 / 类型）：分组态整体空集 */}
      {filtering && rows.length === 0 && unclassified.length === 0 && (
        <div className={cn('flex flex-col items-center justify-center gap-2 py-16 text-muted-foreground')}>
          <p className="text-sm">没有符合当前条件的内容</p>
        </div>
      )}

      <DissolveProjectDialog
        projectId={dissolveId}
        open={dissolveId !== null}
        onOpenChange={o => { if (!o) setDissolveId(null); }}
        onConfirm={handleConfirmDissolve}
      />
      <DeleteTopicDialog
        topic={deleteTarget?.topic ?? null}
        count={deleteTarget?.count ?? 0}
        open={deleteTarget !== null}
        onOpenChange={o => { if (!o) setDeleteTarget(null); }}
        onConfirm={() => {
          if (deleteTarget) {
            onDeleteTopic(deleteTarget.topic.id);
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}
