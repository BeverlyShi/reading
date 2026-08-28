/**
 * LibrarySidebar — 单界面壳的常驻内容库侧栏（界面重构 · 批1；批2 加管理交互）
 *
 * 内容库不再是一个 tab 页，而是常驻左栏：主题树 / 书籍扁平列表、搜索、导入、收起。
 * 数据全部来自既有通道（bookStore + bookService.getAllTopics + projectService），不新开数据面。
 * - 点主题名 → 先 ensure 该主题的项目（promoteTopicToProject，一主题一项目幂等），再交父级开画布；
 *   与内容库旧版「深入研究」同一条链路。
 * - 点书名 → 交父级开阅读器。
 * - 收起态由外壳（App）持有并持久化：整栏宽度收到 0，展开按钮浮在主舞台左上角。
 *
 * 批2 的管理能力（全部走服务层 + store，组件不碰库）：主题右键重命名/删除、书籍右键删除、
 * 拖书换主题、头部新建主题。删掉「正开着的那本书 / 那个主题」时把主舞台推回空白态。
 *
 * 大纲页（批4）：主题行 hover 的大纲按钮与右键「查看大纲」两个入口，把整栏切成 mode='outline'
 * （同「主题树 ↔ 书籍列表」的切法），本体在 OutlineView。整栏宽度可拖（240~480px，记在本地）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  BookPlus, ChevronRight, Folder, FolderOpen, FolderPlus, Inbox, ListTree, PanelLeftClose, Search,
  Settings,
} from 'lucide-react';
import { useBookStore } from '@/stores/bookStore';
import { createTopic, deleteTopic, getAllTopics, moveBookToTopic, renameTopic } from '@/services/bookService';
import { listProjects, promoteTopicToProject, type ProjectSummary } from '@/services/projectService';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import { OutlineView } from './OutlineView';
import { WikiSection } from './WikiSection';
import { getPlaceholderColor } from '@/lib/cover';
import { cn } from '@/lib/utils';
import type { Book, Topic } from '@/types/book';

const INBOX = '__inbox';

/** 整栏宽度：默认 240（旧的 w-60），上限 480——再宽就该考虑主舞台够不够用了 */
const WIDTH_KEY = 'sidebar.width';
const WIDTH_MIN = 240;
const WIDTH_MAX = 480;

function clampWidth(px: number): number {
  return Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(px)));
}

/** 待确认的破坏性操作（删主题 / 删书共用一枚确认弹窗） */
type Pending =
  | { kind: 'topic'; topic: Topic; count: number }
  | { kind: 'book'; book: Book };

interface LibrarySidebarProps {
  /** 收起态由外壳持有：整栏宽度收到 0，展开按钮浮在主舞台左上角（见 App） */
  collapsed: boolean;
  onCollapse: () => void;
  /** 当前主舞台停在哪个项目画布（用于主题行高亮） */
  activeProjectId?: string;
  /** 当前主舞台停在哪本书的阅读器（用于书籍行高亮） */
  activeBookId?: string;
  /** ＋：打开导入面板（弹窗挂在 App，两个入口共用一个实例） */
  onImport: () => void;
  /** API 设置入口（旧 52px 导航栏退役后迁到这里） */
  onOpenSettings: () => void;
  /** 主题 → 主题画布（项目已 ensure） */
  onOpenTopicCanvas: (projectId: string) => void;
  /** 书 → 阅读器 */
  onOpenBook: (bookId: string) => void;
  /** wiki 页 → wiki 阅读/编辑页 */
  onOpenWikiPage: (rel: string) => void;
  /** 当前主舞台停在哪一页 wiki（用于 wiki 行高亮） */
  activeWikiRel?: string;
  /** 删掉的正是主舞台开着的书/主题时，把舞台推回空白态 */
  onGoHome: () => void;
}

/** 原位编辑输入框：autofocus + 全选，Enter/blur 确认、Esc 取消，trim 后为空视为取消 */
function InlineNameInput({ defaultValue = '', placeholder, onCommit, onCancel }: {
  defaultValue?: string;
  placeholder?: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  // Esc 取消后紧跟的 blur、Enter 确认后的 blur 都会再触发一次——只认第一次
  const done = useRef(false);
  const finish = (raw: string) => {
    if (done.current) return;
    done.current = true;
    const name = raw.trim();
    if (name) onCommit(name); else onCancel();
  };
  return (
    <input
      autoFocus
      defaultValue={defaultValue}
      placeholder={placeholder}
      onFocus={e => e.currentTarget.select()}
      onClick={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === 'Enter') finish(e.currentTarget.value);
        else if (e.key === 'Escape') { done.current = true; onCancel(); }
      }}
      onBlur={e => finish(e.currentTarget.value)}
      className="flex-1 min-w-0 bg-transparent outline-none border-b border-primary/50 text-[13px] leading-none py-0.5"
    />
  );
}

/**
 * 树里的书籍行：连线 + 书名。
 * 连线几何跟着主题行走——主题行 px-2(8) + chevron(10) + gap(6) = 文件夹图标从 24 起、宽 16，
 * 水平中心正好在 32px；竖线就落在这条中线上垂下，每行在垂直中心(15px)引出 8px 横枝到书名。
 */
function BookRow({ book, last, active, dragging, onClick, onPointerDown }: {
  book: Book;
  last: boolean;
  active: boolean;
  dragging: boolean;
  onClick: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      onClick={onClick}
      onPointerDown={onPointerDown}
      title={book.title}
      className={cn(
        'relative flex items-center h-[30px] pl-11 pr-2 rounded-md cursor-pointer text-xs whitespace-nowrap overflow-hidden',
        active ? 'text-primary bg-primary/10 font-semibold' : 'text-muted-foreground hover:bg-muted',
        dragging && 'opacity-40',
      )}
    >
      {/* 最后一行的竖线只画到横枝处 */}
      <span
        className="absolute left-8 top-0 w-px bg-border"
        style={last ? { height: 15 } : { bottom: 0 }}
      />
      <span className="absolute left-8 top-[15px] w-2 h-px bg-border" />
      <span className="truncate">《{book.title}》</span>
    </div>
  );
}

/**
 * 主题行 / 未整理行：chevron + 文件夹图标 + 名称（改名时名称原位换成输入框；同时是拖拽投放区）。
 * 给了 onOutline 的行在 hover 时右端浮出大纲按钮（改名中不出，免得挤掉输入框）。
 */
function GroupRow({ name, icon, active, open, dropZone, dragOver, editing, onToggle, onClick, onRename, onRenameCancel, onOutline }: {
  name: string;
  icon: React.ReactNode;
  active: boolean;
  open: boolean;
  dropZone: string;
  dragOver: boolean;
  editing?: boolean;
  onToggle: () => void;
  onClick?: () => void;
  onRename?: (name: string) => void;
  onRenameCancel?: () => void;
  onOutline?: () => void;
}) {
  return (
    <div
      onClick={editing ? undefined : (onClick ?? onToggle)}
      title={name}
      data-drop-zone={dropZone}
      className={cn(
        'group flex items-center gap-1.5 h-[30px] px-2 rounded-md cursor-pointer text-[13px] whitespace-nowrap overflow-hidden',
        active ? 'text-primary bg-primary/10 font-semibold' : 'text-foreground hover:bg-muted',
        dragOver && 'bg-primary/10 ring-1 ring-primary',
      )}
    >
      <button
        onClick={e => { e.stopPropagation(); onToggle(); }}
        className="w-2.5 h-2.5 shrink-0 flex items-center justify-center text-muted-foreground/70"
      >
        <ChevronRight className={cn('h-2.5 w-2.5 transition-transform', open && 'rotate-90')} />
      </button>
      <span className="w-4 h-4 shrink-0 flex items-center justify-center">{icon}</span>
      {editing && onRename && onRenameCancel
        ? <InlineNameInput defaultValue={name} onCommit={onRename} onCancel={onRenameCancel} />
        : <span className="truncate">{name}</span>}
      {onOutline && !editing && (
        <button
          onClick={e => { e.stopPropagation(); onOutline(); }}
          title="查看大纲"
          className="ml-auto shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground"
        >
          <ListTree className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return <div className="h-[30px] flex items-center px-2 text-xs text-muted-foreground/70">{text}</div>;
}

/** 头部图标按钮（Tooltip 提示；TooltipTrigger 自身就渲染 button，不再套一层） */
function IconAction({ label, onClick, children }: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        onClick={onClick}
        className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function LibrarySidebar({
  collapsed, onCollapse, activeProjectId, activeBookId, activeWikiRel,
  onImport, onOpenSettings, onOpenTopicCanvas, onOpenBook, onOpenWikiPage, onGoHome,
}: LibrarySidebarProps) {
  const books = useBookStore(s => s.books);
  const loadBooks = useBookStore(s => s.loadBooks);
  const removeBook = useBookStore(s => s.removeBook);
  const patchBook = useBookStore(s => s.patchBook);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'topic' | 'book' | 'outline'>('topic');
  // 大纲页看的是哪个主题（名字从 topics 现取，改过名也跟着变）
  const [outlineTopicId, setOutlineTopicId] = useState<string | null>(null);
  // 展开态：只记「被展开」的组（缺省 = 收起），搜索中一律强制展开
  const [opened, setOpened] = useState<Set<string>>(new Set());
  // 批2：原位编辑（改名的主题 / 新建主题行）、待确认的删除、拖拽中的书与悬停投放区
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  // 批4：整栏宽度（跨会话记住）与「正在拖右缘」——拖的时候把宽度过渡关掉，否则跟手感全无
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || WIDTH_MIN));
  const [resizing, setResizing] = useState(false);

  useEffect(() => { void loadBooks(); }, [loadBooks]);

  const refreshTopics = useCallback(() => { getAllTopics().then(setTopics).catch(() => {}); }, []);
  // 主题随书变化刷新（导入后 AI 聚类可能长出新主题）
  useEffect(() => { refreshTopics(); }, [books, refreshTopics]);

  const refreshProjects = useCallback(async () => {
    setProjects(await listProjects().catch(() => []));
  }, []);
  useEffect(() => { void refreshProjects(); }, [refreshProjects]);

  const toggleGroup = useCallback((key: string) => {
    setOpened(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  // 当前画布对应哪个主题：projectId → sourceTopicId（主题行高亮）
  const activeTopicId = useMemo(() => {
    if (!activeProjectId) return null;
    return projects.find(p => p.id === activeProjectId)?.sourceTopicId ?? null;
  }, [projects, activeProjectId]);

  const openTopic = useCallback(async (topicId: string) => {
    try {
      const r = await promoteTopicToProject(topicId);
      await refreshProjects();
      onOpenTopicCanvas(r.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '打开主题失败，请重试');
    }
  }, [refreshProjects, onOpenTopicCanvas]);

  const openOutline = useCallback((topicId: string) => {
    setOutlineTopicId(topicId);
    setMode('outline');
  }, []);

  // ── 拖右缘调宽 ──────────────────────────────────────────────────────────
  // 和拖书换主题同一套指针事件（Tauri 原生拖放接管了 HTML5 DnD，见下方注释）。
  // 宽度落 localStorage，与收起态（外壳持有）各记各的。
  const beginResize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setResizing(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    let latest = width;
    const move = (ev: PointerEvent) => {
      latest = clampWidth(ev.clientX);
      setWidth(latest);
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setResizing(false);
      localStorage.setItem(WIDTH_KEY, String(latest));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
  };

  // ── 主题管理（改名 / 新建 / 删除）────────────────────────────────────────
  // 改名只改 topics.name：主题升级出的 project 名是升级那一刻的快照，旧链路（TopicsView）
  // 同样不回写，这里保持一致，不额外发明同步。
  const handleRename = useCallback(async (topic: Topic, name: string) => {
    setRenamingId(null);
    if (name === topic.name) return;
    try {
      await renameTopic(topic.id, name);
      refreshTopics();
      toast.success(topic.source === 'ai'
        ? `已改名为「${name}」· 此主题转为手动管理`
        : `已改名为「${name}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改名失败，请重试');
    }
  }, [refreshTopics]);

  const handleCreate = useCallback(async (name: string) => {
    setCreating(false);
    try {
      const topic = await createTopic(name);
      refreshTopics();
      toast.success(`已新建主题「${topic.name}」· 把内容拖进来吧`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
    }
  }, [refreshTopics]);

  const startCreate = useCallback(() => {
    setMode('topic'); // 扁平视图下先切回主题视图，否则新建行没处落
    setCreating(true);
  }, []);

  // 删主题 = 连书一起删（书走 removeBook，摘录/划线等子表由服务层连带清理），再删主题记录
  const doDeleteTopic = useCallback(async (topic: Topic) => {
    const victims = books.filter(b => b.topicId === topic.id);
    const wasActive = activeTopicId === topic.id;
    try {
      for (const b of victims) await removeBook(b.id);
      await deleteTopic(topic.id);
      refreshTopics();
      await refreshProjects();
      // 大纲页正看着这个主题：它没了，退回主题树
      if (outlineTopicId === topic.id) { setOutlineTopicId(null); setMode('topic'); }
      if (wasActive) onGoHome();
      toast.success(`已删除主题「${topic.name}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除主题失败，请重试');
    }
  }, [books, activeTopicId, outlineTopicId, removeBook, refreshTopics, refreshProjects, onGoHome]);

  const doDeleteBook = useCallback(async (book: Book) => {
    const wasActive = activeBookId === book.id;
    try {
      await removeBook(book.id);
      if (wasActive) onGoHome();
      toast.success(`已删除《${book.title}》`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败，请重试');
    }
  }, [activeBookId, removeBook, onGoHome]);

  // ── 拖拽换主题 ──────────────────────────────────────────────────────────
  //
  // 用指针事件而不是 HTML5 DnD：窗口开着 Tauri 原生拖放（dragDropEnabled=true，为的是
  // 「拖文件进对话面板导入」），wry 在 macOS 上接管了 WKWebView 的拖放回调，页面内的
  // HTML5 drop 事件根本不会触发（同款结论见退役的 TopicsView 注释）。
  const DRAG_THRESHOLD_PX = 5;
  // 越过阈值的那一次 pointerup 后浏览器仍会补一个 click——用它挡住「拖完顺手打开这本书」
  const suppressClick = useRef(false);

  /** 指针位置命中的投放区（主题行 / 未整理行） */
  const zoneAt = (x: number, y: number): string | null =>
    (document.elementFromPoint(x, y)?.closest('[data-drop-zone]') as HTMLElement | null)
      ?.dataset.dropZone ?? null;

  const commitMove = useCallback(async (book: Book, zone: string) => {
    const target = zone === INBOX ? null : zone;
    if ((book.topicId ?? null) === target) return; // 落回原处 = 无操作
    try {
      await moveBookToTopic(book.id, target);
      patchBook(book.id, { topicId: target, topicSource: 'user' });
      const name = target ? topics.find(t => t.id === target)?.name : null;
      toast.success(name ? `已移入「${name}」· 已钉住，AI 不会再挪动` : '已移回未整理');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移动失败，请重试');
    }
  }, [patchBook, topics]);

  const beginBookDrag = (book: Book) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    let started = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      document.body.style.userSelect = '';
    };
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD_PX) return;
        started = true;
        document.body.style.userSelect = 'none';
        setDraggingId(book.id);
      }
      setDragOver(zoneAt(ev.clientX, ev.clientY));
    };
    const finish = (ev: PointerEvent) => {
      cleanup();
      if (!started) return; // 没越过阈值 = 一次普通点击，交回行自己处理
      const zone = zoneAt(ev.clientX, ev.clientY);
      // 只挡紧随其后的那一次 click：落点不在原行时根本不会补 click，标记要自己清掉，
      // 否则会把用户下一次真点击也吞掉
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      setDraggingId(null);
      setDragOver(null);
      if (zone) void commitMove(book, zone);
    };
    const cancel = () => {
      cleanup();
      setDraggingId(null);
      setDragOver(null);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
  };

  const clickBook = (bookId: string) => () => {
    if (suppressClick.current) return;
    onOpenBook(bookId);
  };

  const q = query.trim().toLowerCase();
  const isOpen = useCallback((key: string) => !!q || opened.has(key), [q, opened]);
  const hit = (text: string) => text.toLowerCase().includes(q);

  // 主题树：主题名命中 → 整组；否则只留命中的书；都不命中 → 整组隐藏
  const groups = useMemo(() => {
    const rows = topics.map(topic => {
      const all = books.filter(b => b.topicId === topic.id);
      const nameHit = !q || hit(topic.name);
      return { topic, books: nameHit ? all : all.filter(b => hit(b.title)), nameHit };
    });
    return rows.filter(r => !q || r.nameHit || r.books.length > 0);
  }, [topics, books, q]);

  const inbox = useMemo(() => {
    const all = books.filter(b => b.topicId == null);
    const nameHit = !q || hit('未整理');
    return { books: nameHit ? all : all.filter(b => hit(b.title)), nameHit };
  }, [books, q]);

  const flatBooks = useMemo(
    () => books
      .filter(b => !q || hit(b.title))
      .slice()
      .sort((a, b) => a.title.localeCompare(b.title, 'zh')),
    [books, q],
  );

  const showInbox = !q || inbox.nameHit || inbox.books.length > 0;
  const treeEmpty = groups.length === 0 && !showInbox;

  /** 书籍行的右键菜单：只有「删除」一项，三处入口（树内 / 未整理 / 扁平列表）共用 */
  const withBookMenu = (book: Book, row: React.ReactNode) => (
    <ContextMenu key={book.id}>
      <ContextMenuTrigger>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-32">
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          onClick={() => setPending({ kind: 'book', book })}
        >
          删除
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );

  const treeBookRow = (b: Book, last: boolean) => withBookMenu(b, (
    <BookRow
      book={b}
      last={last}
      active={activeBookId === b.id}
      dragging={draggingId === b.id}
      onClick={clickBook(b.id)}
      onPointerDown={beginBookDrag(b)}
    />
  ));

  return (
    <aside
      style={{ width: collapsed ? 0 : width }}
      className={cn(
        'relative h-full shrink-0 flex flex-col overflow-hidden bg-background select-none',
        collapsed ? 'border-r-0' : 'border-r border-border',
        // 拖右缘时不走过渡，否则宽度追着指针慢半拍
        !resizing && 'transition-[width] duration-200',
      )}
    >
      {/* 紧凑头部：产品名 + 导入 / 新建主题 / 收起。
          pt-8 = 让开 macOS overlay 标题栏的红绿灯（窗口左上约 78×28，标题行紧贴其下方起排） */}
      <div data-tauri-drag-region className="flex items-center gap-2 px-3 pt-8 pb-2 shrink-0">
        <div className="flex-1 min-w-0 text-base font-semibold truncate">深度阅读器</div>
        <IconAction label="导入内容" onClick={onImport}><BookPlus className="h-4 w-4" /></IconAction>
        <IconAction label="新建主题" onClick={startCreate}><FolderPlus className="h-4 w-4" /></IconAction>
        <IconAction label="收起侧栏" onClick={onCollapse}><PanelLeftClose className="h-4 w-4" /></IconAction>
      </div>

      {mode === 'outline' && outlineTopicId ? (
        <OutlineView
          topicId={outlineTopicId}
          topicName={topics.find(t => t.id === outlineTopicId)?.name ?? '主题'}
          onBack={() => { setMode('topic'); setOutlineTopicId(null); }}
        />
      ) : (
        <>
        {/* 搜索：实时按标题过滤主题与书籍 */}
        <div className="relative px-3 pb-2 shrink-0">
          <Search className="absolute left-[21px] top-[9px] h-3.5 w-3.5 text-muted-foreground/70 pointer-events-none" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜索…"
            className="w-full h-8 rounded-lg bg-muted pl-[30px] pr-2.5 text-[13px] outline-none focus:ring-2 focus:ring-primary/20 placeholder:text-muted-foreground/70"
          />
        </div>

        {/* 分段切换：主题树 / 书籍扁平列表 */}
        <div className="flex gap-0.5 mx-3 mb-2 p-0.5 rounded-lg bg-muted shrink-0">
          {([
            { value: 'topic', label: '主题' },
            { value: 'book', label: '书籍' },
          ] as const).map(opt => (
            <button
              key={opt.value}
              onClick={() => setMode(opt.value)}
              className={cn(
                'flex-1 min-w-0 h-[26px] rounded-md text-xs border transition-colors',
                mode === opt.value
                  ? 'bg-background border-border text-foreground font-semibold shadow-sm'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
          {mode === 'topic' ? (
            <>
              {/* 新建主题：树顶插一行原位编辑（Enter 建、Esc/空名撤） */}
              {creating && (
                <div className="mb-0.5 flex items-center gap-1.5 h-[30px] px-2 rounded-md text-[13px]">
                  <span className="w-2.5 h-2.5 shrink-0" />
                  <span className="w-4 h-4 shrink-0 flex items-center justify-center">
                    <Folder className="h-4 w-4 text-muted-foreground/70" />
                  </span>
                  <InlineNameInput
                    placeholder="新主题"
                    onCommit={name => void handleCreate(name)}
                    onCancel={() => setCreating(false)}
                  />
                </div>
              )}

              {groups.map(({ topic, books: rows }) => {
                const active = activeTopicId === topic.id;
                return (
                  <div key={topic.id} className="mb-0.5">
                    <ContextMenu>
                      <ContextMenuTrigger>
                        <GroupRow
                          name={topic.name}
                          icon={active
                            ? <FolderOpen className="h-4 w-4" style={{ color: getPlaceholderColor(topic.name) }} />
                            : <Folder className="h-4 w-4 text-muted-foreground/70" />}
                          active={active}
                          open={isOpen(topic.id)}
                          dropZone={topic.id}
                          dragOver={dragOver === topic.id}
                          editing={renamingId === topic.id}
                          onToggle={() => toggleGroup(topic.id)}
                          onClick={() => void openTopic(topic.id)}
                          onRename={name => void handleRename(topic, name)}
                          onRenameCancel={() => setRenamingId(null)}
                          onOutline={() => openOutline(topic.id)}
                        />
                      </ContextMenuTrigger>
                      <ContextMenuContent className="w-32">
                        <ContextMenuItem onClick={() => openOutline(topic.id)}>查看大纲</ContextMenuItem>
                        <ContextMenuItem onClick={() => setRenamingId(topic.id)}>重命名</ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => setPending({
                            kind: 'topic',
                            topic,
                            count: books.filter(b => b.topicId === topic.id).length,
                          })}
                        >
                          删除
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                    {isOpen(topic.id) && rows.map((b, i) => treeBookRow(b, i === rows.length - 1))}
                  </div>
                );
              })}

              {/* 未整理（收件箱）：topicId 为空的书兜底，永远排在最后 */}
              {showInbox && (
                <div className="mt-2 pt-2 border-t border-dashed border-border">
                  <GroupRow
                    name="未整理"
                    icon={<Inbox className="h-4 w-4 text-muted-foreground/70" />}
                    active={false}
                    open={isOpen(INBOX)}
                    dropZone={INBOX}
                    dragOver={dragOver === INBOX}
                    onToggle={() => toggleGroup(INBOX)}
                  />
                  {isOpen(INBOX) && (
                    inbox.books.length === 0
                      ? <EmptyHint text="收件箱已清空" />
                      : inbox.books.map((b, i) => treeBookRow(b, i === inbox.books.length - 1))
                  )}
                </div>
              )}

              {treeEmpty && <EmptyHint text="无匹配" />}
            </>
          ) : (
            flatBooks.length === 0
              ? <EmptyHint text="无匹配" />
              : flatBooks.map(b => {
                const topicName = topics.find(t => t.id === b.topicId)?.name ?? '未整理';
                return withBookMenu(b, (
                  <div
                    onClick={clickBook(b.id)}
                    title={b.title}
                    className={cn(
                      'flex items-center gap-2 h-[30px] px-2 rounded-md cursor-pointer text-xs whitespace-nowrap overflow-hidden',
                      activeBookId === b.id
                        ? 'text-primary bg-primary/10 font-semibold'
                        : 'text-foreground hover:bg-muted',
                    )}
                  >
                    <span className="truncate">《{b.title}》</span>
                    <span className="ml-auto shrink-0 max-w-[86px] truncate text-[11px] text-muted-foreground">
                      {topicName}
                    </span>
                  </div>
                ));
              })
          )}

          {/* WIKI 分组（wiki 区域 · 批1）：自选磁盘目录里的 markdown 文件树，与书架各走各的数据面。
              主题/书籍两个视图下都在，永远排在最后 */}
          <WikiSection activeRel={activeWikiRel} onOpenPage={onOpenWikiPage} />
        </div>
        </>
      )}

      {/* 底部条：设置（从头部迁下来）；右侧留白待放 MCP 状态 */}
      <div className="h-9 shrink-0 flex items-center px-2 border-t border-border">
        <IconAction label="API 设置" onClick={onOpenSettings}><Settings className="h-4 w-4" /></IconAction>
      </div>

      {/* 右缘调宽手柄：收起态没有可拖的宽度，不渲染 */}
      {!collapsed && (
        <div
          onPointerDown={beginResize}
          title="拖动调整宽度"
          className={cn(
            'absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-primary/30',
            resizing && 'bg-primary/30',
          )}
        />
      )}

      <ConfirmDeleteDialog
        open={pending !== null}
        title={pending?.kind === 'topic'
          ? `删除主题「${pending.topic.name}」？`
          : `删除《${pending?.kind === 'book' ? pending.book.title : ''}》？`}
        description={pending?.kind === 'topic'
          ? (pending.count > 0
            ? `该主题下的 ${pending.count} 本书及其摘录、划线将一并删除，此操作不可恢复。`
            : '此操作不可恢复。')
          : '该书的摘录与划线将一并删除，此操作不可恢复。'}
        onOpenChange={v => { if (!v) setPending(null); }}
        onConfirm={() => {
          if (pending?.kind === 'topic') void doDeleteTopic(pending.topic);
          else if (pending?.kind === 'book') void doDeleteBook(pending.book);
          setPending(null);
        }}
      />
    </aside>
  );
}
