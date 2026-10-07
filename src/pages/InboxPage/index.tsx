/**
 * InboxPage — 「订阅」一级页（PRD §3.2；订阅页动态与管理订阅方案 2026-10-07 批 2–3）。
 *
 * 范围（全部 / 主题）由全局侧栏的「订阅」子树和本页面包屑切换，视图（动态 / 管理订阅）由页头右侧的分段切换，
 * 都存在 inboxStore 里，本页只按它出内容；范围对两个视图都生效。页头：面包屑「订阅 / 概览」或「订阅 / 主题名」
 * （共用 Breadcrumb）+ 仅图标的刷新 +「动态 | 管理订阅」，随内容同宽（动态 800px、管理订阅 1120px）。
 * - 动态：工具条（搜索 / 时间 / 状态 / 订阅源 / 重置 + 右侧「当前全部已看」）+ 阅读列表（FeedStreamList，
 *   一行一条、新 → 旧，feedTable.streamItems），消息浮条。不要主题筛选——侧栏管范围。
 * - 管理订阅（批 3）：工具条（搜索源名 /（概览）主题 / 状态 / 重置 + 右侧「添加订阅源」）+ 订阅源表格（FeedManageTable，
 *   范围内全部源、不看时间与消息状态，feedTable.manageRows），订阅源浮条（移动到… / 暂停·恢复 / 取消订阅）。
 *   点源名 = 回动态、只看这个源、时间放到「全部」。筛选与排序是 store 里单独的 manageFilters / manageSort。
 *
 * 动态筛选里不在当前范围的源由 feedTable.scopedFilters 在算的时候剔掉（不写回 store）。勾选只在本页内存里，换范围、换视图、改筛选就清掉。
 *
 * 「发现」（`view='manager'`，从精选目录加源）与条目正文（`view='item'`）也在这一屏里，
 * 容器（宽度、面包屑行高）由这里统一给。正文页的上一篇 / 下一篇与动态列表同一顺序与筛选（feedTable.readingRange）。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlignLeft, CheckCheck, Plus, RefreshCw, Rss } from 'lucide-react';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import {
  feedFilterOptions, feedFolderOf, feedsInScope, isDefaultFilters, isDefaultManageFilters, itemDays, manageRows,
  readingRange, scopedFilters, streamItems, UNFILED_FOLDER_NAME, type FeedFilters,
} from '@/services/feed/feedTable';
import { useInboxStore, type FeedView } from '@/stores/inboxStore';
import { FeedManagerPane } from './FeedManagerPane';
import { FeedItemReaderPane } from './FeedItemReaderPane';
import { AddSourceButton, FeedFilterBar, ManageFilterBar } from './FeedFilterBar';
import { FeedManageTable } from './FeedManageTable';
import { FeedStreamList } from './FeedStreamList';
import { AddSourceDialog } from './AddSourceDialog';
import { FeedBulkBar, FeedItemBulkBar } from './FeedBulkBar';
import { markItemsSeen, unsubscribeFeeds } from './feedActions';
import { useRowSelection } from './useRowSelection';

/** 工具条右侧的 ghost 按钮（「当前全部已看」）：无边框，悬停出浅底 */
const TOOL_BTN = 'h-8 gap-1.5 rounded-md px-2.5 text-[13px] font-normal';

/** 页头「动态 | 管理订阅」分段切换（灰底胶囊，选中白底） */
const VIEW_TABS: Array<{ view: FeedView; label: string; icon: typeof Rss }> = [
  { view: 'stream', label: '动态', icon: AlignLeft },
  { view: 'manage', label: '管理订阅', icon: Rss },
];

function ViewTabs({ value, onChange }: { value: FeedView; onChange: (view: FeedView) => void }) {
  return (
    <div role="tablist" aria-label="订阅视图" className="inline-flex shrink-0 gap-0.5 rounded-[9px] bg-muted p-[3px]">
      {VIEW_TABS.map(({ view, label, icon: Icon }) => {
        const on = view === value;
        return (
          <button
            key={view}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(view)}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-[7px] px-3.5 text-[13px] font-medium outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring',
              on
                ? 'bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08),0_0_0_1px_rgba(0,0,0,.03)]'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-3.5" />{label}
          </button>
        );
      })}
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
  /** list = 订阅页（看 inboxStore 的范围、视图与筛选）；manager = 发现（从精选目录加源）；item = 条目正文。 */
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
  const feedView = useInboxStore(s => s.feedView);
  const storedFilters = useInboxStore(s => s.filters);
  const manageFilters = useInboxStore(s => s.manageFilters);
  const manageSort = useInboxStore(s => s.manageSort);
  const setScope = useInboxStore(s => s.setScope);
  const setFeedView = useInboxStore(s => s.setFeedView);
  const setFilters = useInboxStore(s => s.setFilters);
  const resetFilters = useInboxStore(s => s.resetFilters);
  const setManageFilters = useInboxStore(s => s.setManageFilters);
  const resetManageFilters = useInboxStore(s => s.resetManageFilters);
  const setManageSort = useInboxStore(s => s.setManageSort);
  const refreshNow = useInboxStore(s => s.refreshNow);
  const [addOpen, setAddOpen] = useState(false);
  /** 勾选的消息（动态）或订阅源（管理订阅）；换范围、换视图、改筛选就清掉 */
  const { selected, clear: clearSelection, toggleIn, toggleAllIn } = useRowSelection();

  const stream = feedView === 'stream';

  /** 动态实际生效的筛选：订阅源筛选里剔掉不在当前范围的源；不认主题筛选（侧栏管范围） */
  const filters = useMemo(() => {
    const own: FeedFilters = storedFilters.folderIds.length ? { ...storedFilters, folderIds: [] } : storedFilters;
    return scopedFilters(feeds, folders, scope, own);
  }, [feeds, folders, scope, storedFilters]);

  useEffect(() => { clearSelection(); }, [scope, feedView, filters, manageFilters, clearSelection]);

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

  // 翻篇的范围与动态列表同一顺序、同一套筛选（不看状态筛选，见 feedTable.readingRange）。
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

  const streamList = useMemo(
    () => (view === 'list' && stream ? streamItems(feeds, items, scope, filters, folders) : []),
    [view, stream, feeds, items, scope, filters, folders],
  );
  const rows = useMemo(
    () => (view === 'list' && !stream ? manageRows(feeds, items, scope, manageFilters, manageSort, folders) : []),
    [view, stream, feeds, items, scope, manageFilters, manageSort, folders],
  );
  /** 日历上的小蓝点：当前范围（筛了订阅源就是这些源）里有消息的日子（不看时间 / 状态筛选） */
  const days = useMemo(() => {
    if (view !== 'list') return new Set<number>();
    const ids = new Set(filters.feedIds.length ? filters.feedIds : feedsInScope(feeds, folders, scope).map(feed => feed.id));
    return itemDays(items.filter(item => ids.has(item.feedId)));
  }, [view, filters.feedIds, feeds, folders, scope, items]);
  const hasUnfiled = useMemo(() => feeds.some(feed => feedFolderOf(feed, folders) === null), [feeds, folders]);
  const feedGroups = useMemo(() => feedFilterOptions(feeds, folders, scope), [feeds, folders, scope]);

  if (view === 'list') {
    const isAll = scope.kind === 'all';
    const goAll = () => setScope({ kind: 'all' });

    const now = Date.now();
    const emptyState = (text: string, action: string, onAction: () => void) => (
      <div className="flex flex-col items-center gap-2.5 border-t border-border/60 px-4 py-14 text-[13px] text-muted-foreground">
        <span>{text}</span>
        <Button variant="outline" className="h-8 px-3 text-[13px] font-medium text-foreground" onClick={onAction}>
          {action}
        </Button>
      </div>
    );
    const widen = () => setFilters({ time: 'last7' });

    // 动态：今天且没有别的筛选才说「今天还没有新消息」
    const streamEmpty = isDefaultFilters(filters, now)
      ? emptyState('今天还没有新消息', '看最近 7 天', widen)
      : emptyState('没有符合条件的消息', '重置筛选', resetFilters);
    // 管理订阅：被筛光了给「重置筛选」；没筛也没有（空主题）就只说一句
    const manageEmpty = isDefaultManageFilters(manageFilters) ? (
      <div className="border-t border-border/60 px-4 py-14 text-center text-[13px] text-muted-foreground">这里还没有订阅源</div>
    ) : emptyState('没有符合条件的订阅源', '重置筛选', resetManageFilters);

    const sourceOrder = rows.map(row => row.feed.id);
    const itemOrder = streamList.map(item => item.id);
    const selectedFeeds = stream ? [] : rows.filter(row => selected.has(row.feed.id)).map(row => row.feed);
    const selectedItems = stream ? itemOrder.filter(id => selected.has(id)) : [];
    /** 「当前全部已看」只管列表里看得见的未看 */
    const visibleUnseen = streamList.filter(item => item.status === 'unseen').map(item => item.id);

    return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className={cn('mx-auto flex w-full flex-col gap-3.5 px-9 pt-6 pb-10', stream ? 'max-w-[800px]' : 'max-w-[1120px]')}>
            <div data-tauri-drag-region className="flex min-h-9 flex-wrap items-center gap-2">
              <Breadcrumb
                className="flex-1"
                items={[
                  { label: '订阅', onClick: isAll ? undefined : goAll },
                  { label: isAll ? '概览' : folderName(scope.folderId) },
                ]}
              />
              <Button
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground"
                title="刷新"
                aria-label="刷新"
                disabled={loading}
                onClick={() => void refreshNow()}
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </Button>
              <ViewTabs value={feedView} onChange={next => setFeedView(next)} />
            </div>

            {loading && !feeds.length ? <LoadingTable /> : !feeds.length ? (
              <div className="flex flex-col items-start gap-3 py-6">
                <p className="text-sm text-muted-foreground">还没有订阅源。</p>
                <Button variant="outline" size="sm" onClick={onOpenManager}>
                  <Plus className="text-muted-foreground" />发现更多源
                </Button>
              </div>
            ) : stream ? (
              <>
                <FeedFilterBar
                  filters={filters}
                  groupedFeeds={isAll}
                  feedGroups={feedGroups}
                  itemDays={days}
                  searchPlaceholder="搜索标题、摘要或订阅源…"
                  onChange={setFilters}
                  onReset={resetFilters}
                  actions={(
                    <Button
                      variant="ghost"
                      className={TOOL_BTN}
                      disabled={!visibleUnseen.length}
                      onClick={() => void markItemsSeen(visibleUnseen)}
                    >
                      <CheckCheck className="size-3.5" />当前全部已看
                    </Button>
                  )}
                />
                <FeedStreamList
                  items={streamList}
                  feeds={feeds}
                  folders={folders}
                  showTopic={isAll}
                  selected={selected}
                  onToggleRow={toggleIn(itemOrder)}
                  onFocusFeed={feedId => setFilters({ feedIds: [feedId] })}
                  onOpenItem={onOpenItem}
                  onOpenBook={onOpenBook}
                  empty={streamEmpty}
                />
              </>
            ) : (
              <>
                <ManageFilterBar
                  filters={manageFilters}
                  showTopics={isAll}
                  folders={folders}
                  hasUnfiled={hasUnfiled}
                  onChange={setManageFilters}
                  onReset={resetManageFilters}
                  actions={<AddSourceButton onClick={() => setAddOpen(true)} />}
                />
                <FeedManageTable
                  rows={rows}
                  folders={folders}
                  sort={manageSort}
                  onSort={setManageSort}
                  selected={selected}
                  onToggleRow={toggleIn(sourceOrder)}
                  onToggleAll={toggleAllIn(sourceOrder)}
                  onUnsubscribe={feed => unsubscribeFeeds([feed])}
                  onFocusFeed={feedId => setFeedView('stream', { feedIds: [feedId], time: 'all' })}
                  empty={manageEmpty}
                />
              </>
            )}
          </div>
        </div>
        <FeedBulkBar
          feeds={selectedFeeds}
          folders={folders}
          onClear={clearSelection}
          onUnsubscribe={targets => { clearSelection(); unsubscribeFeeds(targets); }}
        />
        <FeedItemBulkBar itemIds={selectedItems} onClear={clearSelection} />
        <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} folderId={isAll ? null : scope.folderId} />
      </div>
    );
  }

  // 发现与正文两档：顶上那一排（面包屑 + 动作）外层 pt-4、标题行 min-h-9。
  // 发现页是五列的表，宽度与订阅表格页一致；relative 给它的底部浮条定位。
  return (
    <div className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background px-4 pt-4 pb-4 lg:px-6 lg:pb-6', manager && 'relative')}>
      <div className={cn('mx-auto flex min-h-0 w-full flex-1 flex-col', manager ? 'max-w-[1120px]' : 'max-w-[820px]')}>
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
