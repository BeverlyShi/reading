/**
 * LibrarySidebar — 单界面壳的常驻内容库侧栏（界面重构 · 批1）
 *
 * 内容库不再是一个 tab 页，而是常驻左栏：主题树 / 书籍扁平列表、搜索、导入、收起。
 * 数据全部来自既有通道（bookStore + bookService.getAllTopics + projectService），不新开数据面。
 * - 点主题名 → 先 ensure 该主题的项目（promoteTopicToProject，一主题一项目幂等），再交父级开画布；
 *   与内容库旧版「深入研究」同一条链路。
 * - 点书名 → 交父级开阅读器。
 * - 收起态由外壳（App）持有并持久化：整栏宽度收到 0，展开按钮浮在主舞台左上角。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ChevronRight, Folder, FolderOpen, Inbox, PanelLeftClose, Plus, Search, Settings } from 'lucide-react';
import { useBookStore } from '@/stores/bookStore';
import { getAllTopics } from '@/services/bookService';
import { listProjects, promoteTopicToProject, type ProjectSummary } from '@/services/projectService';
import { getPlaceholderColor, getReadingStatus } from '@/lib/cover';
import { cn } from '@/lib/utils';
import type { Book, ReadingStatus, Topic } from '@/types/book';

const INBOX = '__inbox';

/** 认知状态阶梯（需求1 §5）：本期先按现有三态映射，「已提炼」暂借 done 位 */
const STATUS_DOT: Record<ReadingStatus, string> = {
  unread: '#c4cbd8',
  reading: '#8fa8ee',
  done: 'var(--primary)',
};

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
}

function StatusDot({ book }: { book: Book }) {
  // 未整理的书用空心点标「待分流」，不占状态阶梯（需求1 §5）
  if (book.topicId == null) {
    return <span className="w-[7px] h-[7px] rounded-full shrink-0 border border-dashed border-[#c4cbd8] bg-background" />;
  }
  return (
    <span
      className="w-[7px] h-[7px] rounded-full shrink-0"
      style={{ backgroundColor: STATUS_DOT[getReadingStatus(book)] }}
    />
  );
}

/** 树里的书籍行：肘形连接线 + 状态圆点 + 书名 */
function BookRow({ book, last, active, onClick }: {
  book: Book;
  last: boolean;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <div
      onClick={onClick}
      title={book.title}
      className={cn(
        'flex items-center gap-1.5 h-[30px] pl-2 pr-2 rounded-md cursor-pointer text-xs whitespace-nowrap overflow-hidden',
        active ? 'text-primary bg-primary/10 font-semibold' : 'text-muted-foreground hover:bg-muted',
      )}
    >
      {/* 肘线：竖线 + 横枝；最后一行竖线只画到横枝处 */}
      <span className="relative self-stretch shrink-0 w-3 ml-2.5">
        <span
          className="absolute left-0 top-0 w-px bg-border"
          style={last ? { height: 15 } : { bottom: 0 }}
        />
        <span className="absolute left-0 top-[15px] w-2 h-px bg-border" />
      </span>
      <StatusDot book={book} />
      <span className="truncate">《{book.title}》</span>
    </div>
  );
}

/** 主题行 / 未整理行：chevron + 文件夹图标 + 名称 + 数量徽标 */
function GroupRow({ name, icon, count, active, open, onToggle, onClick }: {
  name: string;
  icon: React.ReactNode;
  count: number;
  active: boolean;
  open: boolean;
  onToggle: () => void;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick ?? onToggle}
      title={name}
      className={cn(
        'flex items-center gap-1.5 h-[30px] px-2 rounded-md cursor-pointer text-[13px] whitespace-nowrap overflow-hidden',
        active ? 'text-primary bg-primary/10 font-semibold' : 'text-foreground hover:bg-muted',
      )}
    >
      <button
        onClick={e => { e.stopPropagation(); onToggle(); }}
        className="w-2.5 h-2.5 shrink-0 flex items-center justify-center text-muted-foreground/70"
      >
        <ChevronRight className={cn('h-2.5 w-2.5 transition-transform', open && 'rotate-90')} />
      </button>
      <span className="w-4 h-4 shrink-0 flex items-center justify-center">{icon}</span>
      <span className="truncate">{name}</span>
      <span className="ml-auto shrink-0 text-[11px] leading-4 px-1.5 rounded-lg bg-muted text-muted-foreground tabular-nums">
        {count}
      </span>
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return <div className="h-[30px] flex items-center px-2 text-xs text-muted-foreground/70">{text}</div>;
}

export function LibrarySidebar({
  collapsed, onCollapse, activeProjectId, activeBookId,
  onImport, onOpenSettings, onOpenTopicCanvas, onOpenBook,
}: LibrarySidebarProps) {
  const books = useBookStore(s => s.books);
  const loadBooks = useBookStore(s => s.loadBooks);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'topic' | 'book'>('topic');
  // 展开态：只记「被收起」的组（缺省 = 展开），搜索中一律强制展开
  const [closed, setClosed] = useState<Set<string>>(new Set());

  useEffect(() => { void loadBooks(); }, [loadBooks]);
  // 主题随书变化刷新（导入后 AI 聚类可能长出新主题）
  useEffect(() => { getAllTopics().then(setTopics).catch(() => {}); }, [books]);

  const refreshProjects = useCallback(async () => {
    setProjects(await listProjects().catch(() => []));
  }, []);
  useEffect(() => { void refreshProjects(); }, [refreshProjects]);

  const toggleGroup = useCallback((key: string) => {
    setClosed(prev => {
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

  const q = query.trim().toLowerCase();
  const isOpen = useCallback((key: string) => !!q || !closed.has(key), [q, closed]);
  const hit = (text: string) => text.toLowerCase().includes(q);

  // 主题树：主题名命中 → 整组；否则只留命中的书；都不命中 → 整组隐藏
  const groups = useMemo(() => {
    const rows = topics.map(topic => {
      const all = books.filter(b => b.topicId === topic.id);
      const nameHit = !q || hit(topic.name);
      return { topic, all, books: nameHit ? all : all.filter(b => hit(b.title)), nameHit };
    });
    return rows.filter(r => !q || r.nameHit || r.books.length > 0);
  }, [topics, books, q]);

  const inbox = useMemo(() => {
    const all = books.filter(b => b.topicId == null);
    const nameHit = !q || hit('未整理');
    return { all, books: nameHit ? all : all.filter(b => hit(b.title)), nameHit };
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

  return (
    <aside
      className={cn(
        'h-full shrink-0 flex flex-col overflow-hidden bg-background select-none transition-[width] duration-200',
        collapsed ? 'w-0 border-r-0' : 'w-60 border-r border-border',
      )}
    >
      {/* 紧凑头部：产品名 + 设置 / 导入 / 收起 */}
      <div data-tauri-drag-region className="flex items-center gap-2 px-3 pt-3 pb-2 shrink-0">
        <div className="flex-1 min-w-0 text-base font-semibold truncate">深度阅读器</div>
        <button
          onClick={onOpenSettings}
          title="API 设置"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <Settings className="h-4 w-4" />
        </button>
        <button
          onClick={onImport}
          title="导入"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          onClick={onCollapse}
          title="收起侧栏"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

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
            {groups.map(({ topic, all, books: rows }) => {
              const active = activeTopicId === topic.id;
              return (
                <div key={topic.id} className="mb-0.5">
                  <GroupRow
                    name={topic.name}
                    icon={active
                      ? <FolderOpen className="h-4 w-4" style={{ color: getPlaceholderColor(topic.name) }} />
                      : <Folder className="h-4 w-4 text-muted-foreground/70" />}
                    count={all.length}
                    active={active}
                    open={isOpen(topic.id)}
                    onToggle={() => toggleGroup(topic.id)}
                    onClick={() => void openTopic(topic.id)}
                  />
                  {isOpen(topic.id) && rows.map((b, i) => (
                    <BookRow
                      key={b.id}
                      book={b}
                      last={i === rows.length - 1}
                      active={activeBookId === b.id}
                      onClick={() => onOpenBook(b.id)}
                    />
                  ))}
                </div>
              );
            })}

            {/* 未整理（收件箱）：topicId 为空的书兜底，永远排在最后 */}
            {showInbox && (
              <div className="mt-2 pt-2 border-t border-dashed border-border">
                <GroupRow
                  name="未整理"
                  icon={<Inbox className="h-4 w-4 text-muted-foreground/70" />}
                  count={inbox.all.length}
                  active={false}
                  open={isOpen(INBOX)}
                  onToggle={() => toggleGroup(INBOX)}
                />
                {isOpen(INBOX) && (
                  inbox.books.length === 0
                    ? <EmptyHint text="收件箱已清空" />
                    : inbox.books.map((b, i) => (
                      <BookRow
                        key={b.id}
                        book={b}
                        last={i === inbox.books.length - 1}
                        active={activeBookId === b.id}
                        onClick={() => onOpenBook(b.id)}
                      />
                    ))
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
              return (
                <div
                  key={b.id}
                  onClick={() => onOpenBook(b.id)}
                  title={b.title}
                  className={cn(
                    'flex items-center gap-1.5 h-[30px] px-2 rounded-md cursor-pointer text-xs whitespace-nowrap overflow-hidden',
                    activeBookId === b.id
                      ? 'text-primary bg-primary/10 font-semibold'
                      : 'text-foreground hover:bg-muted',
                  )}
                >
                  <StatusDot book={b} />
                  <span className="truncate">《{b.title}》</span>
                  <span className="ml-auto shrink-0 max-w-[86px] truncate text-[11px] text-muted-foreground">
                    {topicName}
                  </span>
                </div>
              );
            })
        )}
      </div>
    </aside>
  );
}
