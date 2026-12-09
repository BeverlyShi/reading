/**
 * InboxPage — 「订阅」一级页（PRD §3.2；订阅页动态与管理订阅方案 2026-10-07 批 2–3）。
 *
 * 范围（全部 / 分类）与视图（全部条目 / 管理源）都存在 inboxStore 里，本页只按它出内容。2026-10-22 起侧栏只有「订阅」一项
 * （= 全部范围的全部条目），每日速递挪进了概览，管理源从工具条右侧「管理订阅源」进。分类只有条目视图：范围是分类时不管 feedView 存的是什么都出条目。
 * 全部条目没有面包屑：订阅是侧栏一级项，分类在「来源」筛选里，工具条就是第一行，右边「当前全部已看」「管理订阅源」与刷新。
 * 单源页（2026-11-21）：列表只在看一个源（点了消息下的源名，或「来源」里只勾了一个）时，工具条上面多一行「‹ 源名」，
 * ‹ 清掉来源筛选回全部更新（悬停「返回订阅」），Esc / ⌘[ 同样返回（有勾选时 Esc 先清勾选）；读这个源的原文时面包屑是「订阅 / 源名」，点「订阅」也回全部更新。
 * 管理源只有一个入口（全部条目工具条上的「管理订阅源」），页头是「‹ 管理源」：‹ 回全部条目（悬停「返回订阅」），Esc / ⌘[ 同样返回
 * （有勾选时 Esc 先清勾选）。
 * 全部条目（含分类）是列表 + 标签工作区（FeedItemsWorkspace）：停在列表上时就是原来的列表页（整宽铺开、左边距 24，
 * 没有标签条）；点一条开成原文标签，这时才出整宽页头 + 标签条（与主题页同一种版面），页头 ‹ › 在当前标签里换篇。
 * 管理源整宽铺开、贴左，左边距 24 与资料/主题页一致。
 * - 全部条目：工具条（搜索 / 时间 / 状态 / 来源 / 重置 + 右侧「当前全部已看」「管理订阅源」、刷新；固定在顶上不随列表滚动）
 *   + 阅读时间线（FeedStreamList，按天分段、新 → 旧，feedTable.streamItems，滚到底自动分批追加），消息浮条。按分类看就在「来源」里勾整组。
 *   时间默认「全部」，空态只说一句「这里还没有消息」；筛过才给「重置筛选」。
 *   「当前全部已看」与 Shift 连选按筛选结果的全量算，不管列表眼下画了多少条。
 *   滚过一屏后底部居中出「返回顶部」胶囊（多选浮条出来时上移让开）。从正文返回时列表回到原来的条数与滚动位置。
 * - 管理源（批 3）：工具条（搜索源名 / 分类 / 状态 / 重置 + 右侧「添加订阅源」）+ 订阅源表格（FeedManageTable，
 *   范围内全部源、不看时间与消息状态，feedTable.manageRows；先画 50 行、滚到底再追加，表头吸顶），订阅源浮条（移动到… / 暂停·恢复 / 取消订阅）。
 *   「添加订阅源」打开浮在页面上方的面板（AddSourcePanel：粘贴网址识别 + 精选目录 + OPML），原来的「发现」整页已退役。
 *   点源名 = 回全部条目、只看这个源、时间放到「全部」。筛选与排序是 store 里单独的 manageFilters / manageSort。
 *
 * 条目筛选里不在当前范围的源由 feedTable.scopedFilters 在算的时候剔掉（不写回 store）。勾选只在本页内存里，换范围、换视图、改筛选就清掉。
 *
 * 条目正文整页（`view='item'`，窄屏没有标签时走它）也在这一屏里，容器（宽度、面包屑行高）由这里统一给。上一篇 / 下一篇与条目列表同一顺序与筛选（feedTable.readingRange）。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCheck, Plus, RefreshCw, SlidersHorizontal } from '@/components/ui/icons';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import {
  feedFilterOptions, feedFolderOf, feedsInScope, isDefaultFilters, isDefaultManageFilters, itemDays, manageRows,
  filterFolder, readingRange, scopedFilters, streamItems, unfiledFolderName, type FeedFilters,
} from '@/services/feed/feedTable';
import { unseenFeedIds, useInboxStore } from '@/stores/inboxStore';
import { FeedItemReaderPane } from './FeedItemReaderPane';
import { FeedItemsWorkspace } from './FeedItemsWorkspace';
import { AddSourceButton, FeedFilterBar, ManageFilterBar } from './FeedFilterBar';
import { FeedManageTable } from './FeedManageTable';
import { FeedStreamList } from './FeedStreamList';
import { AddSourcePanel } from './AddSourcePanel';
import { FeedBulkBar, FeedItemBulkBar } from './FeedBulkBar';
import { markItemsSeen, unsubscribeFeeds } from './feedActions';
import { useRowSelection } from './useRowSelection';
import { useBackShortcut } from '@/hooks/useBackShortcut';
import { LoadingVeil } from '@/components/LoadingVeil';

/** 工具条右侧的 ghost 按钮（「当前全部已看」）：无边框，悬停出浅底 */
const TOOL_BTN = 'h-7 gap-1.5 rounded-md px-2.5 text-xs font-normal';

/**
 * 动态列表的「返回顶部」：滚动容器滚过一屏（scrollTop > clientHeight）才出现，回到第一屏内就藏起来。
 * 圆角胶囊里写「返回顶部」，悬浮在列表区域底部居中，多选浮条出来时（lifted）上移让开；点了平滑滚回顶部，已加载的条数不收回。
 */
function BackToTopButton({ scrollRoot, lifted }: { scrollRoot: HTMLElement | null; lifted: boolean }) {
  const { t } = useTranslation('feeds');
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!scrollRoot) return;
    const update = () => setShown(scrollRoot.scrollTop > scrollRoot.clientHeight);
    update();
    scrollRoot.addEventListener('scroll', update, { passive: true });
    return () => scrollRoot.removeEventListener('scroll', update);
  }, [scrollRoot]);
  if (!shown || !scrollRoot) return null;
  return (
    <Button
      variant="outline"
      onClick={() => scrollRoot.scrollTo({ top: 0, behavior: 'smooth' })}
      className={cn(
        'absolute bottom-6 left-1/2 z-20 h-7 -translate-x-1/2 rounded-full px-3.5 text-xs text-muted-foreground shadow-float transition-[translate,background-color,border-color,color,box-shadow] duration-(--motion-micro) ease-(--ease-out) motion-reduce:transition-colors',
        // 浮条 bottom-6、高约 42px：上移到它上面再留一点空（bottom-20 的位置，用 translate 挪，不逐帧改 bottom）
        // 按下时 Button 自带 translate-y-px，抬起状态下要跟着改，不然一按就掉回原位
        lifted && '-translate-y-14 active:not-aria-[haspopup]:-translate-y-[55px]',
      )}
    >
      {t('page.backToTop')}
    </Button>
  );
}

/**
 * 单源页的第一行「‹ 源名」：‹ 回全部更新。挂在列表里（读原文标签时列表卸掉，快捷键跟着撤），
 * Esc / ⌘[ 同样返回，有勾选时 Esc 先清勾选。
 */
function FeedSourceHeader({ active, title, hasSelection, onClearSelection, onBack }: {
  /** 列表藏在原文后面保活时为 false：不接 Esc / ⌘[ */
  active: boolean;
  title: string;
  hasSelection: boolean;
  onClearSelection: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation('feeds');
  useBackShortcut(active ? key => {
    if (key === 'escape' && hasSelection) onClearSelection();
    else onBack();
  } : null);
  return (
    <div data-drag-region="deep" className="flex min-h-9 shrink-0 items-center px-6 pb-2">
      <Breadcrumb className="flex-1" onBack={onBack} backTitle={t('page.backToFeeds')} items={[{ label: title }]} />
    </div>
  );
}

/** 订阅列表首次加载：统一的加载遮罩（原先是三行骨架条） */
function LoadingTable() {
  return (
    <div className="relative min-h-[240px]">
      <LoadingVeil />
    </div>
  );
}

export function InboxPage({ view = 'list', itemId, onOpenItem, onImportUrl, onOpenInbox, onOpenBook, onOpenSavedBook }: {
  /** list = 订阅页（看 inboxStore 的范围、视图与筛选）；item = 条目正文。 */
  view?: 'list' | 'item';
  /** view='item' 时要读的那一条。 */
  itemId?: string;
  onOpenItem: (itemId: string) => void;
  /** 添加订阅源面板里网址没找到订阅源时「导入为资料」：把网址交给资料导入。 */
  onImportUrl?: (url: string) => void;
  /** 回列表视图；给了 feedId 顺带把订阅源筛选换成只看那个源（null = 「全部」）。 */
  onOpenInbox: (feedId?: string | null) => void;
  /** 「已收录到 X」标签：整屏阅读这份资料。 */
  onOpenBook: (bookId: string) => void;
  /** 正文里一划即收之后原地换成资料阅读器。 */
  onOpenSavedBook: (bookId: string) => void;
  /** 保留给调用方的跳页入口（速递已挪进概览，本页暂不用） */
  onOpenPage?: (rel: string) => void;
}) {
  const { t } = useTranslation('feeds');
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
  /**
   * 列表页的滚动容器：动态列表分批加载的观察根、「返回顶部」盯的也是它。
   * 用 state 回调 ref 而不是 ref 对象：子组件的 layout effect 先于这个 div 的 ref 挂上，拿 state 才能在挂上后再跑一轮。
   */
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  /** 勾选的消息（动态）或订阅源（管理订阅）；换范围、换视图、改筛选就清掉 */
  const { selected, clear: clearSelection, toggleIn, toggleAllIn } = useRowSelection();

  // 分类只有条目：范围是分类（含未分类）时管理源退成条目
  const stream = feedView === 'stream' || scope.kind === 'folder';

  /** 条目实际生效的筛选：来源筛选里剔掉不在当前范围的源；不认 folderIds（按分类看就在「来源」里勾整组） */
  const filters = useMemo(() => {
    const own: FeedFilters = storedFilters.folderIds.length ? { ...storedFilters, folderIds: [] } : storedFilters;
    return scopedFilters(feeds, folders, scope, own);
  }, [feeds, folders, scope, storedFilters]);
  /**
   * 列表按「慢半拍」的筛选算：在「来源」等弹层里勾一下，勾选框与按钮徽标先跟着变（上面的 filters），
   * 几千条的重算与上百行的重画放到后台、可被下一次勾选打断——连着勾几个源也不卡，中间那几版直接跳过。
   */
  const listStoredFilters = useDeferredValue(storedFilters);
  const listFilters = useMemo(() => {
    const own: FeedFilters = listStoredFilters.folderIds.length ? { ...listStoredFilters, folderIds: [] } : listStoredFilters;
    return scopedFilters(feeds, folders, scope, own);
  }, [feeds, folders, scope, listStoredFilters]);
  /** 列表还停在上一版筛选：淡一点，告诉用户在更新 */
  const listStale = listStoredFilters !== storedFilters;

  useEffect(() => { clearSelection(); }, [scope, feedView, filters, manageFilters, clearSelection]);

  const reading = view === 'item' && !!itemId;

  const folderName = (id: string | null) =>
    (id === null ? unfiledFolderName() : folders.find(folder => folder.id === id)?.name ?? unfiledFolderName());
  /**
   * 列表这一层叫什么（面包屑第二格，正文页也用它）：分类范围、或全部条目的来源筛选正好是一个分类时叫分类名，
   * 否则按视图叫「全部条目 / 管理源」。
   */
  const listFolder = scope.kind === 'folder' ? scope.folderId
    : feedView === 'stream' ? filterFolder(storedFilters.feedIds, feeds, folders) : undefined;
  /** 单源页：条目列表的来源筛选正好是一个源（点了源名、或「来源」里只勾了它） */
  const focusedFeed = stream && storedFilters.feedIds.length === 1
    ? feeds.find(feed => feed.id === storedFilters.feedIds[0])
    : undefined;
  /** 单源页回全部更新：只清来源筛选，搜索 / 时间 / 状态照旧 */
  const leaveFeed = () => setFilters({ feedIds: [] });
  const listLabel = focusedFeed ? focusedFeed.title
    : listFolder !== undefined ? folderName(listFolder)
      : t(stream ? 'views.stream' : 'views.manage');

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
    () => (view === 'list' && stream ? streamItems(feeds, items, scope, listFilters, folders) : []),
    [view, stream, feeds, items, scope, listFilters, folders],
  );
  /** 条目标签页头 ‹ › 的先后：与列表同序同筛选、不看状态（见 feedTable.readingRange） */
  const readingOrder = useMemo(
    () => (view === 'list' && stream ? readingRange(feeds, items, scope, listStoredFilters, folders).map(item => item.id) : []),
    [view, stream, feeds, items, scope, listStoredFilters, folders],
  );
  /** 动态列表的身份：范围或筛选一变，列表退回第一批、滚回顶部，记着的位置作废 */
  const listKey = useMemo(() => JSON.stringify([scope, listFilters]), [scope, listFilters]);
  const rows = useMemo(
    () => (view === 'list' && !stream ? manageRows(feeds, items, scope, manageFilters, manageSort, folders) : []),
    [view, stream, feeds, items, scope, manageFilters, manageSort, folders],
  );
  /** 管理源表格的身份：筛选或排序一变，分批退回第一批 */
  const manageKey = useMemo(() => JSON.stringify([manageFilters, manageSort]), [manageFilters, manageSort]);

  // 管理源页：Esc / ⌘[ 回全部条目；有勾选时 Esc 先清勾选。添加订阅源面板开着时不接（Esc 归面板）
  const manageActive = view === 'list' && !stream && !addOpen;
  useBackShortcut(manageActive ? key => {
    if (key === 'escape' && selected.size > 0) clearSelection();
    else setFeedView('stream');
  } : null);
  /** 日历上的小蓝点：当前范围（筛了订阅源就是这些源）里有消息的日子（不看时间 / 状态筛选） */
  const days = useMemo(() => {
    if (view !== 'list') return new Set<number>();
    const ids = new Set(listFilters.feedIds.length ? listFilters.feedIds : feedsInScope(feeds, folders, scope).map(feed => feed.id));
    return itemDays(items.filter(item => ids.has(item.feedId)));
  }, [view, listFilters.feedIds, feeds, folders, scope, items]);
  const hasUnfiled = useMemo(() => feeds.some(feed => feedFolderOf(feed, folders) === null), [feeds, folders]);
  const feedGroups = useMemo(() => feedFilterOptions(feeds, folders, scope), [feeds, folders, scope]);
  const unseenFeeds = useMemo(() => unseenFeedIds(items), [items]);

  if (view === 'list') {
    const isAll = scope.kind === 'all';

    const emptyState = (text: string, action: string, onAction: () => void) => (
      <div className="flex flex-col items-center gap-2.5 border-t border-border-soft px-4 py-14 text-xs text-muted-foreground">
        <span>{text}</span>
        <Button variant="outline" className="h-7 px-3 text-xs text-foreground" onClick={onAction}>
          {action}
        </Button>
      </div>
    );

    // 动态：没筛（默认全部时间）还是空就只说一句；筛光了给「重置筛选」
    const streamEmpty = isDefaultFilters(listFilters) ? (
      <div className="border-t border-border-soft px-4 py-14 text-center text-xs text-muted-foreground">{t('page.noItems')}</div>
    ) : emptyState(t('page.noMatchingItems'), t('discover.resetFilters'), resetFilters);
    // 管理订阅：被筛光了给「重置筛选」；没筛也没有（空主题）就只说一句
    const manageEmpty = isDefaultManageFilters(manageFilters) ? (
      <div className="border-t border-border-soft px-4 py-14 text-center text-xs text-muted-foreground">{t('page.noFeeds')}</div>
    ) : emptyState(t('page.noMatchingFeeds'), t('discover.resetFilters'), resetManageFilters);

    const sourceOrder = rows.map(row => row.feed.id);
    const itemOrder = streamList.map(item => item.id);
    const selectedFeeds = stream ? [] : rows.filter(row => selected.has(row.feed.id)).map(row => row.feed);
    const selectedItems = stream ? itemOrder.filter(id => selected.has(id)) : [];
    /**
     * 「当前全部已看」管的是筛选结果里的全部未看（streamList 全量），不是列表眼下已画出来的那一批——
     * 分批只是渲染层的事，按钮的口径跟着筛选走。itemOrder 同理，Shift 连选按全量顺序。
     */
    const visibleUnseen = streamList.filter(item => item.status === 'unseen').map(item => item.id);

    const refreshButton = (
      <Button
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground"
        title={t('page.refresh')}
        aria-label={t('page.refresh')}
        disabled={loading}
        onClick={() => void refreshNow()}
      >
        <RefreshCw className={cn('size-3', loading && 'animate-spin')} />
      </Button>
    );

    /** 动态工具条右侧进管理源（侧栏里不再有这一项） */
    const manageButton = (
      <Button variant="ghost" className={TOOL_BTN} onClick={() => setFeedView('manage')}>
        <SlidersHorizontal className="size-3" />{t('page.manageFeeds')}
      </Button>
    );

    /** 添加订阅源面板：管理源工具条与「还没有订阅源」的空态都开它；「去看看」回动态只看这个源 */
    const addPanel = (
      <AddSourcePanel
        open={addOpen}
        onOpenChange={setAddOpen}
        onFocusFeed={feedId => setFeedView('stream', { feedIds: [feedId], time: 'all' })}
        onImportUrl={onImportUrl}
      />
    );

    // 全部条目（含侧栏点分类）：列表 + 标签工作区，点一条开成原文标签（与主题页同一种版面），页头由工作区画
    if (stream) {
      return (
        <FeedItemsWorkspace
          listLabel={listLabel}
          onRootClick={focusedFeed ? leaveFeed : undefined}
          order={readingOrder}
          actions={refreshButton}
          onOpenItemPage={onOpenItem}
          onOpenBook={onOpenBook}
          onOpenSavedBook={onOpenSavedBook}
          list={(openItem, visible) => (
            <>
              {/* 顶部留白单独成一条拖拽区：整宽可拖窗口。工具条中线对齐红绿灯（32），28 高的带框控件框顶留 18 */}
              <div data-drag-region="deep" className="h-3.5 shrink-0" />
              {/* 订阅是侧栏一级项、分类在「来源」筛选里，页头不再有面包屑：工具条就是第一行，不随列表滚动 */}
              <h1 className="sr-only">{t('nav.feeds')}</h1>
              {loading && !feeds.length ? (
                <div className="px-6 pt-1.5"><LoadingTable /></div>
              ) : !feeds.length ? (
                <div className="flex flex-col items-start gap-3 px-6 pb-6">
                  <div data-drag-region="deep" className="flex min-h-9 w-full items-center justify-end gap-1">{manageButton}{refreshButton}</div>
                  <p className="text-ui text-muted-foreground">{t('page.noFeedsYet')}</p>
                  <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
                    <Plus className="size-3 text-muted-foreground" />{t('filter.addFeed')}
                  </Button>
                </div>
              ) : (
                <>
                  {focusedFeed && (
                    <FeedSourceHeader
                      active={visible}
                      title={focusedFeed.title}
                      hasSelection={selected.size > 0}
                      onClearSelection={clearSelection}
                      onBack={leaveFeed}
                    />
                  )}
                  <div data-drag-region="deep" className="flex min-h-9 shrink-0 items-center px-6 pb-px">
                    <FeedFilterBar
                      filters={filters}
                      groupedFeeds={isAll}
                      feedGroups={feedGroups}
                      unseenFeeds={unseenFeeds}
                      itemDays={days}
                      searchPlaceholder={t('page.searchItems')}
                      onChange={setFilters}
                      onReset={resetFilters}
                      actions={(
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="ghost"
                            className={TOOL_BTN}
                            disabled={!visibleUnseen.length}
                            onClick={() => void markItemsSeen(visibleUnseen)}
                          >
                            <CheckCheck className="size-3" />{t('page.markAllSeen')}
                          </Button>
                          {manageButton}
                          {refreshButton}
                        </div>
                      )}
                    />
                  </div>
                  <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-y-auto">
                    <div className={cn('w-full px-6 pt-3.5 pb-10 transition-opacity', listStale && 'opacity-60')}>
                      <FeedStreamList
                        items={streamList}
                        feeds={feeds}
                        selected={selected}
                        scrollRoot={scrollRoot}
                        listKey={listKey}
                        onToggleRow={toggleIn(itemOrder)}
                        onFocusFeed={feedId => setFilters({ feedIds: [feedId] })}
                        onOpenItem={openItem}
                        onOpenBook={onOpenBook}
                        empty={streamEmpty}
                      />
                    </div>
                  </div>
                </>
              )}
              <FeedItemBulkBar itemIds={selectedItems} onClear={clearSelection} />
              {feeds.length > 0 && <BackToTopButton scrollRoot={scrollRoot} lifted={selectedItems.length > 0} />}
              {addPanel}
            </>
          )}
        />
      );
    }

    // 管理源：滚动容器两个方向都能滚——窗口窄过表格最小宽度时整页横向滚，表头的吸顶才认这一个滚动容器
    return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-auto">
          {/* 顶部留白单独成一条拖拽区：整宽可拖窗口 */}
          <div data-drag-region="deep" className="h-3.5" />
          <div className="flex w-full flex-col gap-3.5 px-6 pb-10">
            <div data-drag-region="deep" className="flex min-h-9 flex-wrap items-center gap-2">
              <Breadcrumb
                className="flex-1"
                onBack={() => setFeedView('stream')}
                backTitle={t('page.backToFeeds')}
                items={[{ label: listLabel }]}
              />
              {refreshButton}
            </div>

            {loading && !feeds.length ? <LoadingTable /> : !feeds.length ? (
              <div className="flex flex-col items-start gap-3 py-6">
                <p className="text-ui text-muted-foreground">{t('page.noFeedsYet')}</p>
                <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
                  <Plus className="size-3 text-muted-foreground" />{t('filter.addFeed')}
                </Button>
              </div>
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
                  scrollRoot={scrollRoot}
                  listKey={manageKey}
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
        {addPanel}
      </div>
    );
  }

  // 正文整页（窄屏 / 条目视图）：与资料阅读器同一种版面——整栏铺白，页头与文档头由正文面板自己画
  if (reading) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <FeedItemReaderPane
          key={itemId}
          itemId={itemId!}
          listLabel={listLabel}
          prevId={prevId}
          nextId={nextId}
          onOpenItem={onOpenItem}
          onOpenInbox={onOpenInbox}
          onOpenBook={onOpenBook}
          onOpenSavedBook={onOpenSavedBook}
        />
      </div>
    );
  }

  // 条目视图却没给 itemId：空着，等外层换页
  return <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background" />;
}
