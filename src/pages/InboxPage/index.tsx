/**
 * InboxPage — 「订阅」一级页的三种视图（PRD §3.2；订阅页表格化方案 2026-10-07，批 4 订阅源改为筛选）。
 *
 * 范围（全部 / 主题）由全局侧栏的「订阅」子树和本页面包屑切换，都存在 inboxStore 里，本页只按它出内容：
 * 页头面包屑「订阅」或「订阅 › 主题名」+ 刷新，工具条（搜索 / 时间 / 状态 /〔全部页〕主题 / 订阅源 / 重置 + 添加订阅源），
 * 下面的表格看订阅源筛选：
 * - 没筛订阅源：订阅源表格（FeedSourceTable），一行一个源，点源名 = 订阅源筛选只留它；
 * - 筛了订阅源：消息表格（FeedItemTable），筛中的源的消息混排、按天分组，消息浮条。只筛了一个源时，
 *   工具条上跟着它的「已暂停」/「拉取失败」与「管理这个订阅源」⋯（同表格行 ⋯，重命名走小弹窗）。
 *
 * 筛选里不在当前范围的源由 feedTable.scopedFilters 在算的时候剔掉（不写回 store）。勾选只在本页内存里，换范围、改筛选就清掉。
 *
 * 「发现」（`view='manager'`，从精选目录加源）与条目正文（`view='item'`）也在这一屏里，
 * 容器（宽度、面包屑行高）由这里统一给。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import {
  buildSourceRows, feedFilterOptions, feedFolderOf, feedsInScope, groupItemsByDay, itemDays, matchPreset, messageItems,
  readingRange, scopedFilters, toggleGroupSelection, toggleRowSelection, UNFILED_FOLDER_NAME,
} from '@/services/feed/feedTable';
import type { Feed } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { FeedManagerPane } from './FeedManagerPane';
import { FeedItemReaderPane } from './FeedItemReaderPane';
import { AddSourceButton, FeedFilterBar } from './FeedFilterBar';
import { CHIP, FeedSourceTable, FetchFailedChip } from './FeedSourceTable';
import { FeedItemTable } from './FeedItemTable';
import { FeedRowMenu, RenameFeedDialog } from './FeedRowMenu';
import { AddSourceDialog } from './AddSourceDialog';
import { DeleteFeedDialog } from './DeleteFeedDialog';
import { FeedBulkBar, FeedItemBulkBar } from './FeedBulkBar';

/** 页头的「刷新」：ghost，无边框，悬停出浅底 */
const TOOL_BTN = 'h-8 gap-1.5 rounded-md px-2.5 text-[13px] font-normal';

/** 面包屑：前面各段可点（灰字、悬停变深），最后一段是 20px / 700 的页面标题 */
function ScopeCrumbs({ items, title }: {
  items: Array<{ label: string; onClick: () => void }>;
  title: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      {items.map(item => (
        <Fragment key={item.label}>
          <button
            type="button"
            onClick={item.onClick}
            className="shrink-0 rounded-sm text-[13px] text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.label}
          </button>
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/60" />
        </Fragment>
      ))}
      <h1 className="min-w-0 truncate text-xl leading-snug font-bold">{title}</h1>
    </div>
  );
}

function LoadingTable() {
  return (
    <div className="space-y-3 rounded-xl border border-border p-4">
      {[0, 1, 2].map(i => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-5 shrink-0 rounded-sm" />
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3.5 flex-1" />
        </div>
      ))}
    </div>
  );
}

export function InboxPage({ view = 'list', itemId, onOpenItem, onOpenManager, onOpenInbox, onOpenBook, onOpenSavedBook }: {
  /** list = 订阅表格（看 inboxStore 的范围与筛选）；manager = 发现（从精选目录加源）；item = 条目正文。 */
  view?: 'list' | 'manager' | 'item';
  /** view='item' 时要读的那一条。 */
  itemId?: string;
  onOpenItem: (itemId: string) => void;
  /** 进发现页（没有订阅源时的空态用它）。 */
  onOpenManager: () => void;
  /** 回列表视图；给了 feedId 顺带把订阅源筛选换成只看那个源（null = 「全部」）。 */
  onOpenInbox: (feedId?: string | null) => void;
  /** 「已收录到 X」标签：整屏阅读这份资料。 */
  onOpenBook: (bookId: string) => void;
  /** 正文里一划即收之后原地换成资料阅读器。 */
  onOpenSavedBook: (bookId: string) => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const folders = useInboxStore(s => s.folders);
  const items = useInboxStore(s => s.items);
  const loading = useInboxStore(s => s.loading);
  const scope = useInboxStore(s => s.scope);
  const storedFilters = useInboxStore(s => s.filters);
  const sort = useInboxStore(s => s.sort);
  const setScope = useInboxStore(s => s.setScope);
  const setFilters = useInboxStore(s => s.setFilters);
  const resetFilters = useInboxStore(s => s.resetFilters);
  const setSort = useInboxStore(s => s.setSort);
  const refreshNow = useInboxStore(s => s.refreshNow);
  const [addOpen, setAddOpen] = useState(false);
  /** 勾选的订阅源（订阅源表格）或消息（消息表格）；换范围、改筛选就清掉 */
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** Shift 连选的起点：上一次点的那一行 */
  const selectAnchor = useRef<string | null>(null);
  const [unsubscribing, setUnsubscribing] = useState<Feed[]>([]);
  /** 「管理这个订阅源」⋯ 里点了重命名的那个源 */
  const [renaming, setRenaming] = useState<Feed | null>(null);
  const clearSelection = () => { setSelected(new Set()); selectAnchor.current = null; };

  /** 实际生效的筛选：订阅源筛选里剔掉不在当前范围的源 */
  const filters = useMemo(
    () => scopedFilters(feeds, folders, scope, storedFilters),
    [feeds, folders, scope, storedFilters],
  );
  const msgMode = filters.feedIds.length > 0;

  useEffect(() => {
    setSelected(new Set());
    selectAnchor.current = null;
  }, [scope, filters]);

  const manager = view === 'manager';
  const reading = view === 'item' && !!itemId;

  const folderName = (id: string | null) =>
    (id === null ? UNFILED_FOLDER_NAME : folders.find(folder => folder.id === id)?.name ?? UNFILED_FOLDER_NAME);

  // 范围指向的主题被删了就退回「全部」，免得标题和表格对着一个不存在的范围。
  // 列表还没加载出来（空数组）时不算「没了」，别在开机那一下把记着的选择清掉。
  useEffect(() => {
    if (scope.kind === 'folder' && scope.folderId && folders.length && !folders.some(f => f.id === scope.folderId)) {
      setScope({ kind: 'all' });
    }
  }, [scope, folders, setScope]);

  // 翻篇的范围就是刚才那一页的可见顺序（消息表格 = 筛中的源按时间 / 搜索筛过的混排；订阅源表格 = 范围内按时间 / 搜索 / 主题筛过的消息）。
  const readingItem = reading ? items.find(item => item.id === itemId) : undefined;
  const { prevId, nextId } = reading
    ? getAdjacentItemIds(readingRange(feeds, items, scope, storedFilters, folders), itemId!)
    : { prevId: null, nextId: null };

  // 正在读的条目被连带删掉（比如它所属的源被取消订阅）时回到列表，
  // 别让右栏停在一个已不存在的条目上。只在「刚才还在、现在没了」时触发，
  // 避免初始化尚未加载完 items 时误判。
  const hadReadingItem = useRef(false);
  useEffect(() => {
    if (!reading) { hadReadingItem.current = false; return; }
    if (readingItem) { hadReadingItem.current = true; return; }
    if (hadReadingItem.current) { hadReadingItem.current = false; onOpenInbox(); }
  }, [reading, readingItem, onOpenInbox]);

  const rows = useMemo(
    () => (view === 'list' && !msgMode ? buildSourceRows(feeds, items, scope, filters, sort, folders) : []),
    [view, msgMode, feeds, items, scope, filters, sort, folders],
  );
  const dayGroups = useMemo(
    () => (view === 'list' && msgMode ? groupItemsByDay(messageItems(feeds, items, filters.feedIds, filters)) : []),
    [view, msgMode, feeds, items, filters],
  );
  /** 日历上的小蓝点：当前范围（筛了订阅源就是这些源）里有消息的日子（不看时间 / 状态筛选） */
  const days = useMemo(() => {
    if (view !== 'list') return new Set<number>();
    const ids = new Set(msgMode ? filters.feedIds : feedsInScope(feeds, folders, scope).map(feed => feed.id));
    return itemDays(items.filter(item => ids.has(item.feedId)));
  }, [view, msgMode, filters.feedIds, feeds, folders, scope, items]);
  const hasUnfiled = useMemo(() => feeds.some(feed => feedFolderOf(feed, folders) === null), [feeds, folders]);
  const feedGroups = useMemo(
    () => feedFilterOptions(feeds, folders, scope, scope.kind === 'all' ? filters.folderIds : []),
    [feeds, folders, scope, filters.folderIds],
  );

  if (view === 'list') {
    const isAll = scope.kind === 'all';
    const goAll = () => setScope({ kind: 'all' });
    const focusFeed = (feedId: string) => setFilters({ feedIds: [feedId] });
    const refreshButton = (
      <Button variant="ghost" className={TOOL_BTN} disabled={loading} onClick={() => void refreshNow()}>
        <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />刷新
      </Button>
    );

    const now = Date.now();
    const todayEmpty = matchPreset(filters.time, now) === 'today' && filters.status === 'all' && !filters.q.trim();
    const empty = (
      <div className="flex flex-col items-center gap-2.5 border-t border-border/60 px-4 py-14 text-[13px] text-muted-foreground">
        <span>{todayEmpty ? '今天还没有更新' : '没有符合条件的内容'}</span>
        <Button
          variant="outline"
          className="h-8 px-3 text-[13px] font-medium text-foreground"
          onClick={() => (todayEmpty ? setFilters({ time: 'last7' }) : resetFilters())}
        >
          {todayEmpty ? '看最近 7 天' : '重置筛选'}
        </Button>
      </div>
    );
    const toggleIn = (order: string[]) => (id: string, shift: boolean) => {
      // 起点先取出来：更新函数可能晚到渲染时才跑，那时 selectAnchor 已经换成这一行了
      const anchor = selectAnchor.current;
      setSelected(prev => toggleRowSelection(order, prev, id, shift, anchor));
      selectAnchor.current = id;
    };
    const toggleAllIn = (order: string[]) => () => {
      const all = order.length > 0 && order.every(id => selected.has(id));
      setSelected(all ? new Set() : new Set(order));
      selectAnchor.current = null;
    };

    // 只筛了一个源：工具条上跟着它的状态 chip 与「管理这个订阅源」⋯
    const single = filters.feedIds.length === 1 ? feeds.find(feed => feed.id === filters.feedIds[0]) : undefined;
    const singleExtras = single && (
      <>
        {!single.enabled && <span className={CHIP}>已暂停</span>}
        <FetchFailedChip feed={single} />
        <FeedRowMenu
          feed={single}
          folderId={feedFolderOf(single, folders)}
          folders={folders}
          hasUnseen={items.some(item => item.feedId === single.id && item.status === 'unseen')}
          onRename={() => setRenaming(single)}
          onUnsubscribe={() => setUnsubscribing([single])}
          triggerLabel="管理这个订阅源"
          className="w-auto shrink-0"
        />
      </>
    );

    const sourceOrder = rows.map(row => row.feed.id);
    const itemOrder = dayGroups.flatMap(group => group.items.map(item => item.id));
    const selectedFeeds = msgMode ? [] : rows.filter(row => selected.has(row.feed.id)).map(row => row.feed);
    const selectedItems = msgMode ? itemOrder.filter(id => selected.has(id)) : [];

    return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-3.5 px-9 pt-6 pb-10">
            <div data-tauri-drag-region className="flex min-h-9 flex-wrap items-center gap-2">
              <ScopeCrumbs
                items={isAll ? [] : [{ label: '订阅', onClick: goAll }]}
                title={isAll ? '订阅' : folderName(scope.folderId)}
              />
              {refreshButton}
            </div>

            {loading && !feeds.length ? <LoadingTable /> : !feeds.length ? (
              <div className="flex flex-col items-start gap-3 py-6">
                <p className="text-sm text-muted-foreground">还没有订阅源。</p>
                <Button variant="outline" size="sm" onClick={onOpenManager}>
                  <Plus className="text-muted-foreground" />发现更多源
                </Button>
              </div>
            ) : (
              <>
                <FeedFilterBar
                  filters={filters}
                  showTopics={isAll}
                  folders={folders}
                  hasUnfiled={hasUnfiled}
                  feedGroups={feedGroups}
                  itemDays={days}
                  searchPlaceholder="搜索订阅源或消息…"
                  onChange={setFilters}
                  onReset={resetFilters}
                  feedExtras={singleExtras}
                  actions={<AddSourceButton onClick={() => setAddOpen(true)} />}
                />
                {msgMode ? (
                  <FeedItemTable
                    groups={dayGroups}
                    feeds={feeds}
                    selected={selected}
                    onToggleRow={toggleIn(itemOrder)}
                    onToggleGroup={ids => { setSelected(prev => toggleGroupSelection(prev, ids)); selectAnchor.current = null; }}
                    onToggleAll={toggleAllIn(itemOrder)}
                    onFocusFeed={focusFeed}
                    onOpenItem={onOpenItem}
                    onOpenBook={onOpenBook}
                    empty={empty}
                  />
                ) : (
                  <FeedSourceTable
                    key={isAll ? 'all' : `folder:${scope.folderId ?? ''}`}
                    rows={rows}
                    folders={folders}
                    showTopicColumn={isAll}
                    sort={sort}
                    onSort={setSort}
                    selected={selected}
                    onToggleRow={toggleIn(sourceOrder)}
                    onToggleAll={toggleAllIn(sourceOrder)}
                    onUnsubscribe={feed => setUnsubscribing([feed])}
                    onFocusFeed={focusFeed}
                    onOpenItem={onOpenItem}
                    onOpenBook={onOpenBook}
                    empty={empty}
                  />
                )}
              </>
            )}
          </div>
        </div>
        <FeedBulkBar
          feeds={selectedFeeds}
          folders={folders}
          onClear={clearSelection}
          onUnsubscribe={setUnsubscribing}
        />
        <FeedItemBulkBar itemIds={selectedItems} onClear={clearSelection} />
        <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} folderId={isAll ? null : scope.folderId} />
        <DeleteFeedDialog
          feeds={unsubscribing}
          onClose={() => setUnsubscribing([])}
          onDeleted={clearSelection}
        />
        <RenameFeedDialog feed={renaming} onClose={() => setRenaming(null)} />
      </div>
    );
  }

  // 发现与正文两档：顶上那一排（面包屑 + 动作）外层 pt-4、标题行 min-h-9
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background px-4 pt-4 pb-4 lg:px-6 lg:pb-6">
      <div className={cn('mx-auto flex min-h-0 w-full flex-1 flex-col', manager ? 'max-w-[1000px]' : 'max-w-[820px]')}>
        {manager ? (
          <FeedManagerPane onOpenInbox={() => onOpenInbox()} />
        ) : reading ? (
          <FeedItemReaderPane
            key={itemId}
            itemId={itemId!}
            prevId={prevId}
            nextId={nextId}
            onOpenItem={onOpenItem}
            onOpenInbox={onOpenInbox}
            onOpenBook={onOpenBook}
            onOpenSavedBook={onOpenSavedBook}
          />
        ) : null}
      </div>
    </div>
  );
}
