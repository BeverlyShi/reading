/**
 * MaterialsPage — 资料列表：未归类 / 全部资料（主题书架合并 · 批 3，照原型 materials.js 的 `P.views.materials`）。
 *
 * 工具行：面包屑「工作台 / 资料」、「未归类 | 全部」分段（replace 不压栈）、搜索、格式 / 主题筛选（只在全部）、
 * 加入时间排序、导入。行 = 勾选框 + 类型色块 + 标题（未读蓝点）与「来源 · 格式」+「所在主题」（只在全部）
 * + 日期 + 悬停动作（阅读 / 放进主题 / ⋯）。勾选后底部浮条批量放进主题或新建主题并放入。
 *
 * 归属口径与主题页资料栏一致（buildBookTopicIndex）：未归类 = 不属于任何主题的资料。
 * 筛选、排序与选择都只活在 state 里，换档保留搜索与选择，离开页面就归零。
 */

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Download, Hash, ListFilter, Search, X } from 'lucide-react';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import {
  filterBooks, FORMAT_NAME, FORMAT_OPTIONS, matchesMaterialQuery, sortBooksByCreatedAt, sourceHost,
  type MaterialsSort,
} from '@/services/library/materialsFilter';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LibraryFilterChips, LibraryFilterMenu, type LibraryFilterChip } from '@/components/materials/LibraryFilters';
import { AssignTopicsDialog, CheckBox, NewTopicWithBooksDialog } from '@/components/topics/AssignTopicsDialog';
import { FormatTile, StatusDot } from '@/components/topics/topicVisuals';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { BTN_SM_GHOST, BTN_SM_QUIET, MaterialMenu } from '@/components/materials/MaterialActions';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';

export type MaterialsFilter = 'unclassified' | 'all';

const SORT_OPTIONS = [
  { value: 'newest', labelKey: 'page.sortNewest' },
  { value: 'oldest', labelKey: 'page.sortOldest' },
] as const satisfies ReadonlyArray<{ value: MaterialsSort; labelKey: string }>;

const TOPIC_CHIP_DOT = 'var(--muted-foreground)';

/** .chip */
export const CHIP = 'inline-flex h-[22px] max-w-[240px] shrink-0 items-center gap-[5px] rounded-full bg-muted px-2 text-[11px] whitespace-nowrap text-foreground/70';
/** .chip.link */
export const CHIP_LINK = cn(CHIP, 'cursor-pointer hover:bg-foreground/8 hover:text-foreground');

function toggleValue<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter(v => v !== value) : [...values, value];
}

/** 「来源 host · 格式名」；取不到来源就只写格式 */
export function materialSubtitle(book: Book): string {
  return [sourceHost(book.sourceUrl), FORMAT_NAME[book.format] ?? i18n.t('materials:source')].filter(Boolean).join(' · ');
}

function topicPagesOf(bookId: string, bookTopics: Map<string, string[]>, index: WikiIndex): WikiPage[] {
  return (bookTopics.get(bookId) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page !== undefined);
}

export function MaterialsPage({
  filter, onChangeFilter, onOpenWorkbenchHome, onOpenBook, onOpenPage, onImport,
}: {
  filter: MaterialsFilter;
  /** 分段切换：replace，不压栈 */
  onChangeFilter: (filter: MaterialsFilter) => void;
  /** 面包屑「工作台」：回工作台首页 */
  onOpenWorkbenchHome: () => void;
  /** 整屏阅读；from = 当前分段，面包屑用 */
  onOpenBook: (bookId: string, from: MaterialsFilter) => void;
  /** 打开主题页 */
  onOpenPage: (rel: string) => void;
  onImport: () => void;
}) {
  const { t } = useTranslation('materials');
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  const root = useWikiStore(s => s.root);
  const loadRoot = useWikiStore(s => s.loadRoot);
  const { index } = useWikiIndex();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);

  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<MaterialsSort>('newest');
  const [formats, setFormats] = useState<Book['format'][]>([]);
  const [topics, setTopics] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [assigning, setAssigning] = useState<string[] | null>(null);
  const [creatingWith, setCreatingWith] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState<Book | null>(null);

  useEffect(() => { void loadRoot(); }, [loadRoot]);

  // 索引对上当前根、书库加载过一次才出列表与空态，免得先闪一屏「全都未归类」
  const ready = booksLoaded && (!root || indexedRoot === root);
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  const unclassified = useMemo(() => books.filter(book => !bookTopics.has(book.id)), [books, bookTopics]);
  const topicPages = useMemo(
    () => [...index.byType.question].sort((a, b) => a.title.localeCompare(b.title, 'zh')),
    [index],
  );

  const isAll = filter === 'all';
  const rows = useMemo(() => {
    const base = isAll ? filterBooks(books, { formats, topics }, bookTopics) : unclassified;
    return sortBooksByCreatedAt(base.filter(book => matchesMaterialQuery(book, query)), sortBy);
  }, [isAll, books, formats, topics, bookTopics, unclassified, query, sortBy]);

  // 计数交叉着算：格式的数字按「主题已筛完」的集合、主题的按「格式已筛完」的集合
  const formatOptions = useMemo(() => {
    const byTopicOnly = filterBooks(books, { formats: [], topics }, bookTopics);
    return FORMAT_OPTIONS.map(option => ({
      value: option.value,
      label: option.label,
      count: byTopicOnly.filter(book => book.format === option.value).length,
      dotColor: option.color,
    }));
  }, [books, topics, bookTopics]);
  const topicOptions = useMemo(() => {
    const byFormatOnly = filterBooks(books, { formats, topics: [] }, bookTopics);
    return topicPages.map(page => ({
      value: page.rel,
      label: page.title,
      count: byFormatOnly.filter(book => (bookTopics.get(book.id) ?? []).includes(page.rel)).length,
    }));
  }, [books, formats, bookTopics, topicPages]);

  const chips: LibraryFilterChip[] = [
    ...formats.map(value => ({
      key: `format:${value}`,
      label: FORMAT_OPTIONS.find(option => option.value === value)?.label ?? value,
      dotColor: FORMAT_OPTIONS.find(option => option.value === value)?.color ?? TOPIC_CHIP_DOT,
      onRemove: () => setFormats(prev => toggleValue(prev, value)),
    })),
    ...topics.map(value => ({
      key: `topic:${value}`,
      label: `# ${index.byRel.get(value)?.title ?? value}`,
      dotColor: TOPIC_CHIP_DOT,
      dotMuted: true,
      onRemove: () => setTopics(prev => toggleValue(prev, value)),
    })),
  ];

  // 删掉的资料不再算在选择里
  const selected = useMemo(() => picked.filter(id => books.some(book => book.id === id)), [picked, books]);
  const toggleSelect = (id: string) => setPicked(list => toggleValue(list, id));

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div data-tauri-drag-region="deep" className="flex min-h-[54px] shrink-0 items-center gap-2 px-6 pt-1.5 pb-3">
        <nav aria-label={t('page.navLabel')} className="flex min-w-0">
          <Breadcrumb items={[{ label: t('page.workspace'), onClick: onOpenWorkbenchHome }, { label: t('page.title') }]} />
        </nav>
        <div role="tablist" aria-label={t('page.scopeLabel')} className="ml-1.5 inline-flex h-7 gap-0.5 rounded-lg border border-black/[0.035] bg-muted p-[3px]">
          {([['unclassified', t('page.unclassified')], ['all', t('page.all')]] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              onClick={() => { if (filter !== key) onChangeFilter(key); }}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground',
                filter === key && 'bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08)]',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <label className="flex h-8 w-[220px] items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
          <Search aria-hidden="true" className="size-3" />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('page.searchPlaceholder')}
            aria-label={t('page.searchPlaceholder')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        {isAll && (
          <>
            <LibraryFilterMenu
              label={t('page.formatFilter')}
              icon={<ListFilter className="size-3" />}
              heading={t('page.formatFilterHeading')}
              width="w-[212px]"
              options={formatOptions}
              selected={formats}
              onToggle={value => setFormats(prev => toggleValue(prev, value as Book['format']))}
              onClear={() => setFormats([])}
            />
            <LibraryFilterMenu
              label={t('page.topicFilter')}
              icon={<Hash className="size-3" />}
              heading={t('page.topicFilterHeading')}
              width="w-[232px]"
              options={topicOptions}
              selected={topics}
              onToggle={value => setTopics(prev => toggleValue(prev, value))}
              onClear={() => setTopics([])}
            />
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t('page.sort')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs text-foreground/70 outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('page.sortByAdded')}<ChevronDown aria-hidden="true" className="size-2.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-[140px]">
            <DropdownMenuRadioGroup value={sortBy} onValueChange={value => setSortBy(value as MaterialsSort)}>
              {SORT_OPTIONS.map(option => (
                <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick className="min-h-8 px-2 py-1.5 pr-8 text-xs">
                  {t(option.labelKey)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" onClick={onImport} className="h-7 gap-1.5 px-3 text-xs">
          <Download className="size-3" />{t('page.import')}
        </Button>
      </div>

      {isAll && (
        <LibraryFilterChips
          chips={chips}
          onClearAll={() => { setFormats([]); setTopics([]); }}
        />
      )}

      <p className="px-6 pb-3 text-[11px] text-muted-foreground">
        {isAll
          ? t('page.allHint')
          : t('page.unclassifiedHint')}
      </p>

      <div className="min-h-0 flex-1 overflow-auto pb-[110px]">
        <div role="list" aria-label={isAll ? t('page.allListLabel') : t('page.unclassifiedListLabel')} className="mx-6 border-t border-border">
          {ready && (rows.length === 0 ? (
            <div className="py-14 text-center text-xs text-muted-foreground">
              {!isAll && !query.trim() ? t('page.unclassifiedEmpty') : t('page.noMatch')}
            </div>
          ) : rows.map(book => {
            const on = selected.includes(book.id);
            const where = isAll ? topicPagesOf(book.id, bookTopics, index) : [];
            return (
              <div
                key={book.id}
                role="listitem"
                data-material-row={book.id}
                data-selected={on || undefined}
                className={cn(
                  'group flex h-14 items-center gap-3 border-b border-border/60 px-2.5',
                  on ? 'bg-primary/8' : 'hover:bg-muted/40',
                )}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={t('page.selectItem', { title: book.title })}
                  onClick={() => toggleSelect(book.id)}
                  className="flex shrink-0 cursor-pointer items-center"
                >
                  <CheckBox on={on} />
                </button>
                <FormatTile format={book.format} size="md" />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    title={book.title}
                    onClick={() => onOpenBook(book.id, filter)}
                    className="group/title flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] font-semibold"
                  >
                    {book.firstOpenedAt == null && (
                      <span role="img" aria-label={t('page.unread')} title={t('page.unread')} className="size-1.5 shrink-0 rounded-full bg-primary" />
                    )}
                    <span className="truncate group-hover/title:text-primary">{book.title}</span>
                  </button>
                  <div className="truncate text-[11px] text-muted-foreground">{materialSubtitle(book)}</div>
                </div>
                {isAll && (
                  <div data-testid="material-topics" className="flex w-[250px] shrink-0 gap-1 overflow-hidden">
                    {where.length > 0 ? (
                      <>
                        {where.slice(0, 2).map(page => (
                          <button key={page.rel} type="button" title={page.title} onClick={() => onOpenPage(page.rel)} className={CHIP_LINK}>
                            <StatusDot status={page.status as QuestionStatus} />
                            <span className="truncate">{page.title}</span>
                          </button>
                        ))}
                        {where.length > 2 && <span className={CHIP} title={where.slice(2).map(page => page.title).join(t('listSeparator'))}>…</span>}
                      </>
                    ) : <span className={CHIP}>{t('page.unclassified')}</span>}
                  </div>
                )}
                <div className="w-[60px] shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
                  {formatMonthDayFromMs(book.createdAt)}
                </div>
                <div
                  className={cn(
                    'flex w-[150px] shrink-0 justify-end gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100',
                    on && 'opacity-100',
                  )}
                >
                  <Button variant="ghost" className={BTN_SM_GHOST} onClick={() => onOpenBook(book.id, filter)}>{t('page.read')}</Button>
                  <Button variant="ghost" className={BTN_SM_QUIET} onClick={() => setAssigning([book.id])}>{t('page.assign')}</Button>
                  <MaterialMenu
                    bookId={book.id}
                    title={book.title}
                    onAssign={() => setAssigning([book.id])}
                    onDelete={() => setDeleting(book)}
                  />
                </div>
              </div>
            );
          }))}
        </div>
      </div>

      {selected.length > 0 && (
        <div
          role="toolbar"
          aria-label={t('page.bulkActions')}
          className="absolute bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-border bg-background py-2 pr-2 pl-2 text-xs whitespace-nowrap shadow-[0_12px_32px_rgba(0,0,0,.14)] animate-in fade-in-0 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none"
        >
          <Button className="h-6 rounded-md px-2.5 text-[11px]" onClick={() => setAssigning(selected)}>{t('actions.assignTopic')}</Button>
          <Button variant="outline" className="h-6 rounded-md px-2.5 text-[11px]" onClick={() => setCreatingWith(selected)}>{t('page.createTopicWith')}</Button>
          <button
            type="button"
            aria-label={t('page.clearSelection')}
            title={t('page.clearSelection')}
            onClick={() => setPicked([])}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      <AssignTopicsDialog
        bookIds={assigning}
        onOpenChange={open => { if (!open) setAssigning(null); }}
        onDone={() => setPicked([])}
      />
      <NewTopicWithBooksDialog
        bookIds={creatingWith}
        onOpenChange={open => { if (!open) setCreatingWith(null); }}
        onCreated={() => setPicked([])}
      />
      <DeleteMaterialDialog
        book={deleting}
        onOpenChange={open => { if (!open) setDeleting(null); }}
        onDeleted={id => setPicked(list => list.filter(x => x !== id))}
      />
    </div>
  );
}
