/**
 * MaterialsPage — 资料列表：所有资料一张表（原「未归类 | 全部」两档合并，未归类降成主题筛选里的一项）。
 *
 * 顶栏：「‹ 资料」（资料表挂在主题首页下面、只有这一个入口，‹ 与 Esc / ⌘[ 回主题首页）、搜索、导入。筛选条：格式 / 主题（第一项「未归类」）两个筛选按钮 + 清除筛选。
 * 表头：全选、标题、所在主题、加入时间（点它切新旧）。行 = 勾选框（悬停或已在多选时才出）+ 类型色块 + 标题（未读蓝点）
 * 与来源 + 所在主题（点开选主题面板：切换 / 搜索 / 输入新名回车新建 / 移出主题）+ 日期 + 悬停动作（阅读 / ⋯）。
 * 勾选后底部浮条：放进主题…（同一个选主题面板）/ 删除。
 *
 * 归属口径与主题页资料栏一致（buildBookTopicIndex），单一归属：一份资料至多一个主题。
 * 搜索、筛选、排序存在 materialsViewStore（进阅读器再返回时保留）；勾选只活在页面 state 里。
 */

import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Download, Hash, ListFilter, Plus, Search, Trash2, X } from 'lucide-react';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useMaterialsViewStore } from '@/stores/materialsViewStore';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import {
  filterBooks, FORMAT_NAME, FORMAT_OPTIONS, matchesMaterialQuery, sortBooksByCreatedAt, sourceHost, UNCLASSIFIED,
} from '@/services/library/materialsFilter';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { Breadcrumb } from '@/components/Breadcrumb';
import { useBackShortcut } from '@/hooks/useBackShortcut';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { LibraryFilterMenu, type LibraryFilterOption } from '@/components/materials/LibraryFilters';
import { CheckBox } from '@/components/topics/AssignTopicsDialog';
import { TopicPickerPanel, type TopicOption } from '@/components/topics/TopicPickerPanel';
import { FormatTile, StatusDot } from '@/components/topics/topicVisuals';
import { TranscriptStatusText } from '@/components/transcript/TranscriptStatus';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { BTN_SM_GHOST, MaterialMenu } from '@/components/materials/MaterialActions';
import { createTopicWithMaterials, moveMaterials } from '@/components/materials/moveMaterials';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';

const UNCLASSIFIED_MARK = (
  <span aria-hidden="true" className="size-[9px] shrink-0 rounded-full border-[1.5px] border-dashed border-muted-foreground/60" />
);

/** 表头与行共用的列宽 */
const COL_TOPIC = 'w-[240px] shrink-0 max-[760px]:hidden';
const COL_DATE = 'w-[76px] shrink-0';
const COL_ACTS = 'w-[96px] shrink-0 max-[760px]:hidden';

export function MaterialsPage({ onOpenTopicsHome, onOpenBook, onImport }: {
  /** 页头 ‹（与 Esc / ⌘[）：回主题首页——资料页只有主题首页这一个入口 */
  onOpenTopicsHome: () => void;
  /** 整屏阅读 */
  onOpenBook: (bookId: string) => void;
  onImport: () => void;
}) {
  const { t } = useTranslation('materials');
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  const root = useWikiStore(s => s.root);
  const loadRoot = useWikiStore(s => s.loadRoot);
  const { index } = useWikiIndex();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const { query, formats, topics, sort, setQuery, setFormats, setTopics, setSort, clearFilters } = useMaterialsViewStore();

  const [picked, setPicked] = useState<string[]>([]);
  /** 开着「所在主题」面板的那一行 */
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [bulkPicker, setBulkPicker] = useState(false);
  const [deleting, setDeleting] = useState<Book[] | null>(null);

  useEffect(() => { void loadRoot(); }, [loadRoot]);

  // 索引对上当前根、书库加载过一次才出列表与空态，免得先闪一屏「全都未归类」
  const ready = booksLoaded && (!root || indexedRoot === root);
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  const topicPages = useMemo(
    () => [...index.byType.question].sort((a, b) => a.title.localeCompare(b.title, 'zh')),
    [index],
  );
  const topicOptions = useMemo<TopicOption[]>(
    () => topicPages.map(page => ({ rel: page.rel, title: page.title, status: page.status as QuestionStatus })),
    [topicPages],
  );

  // 主题被删 / 改名后筛选里留着的旧 rel 不再算
  const liveTopics = useMemo(
    () => topics.filter(value => value === UNCLASSIFIED || index.byRel.has(value)),
    [topics, index],
  );

  const rows = useMemo(() => {
    const base = filterBooks(books, { formats, topics: liveTopics }, bookTopics);
    return sortBooksByCreatedAt(base.filter(book => matchesMaterialQuery(book, query)), sort);
  }, [books, formats, liveTopics, bookTopics, query, sort]);

  const formatFilterOptions = useMemo<LibraryFilterOption[]>(() => FORMAT_OPTIONS.map(option => ({
    value: option.value,
    label: option.label,
    mark: <span aria-hidden="true" className="size-2 shrink-0 rounded-[2px]" style={{ background: option.color }} />,
  })), []);
  const topicFilterOptions = useMemo<LibraryFilterOption[]>(() => [
    { value: UNCLASSIFIED, label: t('page.unclassified'), hint: t('page.unclassifiedOptionHint'), mark: UNCLASSIFIED_MARK, divider: topicPages.length > 0 },
    ...topicPages.map(page => ({ value: page.rel, label: page.title, mark: <StatusDot status={page.status as QuestionStatus} /> })),
  ], [t, topicPages]);

  // 删掉的资料不再算在选择里
  const selected = useMemo(() => picked.filter(id => books.some(book => book.id === id)), [picked, books]);
  const toggleSelect = (id: string) => setPicked(list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]));
  const allOn = rows.length > 0 && rows.every(book => selected.includes(book.id));
  const hasFilters = formats.length > 0 || liveTopics.length > 0;
  const onlyUnclassified = liveTopics.length === 1 && liveTopics[0] === UNCLASSIFIED && formats.length === 0 && !query.trim();

  const moveTo = (bookIds: string[], targetRel: string | null) => {
    if (!root) return;
    void moveMaterials(root, bookIds, targetRel).then(ok => { if (ok && bookIds.length > 1) setPicked([]); });
  };
  // Esc / ⌘[ 回主题首页；勾着资料时 Esc 先清勾选
  useBackShortcut(key => {
    if (key === 'escape' && picked.length) setPicked([]);
    else onOpenTopicsHome();
  });

  const createAndMove = (bookIds: string[], title: string) => {
    if (!root) return;
    void createTopicWithMaterials(root, title, bookIds).then(ok => { if (ok && bookIds.length > 1) setPicked([]); });
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div data-tauri-drag-region="deep" className="flex min-h-[54px] shrink-0 flex-wrap items-center gap-2 px-6 pt-1.5 pb-2">
        <nav aria-label={t('page.navLabel')} className="flex min-w-0">
          <Breadcrumb onBack={onOpenTopicsHome} backTitle={t('page.backToTopics')} items={[{ label: t('page.title') }]} />
        </nav>
        <span className="flex-1" />
        <label className="flex h-7 w-[240px] items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-muted-foreground">
          <Search aria-hidden="true" className="size-3" />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('page.searchPlaceholder')}
            aria-label={t('page.searchPlaceholder')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <Button variant="outline" onClick={onImport} className="h-7 gap-1.5 px-3 text-xs">
          <Download className="size-3" />{t('page.import')}
        </Button>
      </div>

      <div role="toolbar" aria-label={t('page.filtersLabel')} className="flex min-h-[34px] shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-6 pb-2.5">
        <LibraryFilterMenu
          label={t('page.formatFilter')}
          icon={<ListFilter className="size-2.5 shrink-0" />}
          width="w-[216px]"
          options={formatFilterOptions}
          selected={formats}
          onChange={values => setFormats(values as Book['format'][])}
        />
        <LibraryFilterMenu
          label={t('page.topicFilter')}
          icon={<Hash className="size-2.5 shrink-0" />}
          width="w-[260px]"
          options={topicFilterOptions}
          selected={liveTopics}
          searchPlaceholder={t('page.findTopic')}
          onChange={setTopics}
        />
        {hasFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-2.5" />{t('page.clearFilters')}
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto pb-[110px]">
        <div role="table" aria-label={t('page.title')}>
          <div role="row" className="flex h-8 items-center gap-3 border-b border-border/70 px-6 text-[11px] text-muted-foreground">
            <button
              type="button"
              role="checkbox"
              aria-checked={allOn}
              aria-label={t('page.selectAll')}
              disabled={rows.length === 0}
              onClick={() => setPicked(allOn ? [] : rows.map(book => book.id))}
              className="flex shrink-0 cursor-pointer items-center disabled:cursor-default disabled:opacity-40"
            >
              <CheckBox on={allOn} />
            </button>
            <span role="columnheader" className="min-w-0 flex-1 pl-[36px]">{t('page.colTitle')}</span>
            <span role="columnheader" className={cn(COL_TOPIC, 'pl-0.5')}>{t('page.colTopic')}</span>
            <span role="columnheader" aria-sort={sort === 'newest' ? 'descending' : 'ascending'} className={cn(COL_DATE, 'flex justify-end')}>
              <button
                type="button"
                title={sort === 'newest' ? t('page.sortNewestToggle') : t('page.sortOldestToggle')}
                onClick={() => setSort(sort === 'newest' ? 'oldest' : 'newest')}
                className="flex h-[22px] items-center gap-1 rounded px-1 text-foreground/70 hover:bg-muted hover:text-foreground"
              >
                {t('page.sortByAdded')}
                {sort === 'newest' ? <ArrowDown className="size-2.5" /> : <ArrowUp className="size-2.5" />}
              </button>
            </span>
            <span aria-hidden="true" className={COL_ACTS} />
          </div>

          {ready && (rows.length === 0 ? (
            <div className="py-14 text-center text-xs text-muted-foreground">
              {onlyUnclassified ? t('page.allAssigned') : books.length === 0 ? t('page.emptyLibrary') : t('page.noMatch')}
            </div>
          ) : rows.map(book => {
            const on = selected.includes(book.id);
            const rel = bookTopics.get(book.id)?.[0] ?? null;
            const topic: WikiPage | undefined = rel ? index.byRel.get(rel) : undefined;
            return (
              <div
                key={book.id}
                role="row"
                data-material-row={book.id}
                data-selected={on || undefined}
                className={cn(
                  'group flex h-10 items-center gap-3 border-b border-border/60 px-6',
                  on ? 'bg-primary/6' : 'hover:bg-muted/40',
                )}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={t('page.selectItem', { title: book.title })}
                  onClick={() => toggleSelect(book.id)}
                  className={cn(
                    'flex shrink-0 cursor-pointer items-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                    (on || selected.length > 0) && 'opacity-100',
                  )}
                >
                  <CheckBox on={on} />
                </button>
                <FormatTile format={book.format} />
                <div role="cell" className="flex min-w-0 flex-1 items-center gap-2">
                  <button
                    type="button"
                    title={book.title}
                    onClick={() => onOpenBook(book.id)}
                    className="group/title flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] font-semibold"
                  >
                    {book.firstOpenedAt == null && (
                      <span role="img" aria-label={t('page.unread')} title={t('page.unread')} className="size-1.5 shrink-0 rounded-full bg-primary" />
                    )}
                    <span className="truncate group-hover/title:text-primary">{book.title}</span>
                  </button>
                  <span className="max-w-[220px] shrink-0 truncate text-xs text-muted-foreground">
                    {sourceHost(book.sourceUrl) ?? FORMAT_NAME[book.format] ?? i18n.t('materials:source')}
                  </span>
                  <TranscriptStatusText book={book} className="shrink-0 text-xs text-muted-foreground" />
                </div>
                <div role="cell" data-testid="material-topic" className={cn(COL_TOPIC, 'flex items-center')}>
                  <DropdownMenu
                    open={pickerFor === book.id}
                    onOpenChange={open => setPickerFor(open ? book.id : null)}
                  >
                    <DropdownMenuTrigger
                      aria-label={t('page.topicCell', { title: topic?.title ?? t('page.unclassified') })}
                      className="group/topic flex h-[26px] max-w-full min-w-0 items-center gap-1 rounded-md pr-1 pl-0.5 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted"
                    >
                      {topic ? (
                        <span className="inline-flex h-[22px] min-w-0 items-center gap-[5px] rounded-full border border-border bg-background px-2 text-[11px] whitespace-nowrap text-foreground/80">
                          <StatusDot status={topic.status as QuestionStatus} />
                          <span className="truncate">{topic.title}</span>
                        </span>
                      ) : (
                        <>
                          <span className="inline-flex h-[22px] items-center rounded-full border border-dashed border-foreground/20 px-2 text-[11px] text-muted-foreground group-hover/topic:hidden group-data-[popup-open]/topic:hidden">
                            {t('page.unclassified')}
                          </span>
                          <span className="hidden h-[22px] items-center gap-1 px-1.5 text-[11px] text-primary group-hover/topic:inline-flex group-data-[popup-open]/topic:inline-flex">
                            <Plus className="size-2.5" />{t('page.assign')}
                          </span>
                        </>
                      )}
                      <ChevronDown className="size-2.5 shrink-0 text-muted-foreground opacity-0 group-hover/topic:opacity-100 group-data-[popup-open]/topic:opacity-100" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-[260px]">
                      {pickerFor === book.id && (
                        <TopicPickerPanel
                          topics={topicOptions}
                          currentRel={rel}
                          placeholder={t('page.pickerPlaceholder')}
                          onPick={target => { setPickerFor(null); if (target !== rel) moveTo([book.id], target); }}
                          onCreate={title => { setPickerFor(null); createAndMove([book.id], title); }}
                          onDetach={rel ? () => { setPickerFor(null); moveTo([book.id], null); } : undefined}
                        />
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <div role="cell" className={cn(COL_DATE, 'text-right text-xs text-muted-foreground tabular-nums')}>
                  {formatMonthDayFromMs(book.createdAt)}
                </div>
                <div
                  className={cn(
                    COL_ACTS,
                    'flex justify-end gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100',
                  )}
                >
                  <Button variant="ghost" className={BTN_SM_GHOST} onClick={() => onOpenBook(book.id)}>{t('page.read')}</Button>
                  <MaterialMenu
                    bookId={book.id}
                    title={book.title}
                    // 等「⋯」菜单关完再开选主题面板，免得焦点回到「⋯」上把新开的面板当成点外面关掉
                    onAssign={() => { setTimeout(() => setPickerFor(book.id), 0); }}
                    onDelete={() => setDeleting([book])}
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
          className="absolute bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl bg-foreground p-1 text-xs whitespace-nowrap text-background shadow-[0_12px_32px_rgba(0,0,0,.22)] animate-in fade-in-0 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none"
        >
          <DropdownMenu open={bulkPicker} onOpenChange={setBulkPicker}>
            <DropdownMenuTrigger className="flex h-7 items-center gap-1.5 rounded-md px-2.5 outline-hidden hover:bg-background/12 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-background/12">
              <Hash className="size-3" />{t('actions.assignTopic')}
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-[260px]">
              {bulkPicker && (
                <TopicPickerPanel
                  topics={topicOptions}
                  placeholder={t('page.pickerPlaceholder')}
                  onPick={target => { setBulkPicker(false); moveTo(selected, target); }}
                  onCreate={title => { setBulkPicker(false); createAndMove(selected, title); }}
                  onDetach={() => { setBulkPicker(false); moveTo(selected, null); }}
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-background/20" />
          <button
            type="button"
            onClick={() => setDeleting(books.filter(book => selected.includes(book.id)))}
            className="flex h-7 items-center gap-1.5 rounded-md px-2.5 hover:bg-background/12"
          >
            <Trash2 className="size-3" />{t('page.delete')}
          </button>
          <button
            type="button"
            aria-label={t('page.clearSelection')}
            title={t('page.clearSelection')}
            onClick={() => setPicked([])}
            className="flex size-7 items-center justify-center rounded-md hover:bg-background/12"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      <DeleteMaterialDialog
        book={null}
        books={deleting}
        onOpenChange={open => { if (!open) setDeleting(null); }}
        onDeleted={id => setPicked(list => list.filter(x => x !== id))}
      />
    </div>
  );
}
