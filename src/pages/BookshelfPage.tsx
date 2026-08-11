import { useState, useMemo, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ContentCard } from "@/components/ContentCard";
import { TopicsView } from "@/components/TopicsView";
import { NewTopicDialog } from "@/components/NewTopicDialog";
import { ImportModal } from "@/components/ImportModal";
import { useBookStore } from "@/stores/bookStore";
import { useAgentShellStore } from "@/stores/agentShellStore";
import { getAllTopics, createTopic, moveBookToTopic, deleteTopic, getLibraryGroupMode, saveLibraryGroupMode, type LibraryGroupMode } from "@/services/bookService";
import { promoteTopicToProject } from "@/services/projectService";
import { getPlaceholderColor, getReadingStatus } from "@/lib/cover";
import { enqueueLightweightAi, getSeedTextForBook } from "@/services/lightweightAiService";
import { getReadingStats, type ReadingStats } from "@/services/readingStatsService";
import type { Book, Topic, ReadingStatus } from "@/types/book";
import { cn } from "@/lib/utils";
import { Plus, Search, Loader2, SearchX, Check, BookOpen, ArrowUpDown, X, Library, Flame, Clock, BookMarked, ChevronDown, LayoutGrid, Sparkles } from "lucide-react";

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

type StatusFilter = ReadingStatus | 'all';

const STATUS_TABS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all',     label: '全部' },
  { value: 'unread',  label: '未读' },
  { value: 'reading', label: '阅读中' },
  { value: 'done',    label: '已完成' },
];

type SortOption = "lastRead" | "created" | "title" | "progress";

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: "lastRead", label: "最近阅读" },
  { value: "created", label: "最近导入" },
  { value: "title", label: "标题 A-Z" },
  { value: "progress", label: "阅读进度" },
];

const FORMAT_OPTIONS: Array<{ value: Book['format']; label: string }> = [
  { value: 'epub',    label: '书籍 (EPUB)' },
  { value: 'pdf',     label: 'PDF' },
  { value: 'article', label: '文章' },
];

interface BookshelfPageProps {
  /** 普通开书（无主题的书回退路径）→ 纯阅读页 */
  onOpenBook: (id: string) => void;
  /** 初始视图镜头（BEV-160）：从画布/阅读返回时停回来时的视图 */
  initialLens?: 'list' | 'topics';
  /** BEV-190：主题「深入研究」→ 画布主壳（项目已 ensure，携带项目 id） */
  onOpenTopicCanvas: (projectId: string) => void;
  /** BEV-190 阶段二：点单本书 → 画布主壳 + 该书阅读面板已打开；lens 记录来时视图供返回 */
  onOpenBookCanvas: (projectId: string, bookId: string, lens: 'list' | 'topics') => void;
}

/** 已生效筛选的可删除 chip */
function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-foreground bg-muted rounded-full pl-3 pr-1.5 py-1">
      {label}
      <button
        onClick={onRemove}
        className="w-4 h-4 flex items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground transition-colors"
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

export function BookshelfPage({ onOpenBook, initialLens, onOpenTopicCanvas, onOpenBookCanvas }: BookshelfPageProps) {
  const { books, loading, loadBooks, removeBook, patchBook, classifyingIds, arrivedIds } = useBookStore();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [formatFilter, setFormatFilter] = useState<Set<Book['format']>>(new Set());
  const [sortBy, setSortBy] = useState<SortOption>("lastRead");
  const [topics, setTopics] = useState<Topic[]>([]);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [stats, setStats] = useState<ReadingStats | null>(null);
  // 分组方式（BEV-185）：单视图 + 「按主题分组 / 不分组」开关。
  // 初始默认按主题分组；外部 initialLens 显式指定时优先（BEV-160：从项目返回停回主题分组），
  // 否则挂载后由持久化值覆盖（见下方 effect）。
  const [groupMode, setGroupMode] = useState<LibraryGroupMode>(initialLens === 'list' ? 'flat' : 'grouped');
  // 「新建主题」触发态：按钮在工具栏，行内出生卡在 TopicsView 里渲染
  const [creatingTopic, setCreatingTopic] = useState(false);
  // 新建主题弹窗；pendingMoveBook 非空 = 「新建主题并移入」入口
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [pendingMoveBookId, setPendingMoveBookId] = useState<string | null>(null);

  const refreshTopics = useCallback(() => {
    getAllTopics().then(setTopics).catch(() => {});
  }, []);

  useEffect(() => { loadBooks(); }, [loadBooks]);
  // 全局 Agent 环境：书架页没有锚点书、没有研究范围、没有画布镜头——助手照常可问，
  // 只是不带原文出处、提炼类动作整体不出（见 ChatPanel）。
  useEffect(() => {
    useAgentShellStore.getState().publishEnv({ kind: 'bookshelf' });
    return () => useAgentShellStore.getState().clearEnv();
  }, []);
  // 分组方式持久化（BEV-185）：仅当无外部显式镜头时，用上次保存的偏好覆盖默认
  useEffect(() => {
    if (initialLens !== undefined) return;
    getLibraryGroupMode().then(setGroupMode).catch(() => {});
  }, [initialLens]);
  const changeGroupMode = useCallback((m: LibraryGroupMode) => {
    setGroupMode(m);
    void saveLibraryGroupMode(m);
    if (m !== 'grouped') setCreatingTopic(false);
  }, []);
  // books 变化时刷新主题列表（导入后 AI 聚类可能长出新主题）
  useEffect(() => { refreshTopics(); }, [refreshTopics, books]);
  // 阅读时长统计：随 books 变化刷新（从阅读器返回后 loadBooks 会更新 books）
  // 批量导入时高频触发，加 500ms 去抖避免重复查库
  useEffect(() => {
    const timer = setTimeout(() => {
      getReadingStats().then(setStats).catch(() => {});
    }, 500);
    return () => clearTimeout(timer);
  }, [books]);

  const recentBook = useMemo(() =>
    [...books]
      .filter(b => b.progress?.lastReadAt)
      .sort((a, b) => b.progress!.lastReadAt! - a.progress!.lastReadAt!)[0]
  , [books]);

  const completionStats = useMemo(() => {
    const total   = books.length;
    const done    = books.filter(b => getReadingStatus(b) === 'done').length;
    const reading = books.filter(b => getReadingStatus(b) === 'reading').length;
    const pct     = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, reading, pct };
  }, [books]);

  const filtered = useMemo(() => {
    let result = [...books];

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(b =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        (b.aiSummary ?? '').toLowerCase().includes(q) ||
        (b.tags ?? []).join(' ').toLowerCase().includes(q)
      );
    }

    if (statusFilter !== 'all') {
      result = result.filter(b => getReadingStatus(b) === statusFilter);
    }

    if (formatFilter.size > 0) {
      result = result.filter(b => formatFilter.has(b.format));
    }

    switch (sortBy) {
      case "created":
        result.sort((a, b) => b.createdAt - a.createdAt);
        break;
      case "title":
        result.sort((a, b) => a.title.localeCompare(b.title, "zh"));
        break;
      case "progress":
        result.sort((a, b) => (b.progress?.progressPercent ?? 0) - (a.progress?.progressPercent ?? 0));
        break;
      default:
        result.sort((a, b) => {
          const at = a.progress?.lastReadAt ?? 0;
          const bt = b.progress?.lastReadAt ?? 0;
          return bt !== at ? bt - at : b.createdAt - a.createdAt;
        });
    }

    return result;
  }, [books, search, statusFilter, formatFilter, sortBy]);

  // BEV-190 阶段二：点单本书 → ensure 该书所在主题的项目 → 画布主壳 + 阅读面板已打开。
  // 无主题的书（前置约束由其他线负责）回退纯阅读页，不阻塞。
  const openBook = useCallback(async (id: string) => {
    const book = books.find(b => b.id === id);
    // BEV-217：transcript 转写完成 → 正常进工作台（转写阅读器）；未完成 → 提示
    if (book?.format === 'transcript' && !book.transcriptReady) {
      toast('转写完成后即可阅读');
      return;
    }
    if (!book?.topicId) { onOpenBook(id); return; }
    try {
      const r = await promoteTopicToProject(book.topicId);
      onOpenBookCanvas(r.id, id, groupMode === 'flat' ? 'list' : 'topics');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '打开失败，请重试');
      onOpenBook(id); // 兜底回纯阅读页
    }
  }, [books, onOpenBook, onOpenBookCanvas, groupMode]);

  const handleRemove = useCallback(async (id: string) => {
    try {
      await removeBook(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败，请重试');
    }
  }, [removeBook]);

  const handleReanalyze = useCallback(async (id: string) => {
    const book = books.find(b => b.id === id);
    if (!book) return;
    const seedText = await getSeedTextForBook(id, book.format).catch(() => '');
    if (!seedText) {
      toast.error('暂无内容可分析，请先确认内容已导入');
      return;
    }
    toast.info('已加入分析队列，完成后卡片自动更新');
    enqueueLightweightAi(id, seedText, (bookId, data) => {
      // BEV-159：用户手动钉住的归类（topicSource='user'）永不被 AI 覆盖；其他分析结果照常更新。
      // 守卫必须读回调执行时的实时状态——闭包里的 book 是点击时的快照，
      // 点「重新分析」后用户再钉住会被旧值误判（DB 层守卫见 lightweightAiService 写库前 pinned 检查）。
      const cur = useBookStore.getState().books.find(b => b.id === bookId);
      const patchData: Record<string, any> = { aiSummary: data.aiSummary, tags: data.tags };
      if (cur?.topicSource !== 'user') {
        patchData.topicId = data.topicId;
        patchData.topicSource = data.topicSource;
      }
      patchBook(bookId, patchData);
    });
  }, [books, patchBook]);

  // ── 主题组织（BEV-159）：移动 / 新建（手动动作置 source='user'，AI 不覆盖）──────
  // 方案A：移动 toast 带「撤销」——还原到移动前的主题与来源（撤回 'ai' 时书重新交还 AI 管理）
  const handleMoveToTopic = useCallback(async (bookId: string, topicId: string | null) => {
    const book = books.find(b => b.id === bookId);
    if (!book || (book.topicId ?? null) === topicId) return; // 移回原主题 = 无操作
    const prev = { topicId: book.topicId ?? null, source: book.topicSource ?? 'ai' as const };
    try {
      await moveBookToTopic(bookId, topicId);
      patchBook(bookId, { topicId, topicSource: 'user' });
      const name = topicId ? topics.find(t => t.id === topicId)?.name : null;
      toast.success(name ? `已移入「${name}」· 已钉住，AI 不会再挪动` : '已移回未归类', {
        duration: 4500,
        action: {
          label: '撤销',
          onClick: async () => {
            try {
              await moveBookToTopic(bookId, prev.topicId, prev.source);
              patchBook(bookId, { topicId: prev.topicId, topicSource: prev.source });
              toast.success('已撤销移动');
            } catch {
              toast.error('撤销失败，请重试');
            }
          },
        },
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移动失败，请重试');
    }
  }, [books, patchBook, topics]);

  const handleNewTopicAndMove = useCallback((bookId: string) => {
    setPendingMoveBookId(bookId);
    setNewTopicOpen(true);
  }, []);

  // 删除主题（验收补充）：书回未归类并解除钉住（交还 AI），KG 派生数据由服务层一并清除
  const handleDeleteTopic = useCallback(async (topicId: string) => {
    const topic = topics.find(t => t.id === topicId);
    const affected = books.filter(b => b.topicId === topicId);
    try {
      await deleteTopic(topicId);
      affected.forEach(b => patchBook(b.id, { topicId: null, topicSource: 'ai' }));
      refreshTopics();
      toast.success(affected.length > 0
        ? `已删除主题「${topic?.name ?? ''}」· ${affected.length} 项内容回到未归类`
        : `已删除主题「${topic?.name ?? ''}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除主题失败，请重试');
    }
  }, [books, topics, patchBook, refreshTopics]);

  // 「新建主题并移入」弹窗确认（方案A 后弹窗只服务这一入口；工具栏新建已改为 TopicsView 行内出生）
  const handleCreateTopic = useCallback(async (name: string) => {
    try {
      const topic = await createTopic(name);
      refreshTopics();
      if (pendingMoveBookId) {
        await moveBookToTopic(pendingMoveBookId, topic.id);
        patchBook(pendingMoveBookId, { topicId: topic.id, topicSource: 'user' });
        toast.success(`已新建主题「${topic.name}」并移入 · 手动管理，AI 不覆盖`);
      } else {
        toast.success(`已新建主题「${topic.name}」· 可把内容移入`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
      throw e;
    }
  }, [pendingMoveBookId, patchBook, refreshTopics]);

  const toggleFormat = useCallback((fmt: Book['format']) => {
    setFormatFilter(prev => {
      const next = new Set(prev);
      if (next.has(fmt)) next.delete(fmt); else next.add(fmt);
      return next;
    });
  }, []);

  const clearAllFilters = useCallback(() => {
    setStatusFilter('all');
    setFormatFilter(new Set());
    setSearch('');
  }, []);

  const isEmpty = !loading && books.length === 0;

  // Hero 激励指标 — stats 未就绪时用零值占位，不阻塞渲染
  const hero = stats ?? {
    todayMinutes: 0, goalMinutes: 20, todayGoalPct: 0,
    weekMinutes: 0, weekActiveDays: 0,
    weekDots: [false, false, false, false, false, false, false], todayIndex: 0,
  };
  const goalReached = hero.todayGoalPct >= 100;
  const goalRemain  = Math.max(0, hero.goalMinutes - hero.todayMinutes);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Topbar */}
      <div
        data-tauri-drag-region
        className="px-6 py-3 flex items-center gap-3 shrink-0"
      >
        <h1 className="text-base font-bold flex-1">内容库</h1>
        <div className="relative flex items-center">
          <Search className="absolute left-3 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
          <Input
            placeholder="搜索标题、摘要或标签…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 w-60 h-8 text-sm"
          />
        </div>
        <Button size="sm" className="shrink-0 h-8" onClick={() => setImportModalOpen(true)}>
          <Plus className="h-4 w-4 mr-1" />
          导入内容
        </Button>
      </div>

      {/* min-h-0：flex 子项默认 min-height:auto，会被长内容撑破导致内部永远不滚动 */}
      <ScrollArea className="flex-1 min-h-0">
        <div className="px-5 pt-3 pb-10 space-y-3">

          {/* 最近阅读沉浸 Hero + 激励指标 — 有记录时才显示 */}
          {!isEmpty && (
            <div className="relative bg-[#f4f4f5] rounded-2xl p-6 overflow-hidden">
              {/* 靛蓝氛围光晕（照搬原型 hero-b-final.html）*/}
              <div className="absolute -right-[50px] -top-[70px] w-[340px] h-[340px] rounded-full blur-[6px] bg-[radial-gradient(circle,rgba(99,102,241,0.13),transparent_65%)] pointer-events-none" />

              {recentBook ? (
                <>
                  {/* 上半：封面 + 书籍信息 + 继续阅读 */}
                  <div className="relative z-10 flex gap-6 items-center">
                    <div className="w-[92px] h-[124px] rounded-xl overflow-hidden flex-shrink-0 shadow-lg">
                      {recentBook.coverData ? (
                        <img src={recentBook.coverData} alt={recentBook.title} className="w-full h-full object-cover" />
                      ) : (
                        <div
                          className="w-full h-full flex items-center justify-center"
                          style={{ backgroundColor: getPlaceholderColor(recentBook.title) }}
                        >
                          <span className="text-white text-2xl font-bold select-none">{recentBook.title[0]}</span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col flex-1 min-w-0">
                      <span className="text-[10px] font-medium text-muted-foreground/50 uppercase tracking-widest">最近阅读 · 继续上次</span>
                      <h2 className="text-2xl font-black tracking-tight truncate mt-1.5">{recentBook.title}</h2>
                      <p className="text-sm text-muted-foreground mt-1 truncate">
                        {[
                          recentBook.author || null,
                          recentBook.progress?.currentChapter || null,
                          recentBook.progress?.progressPercent
                            ? `进度 ${recentBook.progress.progressPercent}%`
                            : null,
                        ].filter(Boolean).join('  ·  ')}
                      </p>
                      {/* 进度条 */}
                      <div className="h-1.5 rounded-full bg-muted-foreground/15 overflow-hidden mt-3 max-w-[440px]">
                        <div
                          className="h-full rounded-full bg-progress transition-all"
                          style={{ width: `${recentBook.progress?.progressPercent ?? 0}%` }}
                        />
                      </div>
                      <div className="pt-4">
                        <button
                          onClick={() => void openBook(recentBook.id)}
                          className="flex items-center gap-1.5 text-[13px] font-bold px-4 py-2 bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 active:scale-[0.98] transition-all"
                        >
                          <BookOpen className="h-4 w-4" />
                          继续阅读
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* 下半：激励指标条 */}
                  <div className="relative z-10 mt-5 pt-4 border-t border-border/60 flex items-center gap-7">
                    {/* 周活跃 */}
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-warning/15 flex items-center justify-center flex-shrink-0">
                        <Flame className="h-[18px] w-[18px] text-warning" />
                      </div>
                      <div>
                        <div className="text-base font-black tabular-nums leading-none">
                          本周 {hero.weekActiveDays}
                          <span className="text-[11px] font-bold text-muted-foreground/50 ml-0.5">/7 天</span>
                        </div>
                        <div className="flex gap-1 mt-1.5">
                          {hero.weekDots.map((on, i) => (
                            <span
                              key={i}
                              title={`周${WEEK_LABELS[i]}`}
                              className={cn(
                                'w-[7px] h-[7px] rounded-full',
                                on ? 'bg-warning' : 'bg-muted-foreground/20',
                                i === hero.todayIndex && 'ring-2 ring-warning/30',
                              )}
                            />
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="w-px h-8 bg-border/60" />

                    {/* 本周时长 */}
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-progress/12 flex items-center justify-center flex-shrink-0">
                        <Clock className="h-[18px] w-[18px] text-progress" />
                      </div>
                      <div>
                        <div className="text-base font-black tabular-nums leading-none">
                          {hero.weekMinutes}
                          <span className="text-[11px] font-bold text-muted-foreground/50 ml-0.5">分钟</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground/50 mt-1.5">本周阅读</div>
                      </div>
                    </div>

                    <div className="w-px h-8 bg-border/60" />

                    {/* 正在阅读 */}
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-success/12 flex items-center justify-center flex-shrink-0">
                        <BookMarked className="h-[18px] w-[18px] text-success" />
                      </div>
                      <div>
                        <div className="text-base font-black tabular-nums leading-none">
                          {completionStats.reading}
                          <span className="text-[11px] font-bold text-muted-foreground/50 ml-0.5">本</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground/50 mt-1.5">正在阅读</div>
                      </div>
                    </div>

                    {/* 今日目标环 — 靠右 */}
                    <div className="ml-auto flex items-center gap-3">
                      <div className="relative w-12 h-12 flex-shrink-0">
                        <svg className="w-full h-full -rotate-90" viewBox="0 0 48 48">
                          <circle cx="24" cy="24" r="20" fill="none" stroke="currentColor" strokeWidth="5" className="text-warning/20" />
                          <circle
                            cx="24" cy="24" r="20"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="5"
                            strokeLinecap="round"
                            className="text-warning"
                            strokeDasharray={`${2 * Math.PI * 20}`}
                            strokeDashoffset={`${2 * Math.PI * 20 * (1 - hero.todayGoalPct / 100)}`}
                          />
                        </svg>
                        <div className="absolute inset-0 flex items-center justify-center text-[11px] font-black tabular-nums text-warning">
                          {hero.todayGoalPct}%
                        </div>
                      </div>
                      <div className="leading-tight">
                        <div className="text-[13px] font-bold tabular-nums">今日 {hero.todayMinutes} / {hero.goalMinutes} 分钟</div>
                        <div className="text-[11px] text-muted-foreground/50 mt-0.5">
                          {goalReached ? '今日目标已达成 ✅' : `再读 ${goalRemain} 分钟达成目标 🔥`}
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                /* 最近阅读为空 */
                <div className="relative z-10 flex items-center gap-4">
                  <div className="w-12 h-12 rounded-xl bg-muted/50 flex items-center justify-center flex-shrink-0">
                    <Library className="h-5 w-5 text-muted-foreground/40" />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-medium text-muted-foreground/50 uppercase tracking-widest mb-1">最近阅读</span>
                    <p className="text-sm text-muted-foreground/60">还没有阅读记录，从书架选一本书开始吧</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 单视图工具栏（BEV-185）：分组开关(左) + 排序/计数；状态/类型/新建主题(右)。
              去掉原「列表/主题」双 Tab 与贯穿横线，靠左右分区表达层级 */}
          {!isEmpty && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                {/* 分组方式：核心组织维度，占最左 */}
                <div className="inline-flex bg-muted rounded-lg p-[3px] gap-0.5">
                  {([
                    { value: 'grouped', label: '按主题分组', icon: Sparkles },
                    { value: 'flat',    label: '不分组',     icon: LayoutGrid },
                  ] as const).map(opt => (
                    <button
                      key={opt.value}
                      onClick={() => changeGroupMode(opt.value)}
                      className={cn(
                        'flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-bold rounded-lg transition-all',
                        groupMode === opt.value
                          ? 'bg-background text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      <opt.icon className="h-3.5 w-3.5" />
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* 排序 + 计数（紧随开关；计数 = 筛选后可见数）*/}
                <Popover>
                  <PopoverTrigger className="flex items-center gap-1.5 px-2.5 py-1.5 text-[13px] font-bold rounded-lg transition-colors text-muted-foreground hover:text-foreground">
                    <ArrowUpDown className="h-3.5 w-3.5" />
                    {SORT_OPTIONS.find(o => o.value === sortBy)?.label ?? '排序'}
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-36 p-2">
                    <p className="text-[11px] text-muted-foreground px-2 mb-2">排序方式</p>
                    {SORT_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setSortBy(opt.value)}
                        className={cn(
                          'w-full text-left px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors',
                          sortBy === opt.value
                            ? 'bg-primary/10 text-primary'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
                <span className="text-xs text-muted-foreground/50 tabular-nums">· {filtered.length} 条</span>

                <div className="ml-auto flex items-center gap-3">
                  {/* 状态：下拉，回显当前值，非「全部」时高亮（BEV-185）*/}
                  <Popover>
                    <PopoverTrigger className={cn(
                      'flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-bold rounded-lg border transition-colors',
                      statusFilter !== 'all'
                        ? 'border-primary/30 bg-muted/50 text-foreground'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    )}>
                      {STATUS_TABS.find(t => t.value === statusFilter)?.label ?? '状态'}
                      <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-36 p-2">
                      <p className="text-[11px] text-muted-foreground px-2 mb-2">阅读状态</p>
                      {STATUS_TABS.map(opt => (
                        <button
                          key={opt.value}
                          onClick={() => setStatusFilter(opt.value)}
                          className={cn(
                            'w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors',
                            statusFilter === opt.value
                              ? 'bg-primary/10 text-primary'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                          )}
                        >
                          {opt.label}
                          {statusFilter === opt.value && <Check className="h-3.5 w-3.5" />}
                        </button>
                      ))}
                    </PopoverContent>
                  </Popover>

                  {/* 类型：描边下拉 */}
                  <Popover>
                    <PopoverTrigger className={cn(
                      'flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-bold rounded-lg border transition-colors',
                      formatFilter.size > 0
                        ? 'border-primary/30 bg-muted/50 text-foreground'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    )}>
                      类型 <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-44 p-2">
                      <p className="text-[11px] text-muted-foreground px-2 mb-2">内容类型（可多选）</p>
                      {FORMAT_OPTIONS.map(opt => (
                        <button
                          key={opt.value}
                          onClick={() => toggleFormat(opt.value)}
                          className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                        >
                          <div className={cn(
                            'w-4 h-4 rounded-sm border flex items-center justify-center flex-shrink-0',
                            formatFilter.has(opt.value) ? 'bg-primary border-primary' : 'border-border'
                          )}>
                            {formatFilter.has(opt.value) && <Check className="h-2.5 w-2.5 text-primary-foreground" />}
                          </div>
                          {opt.label}
                        </button>
                      ))}
                    </PopoverContent>
                  </Popover>

                  {/* 新建主题：仅分组态出现，触发 TopicsView 行内出生卡 */}
                  {groupMode === 'grouped' && (
                    <button
                      onClick={() => setCreatingTopic(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-bold rounded-lg border border-border text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5" /> 新建主题
                    </button>
                  )}
                </div>
              </div>

              {/* 已生效筛选 chips（两模式共用）：搜索/状态/类型可逐项删除 */}
              {(statusFilter !== 'all' || formatFilter.size > 0 || search.trim() !== '') && (
                <div className="flex items-center gap-2 flex-wrap">
                  {search.trim() && (
                    <FilterChip label={`搜索：${search.trim()}`} onRemove={() => setSearch('')} />
                  )}
                  {statusFilter !== 'all' && (
                    <FilterChip
                      label={`状态：${STATUS_TABS.find(t => t.value === statusFilter)?.label ?? ''}`}
                      onRemove={() => setStatusFilter('all')}
                    />
                  )}
                  {[...formatFilter].map(fmt => (
                    <FilterChip
                      key={fmt}
                      label={`类型：${FORMAT_OPTIONS.find(o => o.value === fmt)?.label ?? fmt}`}
                      onRemove={() => toggleFormat(fmt)}
                    />
                  ))}
                  <button
                    onClick={clearAllFilters}
                    className="text-xs font-medium text-muted-foreground hover:text-destructive transition-colors px-1.5"
                  >
                    清除全部
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 内容区。BEV-176 的 TopicResearchBar 已退役——主题入口统一由「主题」视图承载（AC6） */}
          {loading && books.length === 0 ? (
            <div className="flex items-center justify-center mt-20 text-muted-foreground gap-2">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span className="text-sm">加载中…</span>
            </div>
          ) : isEmpty ? (
            <div
              className="flex flex-col items-center justify-center gap-3 mt-24 text-muted-foreground cursor-pointer"
              onClick={() => setImportModalOpen(true)}
            >
              <div className="w-16 h-16 rounded-2xl border-2 border-dashed border-border flex items-center justify-center">
                <Plus className="h-7 w-7 opacity-40" />
              </div>
              <p className="text-sm">点击导入你的第一条内容</p>
            </div>
          ) : groupMode === 'grouped' ? (
            <TopicsView
              books={books}
              topics={topics}
              filteredBooks={filtered}
              filtering={statusFilter !== 'all' || formatFilter.size > 0 || search.trim() !== ''}
              onOpenBook={id => void openBook(id)}
              onOpenTopicCanvas={onOpenTopicCanvas}
              onRemoveBook={handleRemove}
              onReanalyzeBook={handleReanalyze}
              onMoveToTopic={handleMoveToTopic}
              onNewTopicAndMove={handleNewTopicAndMove}
              onDeleteTopic={handleDeleteTopic}
              creating={creatingTopic}
              onCreatingChange={setCreatingTopic}
              onTopicsChanged={refreshTopics}
            />
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 mt-16 text-muted-foreground">
              <SearchX className="h-10 w-10 opacity-30" />
              <p className="text-sm">没有符合当前条件的内容</p>
            </div>
          ) : (
            <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))' }}>
              {filtered.map(book => (
                <ContentCard
                  key={book.id}
                  book={book}
                  onOpen={id => void openBook(id)}
                  onRemove={handleRemove}
                  onReanalyze={handleReanalyze}
                  topics={topics}
                  onMoveToTopic={handleMoveToTopic}
                  onNewTopicAndMove={handleNewTopicAndMove}
                  classifying={classifyingIds.has(book.id)}
                  arriving={arrivedIds.has(book.id)}
                />
              ))}
            </div>
          )}

        </div>
      </ScrollArea>

      <ImportModal open={importModalOpen} onOpenChange={setImportModalOpen} />
      <NewTopicDialog
        open={newTopicOpen}
        onOpenChange={o => { setNewTopicOpen(o); if (!o) setPendingMoveBookId(null); }}
        pendingBookTitle={pendingMoveBookId ? books.find(b => b.id === pendingMoveBookId)?.title ?? null : null}
        onConfirm={handleCreateTopic}
      />
    </div>
  );
}
