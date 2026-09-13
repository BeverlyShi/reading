/**
 * LibraryPage — 资料列表（未归类 / 全部资料）的临时实现：沿用原书架页。
 *
 * 主题书架合并批 1 里订阅搬成了独立 tab，这一页只剩书架；「未归类」进来时预选主题筛选里的
 * 「未归入主题」。批 3 会换成新的资料列表页。
 *
 * 书架按单份原始资料平铺展示。学习主题与资料库旧的 SQLite topic 分组相互独立，
 * 因此这里不读取、不创建也不修改旧 topic 分组；主题内资料关联由主题工作台负责。
 * 本页只保留资料浏览、筛选、排序、导入和条目上的既有动作。所有资料按当前排序混在一排排里摆，
 * 不分格式一律是 3D 立体书，一行固定五本。
 *
 * 筛选分格式与主题两组：两组之间是「且」、组内是「或」，主题那组的归属口径与主题页资料栏
 * 一致（见 buildBookTopicIndex）。选项上的计数按「另一组筛完的集合」算，点之前就知道点下去
 * 剩几本；筛完的条件在工具栏下方摊成一行可单独摘掉的 chip。筛选是看的姿势不是偏好，
 * 和排序一样只活在 state 里，换一档回来就归零。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, BookPlus, Hash, ListFilter } from 'lucide-react';
import { toast } from 'sonner';
import { LibraryBook } from '@/components/library/LibraryBook';
import { LibraryFilterChips, LibraryFilterMenu, type LibraryFilterChip } from '@/components/library/LibraryFilters';
import { ConfirmDeleteDialog } from '@/components/ConfirmDeleteDialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

type SortOption = 'newest' | 'oldest';
type BookFormat = Book['format'];

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'newest', label: '最新添加' },
  { value: 'oldest', label: '最早添加' },
];

/** 格式筛选的全集与它们的类型色（与设计规范 v1.1 的内容类型色同一份） */
const FORMAT_OPTIONS: Array<{ value: BookFormat; label: string; color: string }> = [
  { value: 'epub', label: 'EPUB 电子书', color: 'var(--type-epub)' },
  { value: 'pdf', label: 'PDF', color: 'var(--type-pdf)' },
  { value: 'article', label: '网页文章', color: 'var(--type-article)' },
  { value: 'transcript', label: '音视频转写', color: 'var(--type-video)' },
];

/** 主题那组里「一个主题都没进」这一档；真主题选项存的是页面 rel，不会撞上 */
const NO_TOPIC = '__none__';

const TOPIC_CHIP_DOT = 'var(--muted-foreground)';

export function sortBooksByCreatedAt(books: Book[], order: SortOption): Book[] {
  return [...books].sort((a, b) => {
    const delta = a.createdAt - b.createdAt;
    return order === 'newest' ? -delta : delta;
  });
}

function matchesFormats(book: Book, formats: string[]): boolean {
  return formats.length === 0 || formats.includes(book.format);
}

function matchesTopics(book: Book, topics: string[], bookTopics: Map<string, string[]>): boolean {
  if (topics.length === 0) return true;
  const rels = bookTopics.get(book.id) ?? [];
  if (rels.length === 0) return topics.includes(NO_TOPIC);
  return rels.some(rel => topics.includes(rel));
}

/** 两组筛选之间是「且」，组内是「或」；空的那组等于不筛 */
export function filterBooks(
  books: Book[],
  filters: { formats: string[]; topics: string[] },
  bookTopics: Map<string, string[]>,
): Book[] {
  return books.filter(book => matchesFormats(book, filters.formats) && matchesTopics(book, filters.topics, bookTopics));
}

function toggleValue<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter(v => v !== value) : [...values, value];
}

export function LibraryPage({
  title = '全部资料', initialUnclassified = false, onOpenBookSpace, onOpenBook, onOpenWikiPage, onImport,
}: {
  /** 工具栏左边的标题 */
  title?: string;
  /** 挂载时预选主题筛选里的「未归入主题」（未归类列表）；之后照常可改 */
  initialUnclassified?: boolean;
  onOpenBookSpace: (bookId: string) => void;
  onOpenBook: (bookId: string) => void;
  onOpenWikiPage: (rel: string) => void;
  onImport: () => void;
}) {
  const books = useBookStore(s => s.books);
  const loadBooks = useBookStore(s => s.loadBooks);
  const removeBook = useBookStore(s => s.removeBook);
  const loadWikiRoot = useWikiStore(s => s.loadRoot);
  // 书 → 来源页：全库索引里的 bookIdToSource，wiki 根变化 / 窗口聚焦时跟着重建。
  const { index: wikiIndex } = useWikiIndex();
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [sortOpen, setSortOpen] = useState(false);
  const [formats, setFormats] = useState<BookFormat[]>([]);
  const [topics, setTopics] = useState<string[]>(() => (initialUnclassified ? [NO_TOPIC] : []));
  const [pendingBook, setPendingBook] = useState<Book | null>(null);

  useEffect(() => { void loadBooks(); }, [loadBooks]);
  useEffect(() => { void loadWikiRoot(); }, [loadWikiRoot]);

  // 书 → 主题：和主题页资料栏同一口径，索引变了才重算
  const bookTopics = useMemo(() => buildBookTopicIndex(wikiIndex), [wikiIndex]);
  const topicPages = useMemo(
    () => [...wikiIndex.byType.question].sort((a, b) => a.title.localeCompare(b.title, 'zh')),
    [wikiIndex],
  );

  const shelfBooks = useMemo(
    () => sortBooksByCreatedAt(filterBooks(books, { formats, topics }, bookTopics), sortBy),
    [books, formats, topics, bookTopics, sortBy],
  );

  // 计数交叉着算：格式的数字按「主题已筛完」的集合、主题的按「格式已筛完」的集合，
  // 这样点下去剩几本一目了然，也不会把自己那一组的选择算进自己的分母
  const byTopicOnly = useMemo(
    () => filterBooks(books, { formats: [], topics }, bookTopics),
    [books, topics, bookTopics],
  );
  const byFormatOnly = useMemo(
    () => filterBooks(books, { formats, topics: [] }, bookTopics),
    [books, formats, bookTopics],
  );

  const formatOptions = useMemo(() => FORMAT_OPTIONS.map(option => ({
    value: option.value,
    label: option.label,
    count: byTopicOnly.filter(book => book.format === option.value).length,
    dotColor: option.color,
  })), [byTopicOnly]);

  const topicOptions = useMemo(() => [
    ...topicPages.map(page => ({
      value: page.rel,
      label: page.title,
      count: byFormatOnly.filter(book => (bookTopics.get(book.id) ?? []).includes(page.rel)).length,
    })),
    {
      value: NO_TOPIC,
      label: '未归入主题',
      count: byFormatOnly.filter(book => (bookTopics.get(book.id) ?? []).length === 0).length,
      muted: true,
    },
  ], [topicPages, byFormatOnly, bookTopics]);

  const clearAllFilters = useCallback(() => { setFormats([]); setTopics([]); }, []);

  const chips: LibraryFilterChip[] = [
    ...formats.map(value => ({
      key: `format:${value}`,
      label: FORMAT_OPTIONS.find(option => option.value === value)?.label ?? value,
      dotColor: FORMAT_OPTIONS.find(option => option.value === value)?.color ?? TOPIC_CHIP_DOT,
      onRemove: () => setFormats(prev => toggleValue(prev, value)),
    })),
    ...topics.map(value => ({
      key: `topic:${value}`,
      label: value === NO_TOPIC ? '未归入主题' : `# ${wikiIndex.byRel.get(value)?.title ?? value}`,
      dotColor: TOPIC_CHIP_DOT,
      dotMuted: true,
      onRemove: () => setTopics(prev => toggleValue(prev, value)),
    })),
  ];

  const doRemoveBook = useCallback(async (book: Book) => {
    try {
      await removeBook(book.id);
      toast.success(`已移除《${book.title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '移除失败，请重试');
    }
  }, [removeBook]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 标题与右侧动作同一行，压在内容之上不吸顶。留白照主题页资料栏那条
          「资料 / 关系」工具条（TopicSidePanel：外层 px pt-4 pb-3 + 内层 h-9），
          两页顶部这一排落在同一条水平线上 */}
      <div data-tauri-drag-region className="flex shrink-0 items-center justify-between gap-4 px-6 pt-4 pb-3">
        <div className="text-[15px] font-semibold text-foreground">{title}</div>
        <div className="flex h-9 items-center gap-2">
          <LibraryFilterMenu
            label="格式"
            icon={<ListFilter className="h-3.5 w-3.5" />}
            heading="按内容格式"
            width="w-[212px]"
            options={formatOptions}
            selected={formats}
            onToggle={value => setFormats(prev => toggleValue(prev, value as BookFormat))}
            onClear={() => setFormats([])}
          />
          <LibraryFilterMenu
            label="主题"
            icon={<Hash className="h-3.5 w-3.5" />}
            heading="被收进哪个主题"
            width="w-[232px]"
            options={topicOptions}
            selected={topics}
            onToggle={value => setTopics(prev => toggleValue(prev, value))}
            onClear={() => setTopics([])}
          />
          <Popover open={sortOpen} onOpenChange={setSortOpen}>
            <PopoverTrigger className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors">
              <ArrowUpDown className="h-3.5 w-3.5" />
              {SORT_OPTIONS.find(o => o.value === sortBy)?.label}
            </PopoverTrigger>
            <PopoverContent align="end" className="w-36 p-1.5">
              {SORT_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  onClick={() => { setSortBy(opt.value); setSortOpen(false); }}
                  className={cn(
                    'w-full text-left px-2 py-1.5 rounded-md text-[13px] transition-colors',
                    sortBy === opt.value
                      ? 'bg-primary/10 text-primary font-semibold'
                      : 'text-foreground hover:bg-muted',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </PopoverContent>
          </Popover>
          <button
            onClick={onImport}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
          >
            <BookPlus className="h-3.5 w-3.5" />
            导入
          </button>
        </div>
      </div>

      {/* 筛完的条件摊在工具栏下方，一条一条单独摘；没筛就整行不渲染，书网格照旧顶上去 */}
      <LibraryFilterChips
        chips={chips}
        total={books.length}
        matched={shelfBooks.length}
        onClearAll={clearAllFilters}
      />

      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0 overflow-y-auto px-6 pt-6 pb-10">
          {shelfBooks.length === 0 ? (
            // 空得分两种：库里本来就没东西照旧劝导入，筛没了只该劝放宽条件
            <div className="max-w-[420px] rounded-2xl border border-dashed border-border p-6 flex flex-col items-start gap-2">
              <div className="text-sm font-semibold">{chips.length > 0 ? '没有符合条件的资料' : '还没有资料'}</div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {chips.length > 0
                  ? '当前筛选下书架是空的。放宽条件，或者清掉筛选看全部。'
                  : '导入一本书、文章或音视频，开始你的阅读。'}
              </p>
              <button
                onClick={chips.length > 0 ? clearAllFilters : onImport}
                className="mt-2 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
              >
                {chips.length > 0 ? '清除筛选' : <><BookPlus className="h-3.5 w-3.5" />导入资料</>}
              </button>
            </div>
          ) : (
            // 一行固定五本：窗口变宽只是间距变大，书不跟着变多也不换行错位
            <div className="grid grid-cols-5 gap-y-6">
              {shelfBooks.map(book => (
                <div key={book.id} className="flex justify-center">
                  <LibraryBook
                    book={book}
                    sourceRel={wikiIndex.bookIdToSource.get(book.id) ?? null}
                    onOpen={onOpenBookSpace}
                    onRead={onOpenBook}
                    onOpenSummary={onOpenWikiPage}
                    onRemove={setPendingBook}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <ConfirmDeleteDialog
        open={pendingBook !== null}
        title={`移除《${pendingBook?.title ?? ''}》？`}
        description="该书的摘录与划线将一并删除，此操作不可恢复。"
        onOpenChange={open => { if (!open) setPendingBook(null); }}
        onConfirm={() => {
          if (pendingBook) void doRemoveBook(pendingBook);
          setPendingBook(null);
        }}
      />
    </div>
  );
}
