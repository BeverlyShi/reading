/**
 * TopicMaterialsTable — 主题工作区「资料」标签：本主题范围的资料一张表（照原型 TopicAfterImport 的 onTable 段）。
 *
 * 成员口径与首页分类卡同一份（topicMaterialItems：地图上主题区域框住的内容），一个照片集只占一行。
 * 顶部：搜索（按标题包含）+ 分段筛选（全部 / 五类）；表头：全选、名称 / 添加时间 / 编辑时间可排序。
 * 一次出 40 行，滚到底（底部哨兵进视口）再接 40 行；超过 40 行且出完了才说「没有更多了」。不显示数量。
 * 点行 = 在工作区开那一项的标签；勾选后底部白底浮条：移到其他主题 / 删除 / 取消选择，操作完清空选择，Esc 也清。
 * 筛选、搜索、排序按主题记在 topicMaterialsViewStore（首页卡片的「查看全部」先写筛选再开这个标签）。
 *
 * 写入一律走 WikiPage 递来的回调：本主题正开着，原文的归属要走打开中文档的写入链路摘，不能从盘上改。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowRight, ArrowUp, Search, Trash2, X } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { MOTION, usePresence } from '@/lib/motion';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
import type { WikiIndex, WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import { FORMAT_NAME } from '@/services/library/materialsFilter';
import {
  DEFAULT_TOPIC_MATERIALS_SORT, useTopicMaterialsViewStore, type TopicMaterialsFilter, type TopicMaterialsSortKey,
} from '@/stores/topicMaterialsViewStore';
import type { Book } from '@/types/book';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CheckBox } from '@/components/topics/AssignTopicsDialog';
import { TopicPickerPanel, type TopicOption } from '@/components/topics/TopicPickerPanel';
import { FormatTile } from '@/components/topics/topicVisuals';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { bookTabRel } from './DocCard';
import { TOPIC_MATERIAL_CATEGORIES, topicMaterialItems, type TopicMaterialItem } from './topicMaterials';
import { mapCategoryOf, typeDotClass } from './wikiVisuals';
import { useBooks } from '@/hooks/data';
import { useLatest } from '@/hooks/useLatest';

/** 一次加载的行数 */
export const TOPIC_TABLE_PAGE = 40;

const FILTERS: TopicMaterialsFilter[] = ['all', ...TOPIC_MATERIAL_CATEGORIES];

/** 表头与行共用的列宽 */
const COL_TYPE = 'w-[96px] shrink-0';
const COL_DATE = 'w-[84px] shrink-0 max-[760px]:hidden';

const BAR_BTN = 'inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs whitespace-nowrap outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

type MoveItem = { bookId: string } | { rel: string };

export interface TopicMaterialsTableProps {
  topic: WikiPage;
  /** 地图那张全库关系图（workspace.mapGraph）：成员与地图同源 */
  graph: RelationMap;
  /** 「移到其他主题」的候选从这里取 */
  index: WikiIndex;
  /** 开那一项的标签：原文是 `book:<id>`，页面是 rel */
  onOpen: (rel: string) => void;
  onMoveBook?: (bookId: string, topicRel: string) => void;
  onMovePage?: (rel: string, topicRel: string) => void | Promise<void>;
  /** 「移到其他主题」里输入新名回车：新建主题（同名已有就用它）再移过去 */
  onCreateTopicMove?: (topicTitle: string, item: MoveItem) => void | Promise<void>;
  /** 删总结 / 摘录：调用方自带撤销提示 */
  onDeletePage?: (rel: string) => void | Promise<void>;
  /** 原文删掉之后：本主题这边的 book_ids 由调用方走打开中文档的链路摘 */
  onDetachBook?: (bookId: string) => void;
}

const moveItemOf = (item: TopicMaterialItem): MoveItem | null => (
  item.bookId ? { bookId: item.bookId } : item.rel ? { rel: item.rel } : null
);

/** 让 React 先把刷新后的索引渲染出去，回调里的闭包才是新的 */
const nextTick = () => new Promise(resolve => setTimeout(resolve, 0));

export function TopicMaterialsTable(props: TopicMaterialsTableProps) {
  const { topic, graph, index, onOpen, onMoveBook, onMovePage, onCreateTopicMove, onDeletePage, onDetachBook } = props;
  const { t } = useTranslation('materials');
  const latest = useLatest(props);
  const books = useBooks();
  const filter = useTopicMaterialsViewStore(s => s.filterByTopic[topic.rel] ?? 'all');
  const query = useTopicMaterialsViewStore(s => s.queryByTopic[topic.rel] ?? '');
  const sort = useTopicMaterialsViewStore(s => s.sortByTopic[topic.rel] ?? DEFAULT_TOPIC_MATERIALS_SORT);
  const setFilter = useTopicMaterialsViewStore(s => s.setFilter);
  const setQuery = useTopicMaterialsViewStore(s => s.setQuery);
  const setSort = useTopicMaterialsViewStore(s => s.setSort);

  const items = useMemo(
    () => topicMaterialItems({ graph, topicId: `page:${topic.rel}`, books }),
    [graph, topic.rel, books],
  );
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter(item => (filter === 'all' || item.category === filter) && (!q || item.title.toLowerCase().includes(q)));
    const sign = sort.dir === 'asc' ? 1 : -1;
    return list.sort((a, b) => {
      if (sort.key === 'name') return sign * a.title.localeCompare(b.title, 'zh');
      const key = sort.key === 'added' ? 'addedAt' : 'editedAt';
      return sign * (a[key] - b[key]) || a.title.localeCompare(b.title, 'zh');
    });
  }, [items, filter, query, sort]);

  // 换筛选 / 搜索 / 排序：从头出 40 行，勾选清掉
  const [limit, setLimit] = useState(TOPIC_TABLE_PAGE);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    setLimit(TOPIC_TABLE_PAGE);
    setPicked([]);
  }, [filter, query, sort.key, sort.dir, topic.rel]);
  const shown = rows.slice(0, limit);
  const hasMore = shown.length < rows.length;

  // 滚到底接着加载：哨兵进视口就再出 40 行；limit 变了重新观察，哨兵还在视口里就继续加
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!hasMore || !sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(value => value + TOPIC_TABLE_PAGE);
    }, { root: scrollRef.current, rootMargin: '120px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  // 删掉 / 移走的不再算在选择里
  const selected = useMemo(() => picked.filter(id => items.some(item => item.id === id)), [picked, items]);
  const selectedItems = useMemo(() => items.filter(item => selected.includes(item.id)), [items, selected]);
  const toggleSelect = (id: string) => setPicked(list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]));
  const allOn = shown.length > 0 && shown.every(item => selected.includes(item.id));
  const clear = () => setPicked([]);

  // Esc 清空选择（标签藏着时不管）
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hasSelection = selected.length > 0;
  // 底部浮条：上浮 300ms 进场，清空后下沉淡出 200ms 再卸（浮条上不报数，退场途中照常画）
  const bulkBar = usePresence(hasSelection, MOTION.exitPanel);
  useEffect(() => {
    if (!hasSelection) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || rootRef.current?.closest('[hidden]')) return;
      setPicked([]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasSelection]);

  const toggleSort = (key: TopicMaterialsSortKey) => {
    if (sort.key === key) setSort(topic.rel, { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' });
    // 名称先 A→Z，时间先新的在前
    else setSort(topic.rel, { key, dir: key === 'name' ? 'asc' : 'desc' });
  };

  // 「移到其他主题」的候选：除本主题外的全部主题，最近编辑的在前（同地图抽屉）
  const topics = useMemo<TopicOption[]>(() => index.byType.question
    .filter(page => page.rel !== topic.rel)
    .sort((a, b) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity))
    .map(page => ({ rel: page.rel, title: page.title })), [index, topic.rel]);
  const canMove = !!onMoveBook || !!onMovePage;
  const canDelete = !!onDeletePage || !!onDetachBook;
  const [moving, setMoving] = useState(false);

  const moveTo = async (targetRel: string) => {
    const chosen = selectedItems;
    clear();
    for (const item of chosen) {
      if (item.bookId) latest.current.onMoveBook?.(item.bookId, targetRel);
      else if (item.rel) await latest.current.onMovePage?.(item.rel, targetRel);
    }
  };
  // 新建主题只建一次：第一项建好，后面的等索引刷新、拿到新闭包后按同名主题移过去
  const createAndMove = async (title: string) => {
    const chosen = selectedItems.map(moveItemOf).filter((item): item is MoveItem => item !== null);
    clear();
    for (const [i, item] of chosen.entries()) {
      if (i > 0) await nextTick();
      await latest.current.onCreateTopicMove?.(title, item);
    }
  };

  // 删除：只有页面就直接删（调用方自带撤销）；有原文先过删除确认框，确认后原文与页面两路都删
  const [deleting, setDeleting] = useState<Book[] | null>(null);
  const pendingPages = useRef<string[] | null>(null);
  const deletePages = async (rels: string[]) => {
    for (const rel of rels) await latest.current.onDeletePage?.(rel);
  };
  const remove = () => {
    const pages = selectedItems.flatMap(item => (!item.bookId && item.rel ? [item.rel] : []));
    const bookList = selectedItems.flatMap(item => (item.book ? [item.book] : []));
    if (bookList.length === 0) {
      clear();
      void deletePages(pages);
      return;
    }
    pendingPages.current = pages;
    setDeleting(bookList);
  };

  const ariaSort = (key: TopicMaterialsSortKey) => (sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined);
  const sortButton = (key: TopicMaterialsSortKey, label: string) => {
    const on = sort.key === key;
    const Arrow = sort.dir === 'asc' ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        className={cn(
          '-ml-1 flex h-[22px] items-center gap-1 rounded-sm px-1 hover:bg-muted hover:text-foreground',
          on ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        {label}
        {on && <Arrow className="size-2.5" />}
      </button>
    );
  };

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 pt-4 pb-2">
        <label className="flex h-7 w-[240px] items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-muted-foreground">
          <Search aria-hidden="true" className="size-3" />
          <input
            value={query}
            onChange={event => setQuery(topic.rel, event.target.value)}
            placeholder={t('topicTable.search')}
            aria-label={t('topicTable.search')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <ToggleGroup
          aria-label={t('topicTable.filterLabel')}
          value={[filter]}
          // 单选：再点一下已选中的那项不取消
          onValueChange={values => { if (values.length > 0) setFilter(topic.rel, values[values.length - 1] as TopicMaterialsFilter); }}
          spacing={0}
          className="h-7 flex-wrap rounded-lg bg-muted p-0.5"
        >
          {FILTERS.map(value => (
            <ToggleGroupItem
              key={value}
              value={value}
              size="sm"
              className={cn(
                'h-6 min-w-0 rounded-md px-2.5 text-muted-foreground',
                'hover:bg-transparent hover:text-foreground',
                'aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-[0_0_0_1px_var(--border)]',
              )}
            >
              {t(`topicTable.filters.${value}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto pb-[110px]">
        <div role="table" aria-label={t('topicTable.label')}>
          <div role="row" className="sticky top-0 z-10 flex h-8 items-center gap-3 border-b border-border bg-background px-6 text-meta text-muted-foreground">
            <button
              type="button"
              role="checkbox"
              aria-checked={allOn}
              aria-label={t('topicTable.selectAll')}
              disabled={shown.length === 0}
              onClick={() => setPicked(allOn ? [] : shown.map(item => item.id))}
              className="flex shrink-0 cursor-pointer items-center disabled:cursor-default disabled:opacity-40"
            >
              <CheckBox on={allOn} tone="ink" />
            </button>
            <span role="columnheader" aria-sort={ariaSort('name')} className="min-w-0 flex-1 pl-[34px]">{sortButton('name', t('topicTable.col.name'))}</span>
            <span role="columnheader" className={COL_TYPE}>{t('topicTable.col.type')}</span>
            <span role="columnheader" aria-sort={ariaSort('added')} className={COL_DATE}>{sortButton('added', t('topicTable.col.added'))}</span>
            <span role="columnheader" aria-sort={ariaSort('edited')} className={COL_DATE}>{sortButton('edited', t('topicTable.col.edited'))}</span>
          </div>

          {rows.length === 0 ? (
            <div className="py-14 text-center text-xs text-muted-foreground">
              {query.trim() ? t('topicTable.noMatch') : t('topicTable.empty')}
            </div>
          ) : shown.map(item => {
            const on = selected.includes(item.id);
            const target = item.bookId ? bookTabRel(item.bookId) : item.rel;
            return (
              <div
                key={item.id}
                role="row"
                data-material-row={item.id}
                data-selected={on || undefined}
                onClick={() => { if (target) onOpen(target); }}
                className={cn(
                  'group flex h-10 cursor-pointer items-center gap-3 border-b border-border-soft px-6',
                  on ? 'bg-muted' : 'hover:bg-hover',
                )}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={t('topicTable.selectItem', { title: item.title })}
                  onClick={event => { event.stopPropagation(); toggleSelect(item.id); }}
                  className={cn(
                    'flex shrink-0 cursor-pointer items-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                    (on || hasSelection) && 'opacity-100',
                  )}
                >
                  <CheckBox on={on} tone="ink" />
                </button>
                <div role="cell" className="flex min-w-0 flex-1 items-center gap-3">
                  {item.type === 'book'
                    ? <FormatTile format={item.book?.format ?? 'article'} />
                    : (
                      <span aria-hidden="true" className="flex size-[22px] shrink-0 items-center justify-center">
                        <span className={typeDotClass(item.type as WikiPageType)} />
                      </span>
                    )}
                  <span title={item.title} className="min-w-0 truncate text-ui">{item.title}</span>
                </div>
                <div role="cell" className={cn(COL_TYPE, 'truncate text-xs text-muted-foreground')}>
                  {item.book ? FORMAT_NAME[item.book.format] : mapCategoryOf(item.type).label}
                </div>
                <div role="cell" className={cn(COL_DATE, 'text-meta text-muted-foreground tabular-nums')}>
                  {formatMonthDayFromMs(item.addedAt) ?? ''}
                </div>
                <div role="cell" className={cn(COL_DATE, 'text-meta text-muted-foreground tabular-nums')}>
                  {formatMonthDayFromMs(item.editedAt) ?? ''}
                </div>
              </div>
            );
          })}
          {hasMore && <div ref={sentinelRef} data-testid="topic-table-sentinel" aria-hidden="true" className="h-px" />}
          {!hasMore && rows.length > TOPIC_TABLE_PAGE && (
            <div className="py-4 text-center text-meta text-muted-foreground">{t('topicTable.noMore')}</div>
          )}
        </div>
      </div>

      {bulkBar.mounted && (
        <div
          role="toolbar"
          aria-label={t('topicTable.bulkActions')}
          data-state={bulkBar.state}
          className="motion-rise absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-border bg-background p-1.5 shadow-[0_8px_28px_rgba(0,0,0,.12)]"
        >
          {canMove && (
            <DropdownMenu open={moving} onOpenChange={setMoving}>
              <DropdownMenuTrigger className={cn(BAR_BTN, 'data-[popup-open]:bg-muted')}>
                <ArrowRight aria-hidden="true" className="size-3" />
                {t('topicTable.move')}
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-[260px]">
                {moving && (
                  <TopicPickerPanel
                    topics={topics}
                    placeholder={t('topicTable.movePlaceholder')}
                    onPick={targetRel => { setMoving(false); void moveTo(targetRel); }}
                    onCreate={onCreateTopicMove ? title => { setMoving(false); void createAndMove(title); } : undefined}
                  />
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {canDelete && (
            <button type="button" onClick={remove} className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/8')}>
              <Trash2 aria-hidden="true" className="size-3" />
              {t('topicTable.delete')}
            </button>
          )}
          {(canMove || canDelete) && <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />}
          <button type="button" onClick={clear} className={cn(BAR_BTN, 'text-muted-foreground hover:text-foreground')}>
            <X aria-hidden="true" className="size-3" />
            {t('topicTable.clear')}
          </button>
        </div>
      )}

      <DeleteMaterialDialog
        book={null}
        books={deleting}
        skipTopicRels={[topic.rel]}
        onOpenChange={open => { if (!open) setDeleting(null); }}
        onDeleted={bookId => {
          // 本主题这边的 book_ids 由调用方走打开中文档的链路摘（别从盘上改，免得被自动保存盖回去）
          onDetachBook?.(bookId);
          setPicked([]);
          const pages = pendingPages.current;
          pendingPages.current = null;
          if (pages && pages.length > 0) void deletePages(pages);
        }}
      />
    </div>
  );
}
