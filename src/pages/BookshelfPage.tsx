import { useState, useMemo, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ContentCard } from "@/components/ContentCard";
import { ImportModal } from "@/components/ImportModal";
import { useBookStore } from "@/stores/bookStore";
import { getAllTopics } from "@/services/bookService";
import { getPlaceholderColor, getReadingStatus } from "@/lib/cover";
import { enqueueLightweightAi, getSeedTextForBook } from "@/services/lightweightAiService";
import type { Book, Topic, ReadingStatus } from "@/types/book";
import { cn } from "@/lib/utils";
import { Plus, Search, SlidersHorizontal, Loader2, SearchX, Check, BookOpen, ArrowUpDown, X, Library } from "lucide-react";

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
  onOpenBook: (id: string) => void;
}

export function BookshelfPage({ onOpenBook }: BookshelfPageProps) {
  const { books, loading, loadBooks, removeBook, patchBook } = useBookStore();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [formatFilter, setFormatFilter] = useState<Set<Book['format']>>(new Set());
  const [topicFilter, setTopicFilter] = useState<Set<string>>(new Set());
  const [sortBy, setSortBy] = useState<SortOption>("lastRead");
  const [topics, setTopics] = useState<Topic[]>([]);
  const [importModalOpen, setImportModalOpen] = useState(false);

  useEffect(() => { loadBooks(); }, [loadBooks]);
  useEffect(() => { getAllTopics().then(setTopics).catch(() => {}); }, []);

  const recentBook = useMemo(() =>
    [...books]
      .filter(b => b.progress?.lastReadAt)
      .sort((a, b) => b.progress!.lastReadAt! - a.progress!.lastReadAt!)[0]
  , [books]);

  const completionStats = useMemo(() => {
    const total = books.length;
    const done  = books.filter(b => getReadingStatus(b) === 'done').length;
    const pct   = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, pct };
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

    if (topicFilter.size > 0) {
      result = result.filter(b => b.topicId != null && topicFilter.has(b.topicId));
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
  }, [books, search, statusFilter, formatFilter, topicFilter, sortBy]);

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
      patchBook(bookId, { aiSummary: data.aiSummary, tags: data.tags, topicId: data.topicId });
    });
  }, [books, patchBook]);

  const toggleFormat = useCallback((fmt: Book['format']) => {
    setFormatFilter(prev => {
      const next = new Set(prev);
      if (next.has(fmt)) next.delete(fmt); else next.add(fmt);
      return next;
    });
  }, []);

  const toggleTopic = useCallback((id: string) => {
    setTopicFilter(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const clearAllFilters = useCallback(() => {
    setStatusFilter('all');
    setFormatFilter(new Set());
    setTopicFilter(new Set());
    setSearch('');
  }, []);

  const hasActiveFilters =
    statusFilter !== 'all' || formatFilter.size > 0 || topicFilter.size > 0 || search.trim() !== '';

  const isEmpty = !loading && books.length === 0;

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

      <ScrollArea className="flex-1">
        <div className="p-5 pb-10 space-y-5">

          {/* 最近阅读 + 总体进度 — 有记录时才显示 */}
          {!isEmpty && (
            <div className="grid grid-cols-[1fr_200px] gap-4">
              {recentBook ? (
              /* 最近阅读卡片 */
              <div className="relative bg-muted/30 rounded-2xl p-5 flex gap-5 overflow-hidden">
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_0%,hsl(var(--primary)/0.07),transparent_40%)] pointer-events-none" />
                <div className="relative z-10 w-[72px] h-[96px] rounded-xl overflow-hidden flex-shrink-0 shadow-md">
                  {recentBook.coverData ? (
                    <img src={recentBook.coverData} alt={recentBook.title} className="w-full h-full object-cover" />
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center"
                      style={{ backgroundColor: getPlaceholderColor(recentBook.title) }}
                    >
                      <span className="text-white text-xl font-bold select-none">{recentBook.title[0]}</span>
                    </div>
                  )}
                </div>
                <div className="relative z-10 flex flex-col flex-1 min-w-0">
                  <span className="text-[10px] font-medium text-muted-foreground/50 uppercase tracking-widest mb-1.5">最近阅读</span>
                  <h2 className="text-lg font-black tracking-tight truncate">{recentBook.title}</h2>
                  <p className="text-sm text-muted-foreground mt-0.5 truncate">
                    {[
                      recentBook.author || null,
                      recentBook.progress?.progressPercent
                        ? `进度 ${recentBook.progress.progressPercent}%`
                        : null,
                    ].filter(Boolean).join('  ·  ')}
                  </p>
                  {recentBook.aiSummary && (
                    <p className="text-[13px] text-muted-foreground/70 mt-1.5 truncate leading-relaxed">
                      {recentBook.aiSummary.split(/[。！？]/)[0].slice(0, 80)}
                    </p>
                  )}
                  <div className="mt-auto pt-3">
                    <button
                      onClick={() => onOpenBook(recentBook.id)}
                      className="flex items-center gap-1.5 text-sm font-bold px-4 py-2 bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 active:scale-[0.98] transition-all"
                    >
                      <BookOpen className="h-4 w-4" />
                      继续阅读
                    </button>
                  </div>
                </div>
              </div>
              ) : (
              /* 最近阅读为空 */
              <div className="bg-muted/30 rounded-2xl p-5 flex items-center gap-4">
                <div className="w-12 h-12 rounded-xl bg-muted/50 flex items-center justify-center flex-shrink-0">
                  <Library className="h-5 w-5 text-muted-foreground/40" />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-medium text-muted-foreground/50 uppercase tracking-widest mb-1">最近阅读</span>
                  <p className="text-sm text-muted-foreground/60">还没有阅读记录，从书架选一本书开始吧</p>
                </div>
              </div>
              )}

              {/* 总体阅读进度卡片 */}
              <div className="bg-amber-50 dark:bg-amber-950/20 rounded-2xl p-5 flex flex-col">
                <h3 className="text-[11px] font-bold text-muted-foreground/70 mb-3">总体阅读进度</h3>
                <div className="text-5xl font-black tabular-nums leading-none tracking-tighter text-amber-500">
                  {completionStats.pct}%
                </div>
                <p className="text-sm text-muted-foreground mt-3">
                  已阅读 {completionStats.done}/{completionStats.total} 内容
                </p>
                <div className="mt-auto pt-4">
                  <Progress value={completionStats.pct} className="h-1" />
                </div>
              </div>
            </div>
          )}

          {/* 筛选栏 */}
          {!isEmpty && (
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                {STATUS_TABS.map(tab => (
                  <button
                    key={tab.value}
                    onClick={() => setStatusFilter(tab.value)}
                    className={cn(
                      'px-3.5 py-1.5 text-[13px] font-bold rounded-full transition-colors',
                      statusFilter === tab.value
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}

                {/* 类型筛选 */}
                <Popover>
                  <PopoverTrigger className={cn(
                    'flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-bold rounded-full transition-colors',
                    formatFilter.size > 0
                      ? 'text-primary bg-primary/10'
                      : 'text-muted-foreground hover:text-foreground'
                  )}>
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    类型{formatFilter.size > 0 ? ` · ${formatFilter.size}` : ''}
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-44 p-2">
                    <p className="text-[11px] text-muted-foreground px-2 mb-2">内容类型（可多选）</p>
                    {FORMAT_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => toggleFormat(opt.value)}
                        className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                      >
                        <div className={cn(
                          'w-4 h-4 rounded-[4px] border flex items-center justify-center flex-shrink-0',
                          formatFilter.has(opt.value) ? 'bg-primary border-primary' : 'border-border'
                        )}>
                          {formatFilter.has(opt.value) && <Check className="h-2.5 w-2.5 text-primary-foreground" />}
                        </div>
                        {opt.label}
                      </button>
                    ))}
                    {formatFilter.size > 0 && (
                      <button
                        onClick={() => setFormatFilter(new Set())}
                        className="w-full mt-2 pt-2 border-t border-border text-[11px] text-muted-foreground hover:text-primary transition-colors text-center"
                      >
                        清除
                      </button>
                    )}
                  </PopoverContent>
                </Popover>

                {/* 主题筛选 */}
                {topics.length > 0 && (
                  <Popover>
                    <PopoverTrigger className={cn(
                      'flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-bold rounded-full transition-colors',
                      topicFilter.size > 0
                        ? 'text-primary bg-primary/10'
                        : 'text-muted-foreground hover:text-foreground'
                    )}>
                      主题{topicFilter.size > 0 ? ` · ${topicFilter.size}` : ''}
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-44 p-2">
                      <p className="text-[11px] text-muted-foreground px-2 mb-2">按主题筛选（可多选）</p>
                      {topics.map(topic => (
                        <button
                          key={topic.id}
                          onClick={() => toggleTopic(topic.id)}
                          className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                        >
                          <div className={cn(
                            'w-4 h-4 rounded-[4px] border flex items-center justify-center flex-shrink-0',
                            topicFilter.has(topic.id) ? 'bg-primary border-primary' : 'border-border'
                          )}>
                            {topicFilter.has(topic.id) && <Check className="h-2.5 w-2.5 text-primary-foreground" />}
                          </div>
                          {topic.name}
                        </button>
                      ))}
                      {topicFilter.size > 0 && (
                        <button
                          onClick={() => setTopicFilter(new Set())}
                          className="w-full mt-2 pt-2 border-t border-border text-[11px] text-muted-foreground hover:text-primary transition-colors text-center"
                        >
                          清除
                        </button>
                      )}
                    </PopoverContent>
                  </Popover>
                )}

                <div className="ml-auto flex items-center gap-2">
                  {/* 排序 */}
                  <Popover>
                    <PopoverTrigger className="flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-bold rounded-full transition-colors text-muted-foreground hover:text-foreground">
                      <ArrowUpDown className="h-3.5 w-3.5" />
                      {SORT_OPTIONS.find(o => o.value === sortBy)?.label ?? '排序'}
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-36 p-2">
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

                  <span className="text-[12px] text-muted-foreground/50 tabular-nums">{filtered.length} 条</span>

                  {hasActiveFilters && (
                    <button
                      onClick={clearAllFilters}
                      className="flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium rounded-full border border-border text-muted-foreground hover:border-destructive/30 hover:text-destructive transition-colors"
                    >
                      <X className="h-3 w-3" />
                      清除筛选
                    </button>
                  )}
                </div>
              </div>

            </div>
          )}

          {/* 内容区 */}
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
                  onOpen={onOpenBook}
                  onRemove={handleRemove}
                  onReanalyze={handleReanalyze}
                />
              ))}
            </div>
          )}

        </div>
      </ScrollArea>

      <ImportModal open={importModalOpen} onOpenChange={setImportModalOpen} />
    </div>
  );
}
