/**
 * TriagePage — 待整理：还没放进主题的资料，一张列表，一条条放进主题处理掉（侧栏「待整理」与概览的提醒进来）。
 *
 * 不是主题：没有主题首页、地图、研究状态，也不出现在主题列表里。每份资料都该放进一个主题，
 * 主题外导入（订阅收进来、浏览器插件、粘贴链接）、移出主题、删主题剩下的资料先落在这里。
 *
 * 版式沿用原资料表：顶栏「待整理」+ 搜索；筛选条只留「格式」（这里都没主题，主题筛选没意义）；表头：全选、标题、所在主题、
 * 加入时间（点它切新旧）。行 = 勾选框（悬停或已在多选时才出）+ 类型色块 + 标题（未读蓝点）与来源 + 所在主题（虚线「待整理」，
 * 悬停变「+ 放进主题」，点开选主题面板：搜索 / 输入新名回车新建）+ 日期 + 悬停动作（阅读 / ⋯）。
 * 不放「导入」：导入资料要先选主题，这里不另开主题外导入的口子。
 * 勾选后底部浮条：放进主题… / 删除。放进主题后那一行就从这里消失。
 * 搜索、格式筛选与排序只活在页面 state 里（这一屏是侧栏一级入口，进阅读器再返回不需要保留）。
 */

import { useMemo, useState } from 'react';
import { MOTION, usePresence } from '@/lib/motion';
import { ArrowDown, ArrowUp, ChevronDown, Hash, ListFilter, Plus, Search, Trash2, X } from '@/components/ui/icons';
import { useWikiStore } from '@/stores/wikiStore';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { useUnclassifiedBooks } from '@/hooks/useUnclassifiedBooks';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { FORMAT_NAME, FORMAT_OPTIONS, matchesMaterialQuery, sourceHost } from '@/services/library/materialsFilter';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { LibraryFilterMenu, type LibraryFilterOption } from '@/components/materials/LibraryFilters';
import { CheckBox } from '@/components/topics/AssignTopicsDialog';
import { TopicPickerPanel, type TopicOption } from '@/components/topics/TopicPickerPanel';
import { FormatTile } from '@/components/topics/topicVisuals';
import { TranscriptStatusText } from '@/components/transcript/TranscriptStatus';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { BTN_SM_GHOST, MaterialMenu } from '@/components/materials/MaterialActions';
import { createTopicWithMaterials, moveMaterials } from '@/components/materials/moveMaterials';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { useBooks, useWikiStructure } from '@/hooks/data';
import { useListMotion } from '@/lib/listMotion';

/** 表头与行共用的列宽 */
const COL_TOPIC = 'w-[240px] shrink-0 max-[760px]:hidden';
const COL_DATE = 'w-[76px] shrink-0';
const COL_ACTS = 'w-[96px] shrink-0 max-[760px]:hidden';

export function TriagePage({ onOpenBook }: {
  /** 整屏阅读 */
  onOpenBook: (bookId: string) => void;
}) {
  const { t } = useTranslation('materials');
  const root = useWikiStore(s => s.root);
  // 主题即文件夹：原文文件找不到（rel_path 为空）的标「文件不见了」
  const folderLayout = isWikiLayoutV2(root);
  const index = useWikiStructure();
  const allBooks = useBooks();
  /** 就绪前是空表：免得开机索引还没建好时整库都闪进来 */
  const books = useUnclassifiedBooks();
  const [query, setQuery] = useState('');
  const [formats, setFormats] = useState<Book['format'][]>([]);
  const [newestFirst, setNewestFirst] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  /** 开着「放进主题」面板的那一行 */
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [bulkPicker, setBulkPicker] = useState(false);
  const [deleting, setDeleting] = useState<Book[] | null>(null);

  const topicOptions = useMemo<TopicOption[]>(
    () => [...index.byType.question]
      .sort((a, b) => a.title.localeCompare(b.title, 'zh'))
      .map(page => ({ rel: page.rel, title: page.title, status: page.status as QuestionStatus })),
    [index],
  );

  const rows = useMemo(() => books
    .filter(book => (formats.length === 0 || formats.includes(book.format)) && matchesMaterialQuery(book, query))
    .sort((a, b) => (newestFirst ? b.createdAt - a.createdAt : a.createdAt - b.createdAt)),
  [books, formats, query, newestFirst]);

  const formatFilterOptions = useMemo<LibraryFilterOption[]>(() => FORMAT_OPTIONS.map(option => ({
    value: option.value,
    label: option.label,
    mark: <span aria-hidden="true" className="size-2 shrink-0 rounded-[2px]" style={{ background: option.color }} />,
  })), []);

  // 放进主题 / 删掉的资料不再算在选择里
  const selected = useMemo(() => picked.filter(id => books.some(book => book.id === id)), [picked, books]);
  const toggleSelect = (id: string) => setPicked(list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]));
  // 放进主题 / 删掉几行：下面的行 FLIP 补位，新出现的行淡入；首次加载、搜索筛选换出一大片时不动
  const { ref: rowsRef, entering } = useListMotion<HTMLDivElement>(rows.map(book => book.id));
  const allOn = rows.length > 0 && rows.every(book => selected.includes(book.id));

  const moveTo = (bookIds: string[], targetRel: string) => {
    if (!root) return;
    void moveMaterials(root, bookIds, targetRel).then(ok => { if (ok) setPicked([]); });
  };
  const createAndMove = (bookIds: string[], title: string) => {
    if (!root) return;
    void createTopicWithMaterials(root, title, bookIds).then(ok => { if (ok) setPicked([]); });
  };
  // 底部浮条：上浮 300ms 进场，清空后下沉淡出 200ms 再卸（浮条上不报数，退场途中照常画）
  const bulkBar = usePresence(selected.length > 0, MOTION.exitPanel);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div data-drag-region="deep" className="flex min-h-[62px] shrink-0 flex-wrap items-center gap-2 px-6 pt-3.5 pb-2">
        <Breadcrumb items={[{ label: t('triage.title') }]} />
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
        {formats.length > 0 && (
          <button
            type="button"
            onClick={() => setFormats([])}
            className="flex h-6 items-center gap-1 rounded-md px-2 text-meta text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-2.5" />{t('page.clearFilters')}
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto pb-[110px]">
        <div ref={rowsRef} role="table" aria-label={t('triage.title')}>
          <div role="row" className="flex h-8 items-center gap-3 border-b border-border-soft px-6 text-meta text-muted-foreground">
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
            {/* 「标题」与行里的类型色块左边对齐 */}
            <span role="columnheader" className="min-w-0 flex-1">{t('page.colTitle')}</span>
            <span role="columnheader" className={cn(COL_TOPIC, 'pl-0.5')}>{t('page.colTopic')}</span>
            <span role="columnheader" aria-sort={newestFirst ? 'descending' : 'ascending'} className={cn(COL_DATE, 'flex justify-end')}>
              <button
                type="button"
                title={newestFirst ? t('page.sortNewestToggle') : t('page.sortOldestToggle')}
                onClick={() => setNewestFirst(value => !value)}
                className="flex h-[22px] items-center gap-1 rounded-sm px-1 text-fg-2 hover:bg-muted hover:text-foreground"
              >
                {t('page.sortByAdded')}
                {newestFirst ? <ArrowDown className="size-2.5" /> : <ArrowUp className="size-2.5" />}
              </button>
            </span>
            <span aria-hidden="true" className={COL_ACTS} />
          </div>

          {rows.length === 0 ? (
            <div className="py-14 text-center text-xs text-muted-foreground">
              {books.length > 0 ? t('page.noMatch') : t('triage.empty')}
            </div>
          ) : rows.map(book => {
            const on = selected.includes(book.id);
            return (
              <div
                key={book.id}
                role="row"
                data-material-row={book.id}
                data-flip-key={book.id}
                data-selected={on || undefined}
                className={cn(
                  'group flex h-10 items-center gap-3 border-b border-border-soft px-6',
                  on ? 'bg-primary/6' : 'hover:bg-hover',
                  entering.has(book.id) && 'motion-enter',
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
                    className="group/title flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-ui font-semibold"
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
                  {folderLayout && !book.relPath && (
                    <span title={t('page.fileMissingHint')} className="shrink-0 text-xs text-destructive">{t('page.fileMissing')}</span>
                  )}
                </div>
                <div role="cell" data-testid="material-topic" className={cn(COL_TOPIC, 'flex items-center')}>
                  <DropdownMenu open={pickerFor === book.id} onOpenChange={open => setPickerFor(open ? book.id : null)}>
                    <DropdownMenuTrigger
                      aria-label={t('triage.assignNamed', { title: book.title })}
                      className="group/topic flex h-[26px] max-w-full min-w-0 items-center gap-1 rounded-md pr-1 pl-0.5 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted"
                    >
                      <span className="inline-flex h-[22px] items-center rounded-full border border-dashed border-foreground/20 px-2 text-meta text-muted-foreground group-hover/topic:hidden group-data-[popup-open]/topic:hidden">
                        {t('triage.title')}
                      </span>
                      <span className="hidden h-[22px] items-center gap-1 px-1.5 text-meta text-primary group-hover/topic:inline-flex group-data-[popup-open]/topic:inline-flex">
                        <Plus className="size-2.5" />{t('page.assign')}
                      </span>
                      <ChevronDown className="size-2.5 shrink-0 text-muted-foreground opacity-0 group-hover/topic:opacity-100 group-data-[popup-open]/topic:opacity-100" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-[260px]">
                      {pickerFor === book.id && (
                        <TopicPickerPanel
                          topics={topicOptions}
                          placeholder={t('page.pickerPlaceholder')}
                          onPick={target => { setPickerFor(null); moveTo([book.id], target); }}
                          onCreate={title => { setPickerFor(null); createAndMove([book.id], title); }}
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
          })}
        </div>
      </div>

      {bulkBar.mounted && (
        <div
          role="toolbar"
          aria-label={t('page.bulkActions')}
          data-state={bulkBar.state}
          className="motion-rise absolute bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl bg-foreground p-1 text-xs whitespace-nowrap text-background shadow-[0_12px_32px_rgba(0,0,0,.22)]"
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
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-background/20" />
          <button
            type="button"
            onClick={() => setDeleting(allBooks.filter(book => selected.includes(book.id)))}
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
