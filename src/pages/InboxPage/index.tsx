/**
 * InboxPage — 「订阅」一级页（PRD §3.2；订阅页动态与管理订阅方案 2026-10-07 批 2–3）。
 *
 * 范围（全部 / 分类）与视图（每日速递 / 全部条目 / 管理源）都由全局侧栏的「订阅」子树切换（页头不再有视图切换），
 * 都存在 inboxStore 里，本页只按它出内容。分类只有条目视图：范围是分类时不管 feedView 存的是什么都出条目。
 * 全部条目没有面包屑：订阅是侧栏一级项，分类在「来源」筛选里，工具条就是第一行，右边「当前全部已看」「管理订阅源」与刷新。
 * 管理源页头是面包屑「订阅 / 管理源」，点「订阅」回全部条目。
 * 全部条目（含分类）是列表 + 标签工作区（FeedItemsWorkspace）：停在列表上时就是原来的列表页（整宽铺开、左边距 24，
 * 没有标签条）；点一条开成原文标签，这时才出整宽页头 + 标签条（与主题页同一种版面），页头 ‹ › 在当前标签里换篇。
 * 管理源（与发现页）整宽铺开、贴左，左边距 24 与资料/主题页一致。
 * - 动态：工具条（搜索 / 时间 / 状态 / 订阅源 / 重置 + 右侧「当前全部已看」）+ 阅读列表（FeedStreamList，
 *   一行一条、新 → 旧，feedTable.streamItems，滚到底自动分批追加），消息浮条。不要主题筛选——侧栏管范围。
 *   时间默认「全部」，空态只说一句「这里还没有消息」；筛过才给「重置筛选」。
 *   「当前全部已看」与 Shift 连选按筛选结果的全量算，不管列表眼下画了多少条。
 *   滚过一屏后底部居中出「返回顶部」胶囊（多选浮条出来时上移让开）。从正文返回时列表回到原来的条数与滚动位置。
 * - 管理源（批 3）：工具条（搜索源名 / 分类 / 状态 / 重置 + 右侧「发现更多源」「添加订阅源」）+ 订阅源表格（FeedManageTable，
 *   范围内全部源、不看时间与消息状态，feedTable.manageRows），订阅源浮条（移动到… / 暂停·恢复 / 取消订阅）。
 *   点源名 = 回动态、只看这个源、时间放到「全部」。筛选与排序是 store 里单独的 manageFilters / manageSort。
 *
 * 动态筛选里不在当前范围的源由 feedTable.scopedFilters 在算的时候剔掉（不写回 store）。勾选只在本页内存里，换范围、换视图、改筛选就清掉。
 *
 * 「发现」（`view='manager'`，从精选目录加源）与条目正文整页（`view='item'`，窄屏没有标签时走它）也在这一屏里，
 * 容器（宽度、面包屑行高）由这里统一给。上一篇 / 下一篇与动态列表同一顺序与筛选（feedTable.readingRange）。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlarmClock, CheckCheck, Compass, Maximize2, Plus, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import {
  feedFilterOptions, feedFolderOf, feedsInScope, isDefaultFilters, isDefaultManageFilters, itemDays, manageRows,
  filterFolder, readingRange, scopedFilters, streamItems, unfiledFolderName, type FeedFilters,
} from '@/services/feed/feedTable';
import { unseenFeedIds, useInboxStore } from '@/stores/inboxStore';
import { useWikiStore } from '@/stores/wikiStore';
import { dateStart } from '@/services/digest/digestFile';
import { DigestWorkspace, type DigestFocus } from './DigestWorkspace';
import { DigestCalendar, type DigestCalendarState } from './DigestCalendar';
import { DigestOnboardingDialog } from './DigestOnboardingDialog';
import { FeedManagerPane } from './FeedManagerPane';
import { FeedItemReaderPane } from './FeedItemReaderPane';
import { FeedItemsWorkspace } from './FeedItemsWorkspace';
import { AddSourceButton, FeedFilterBar, ManageFilterBar } from './FeedFilterBar';
import { FeedManageTable } from './FeedManageTable';
import { FeedStreamList } from './FeedStreamList';
import { AddSourceDialog } from './AddSourceDialog';
import { FeedBulkBar, FeedItemBulkBar } from './FeedBulkBar';
import { markItemsSeen, unsubscribeFeeds } from './feedActions';
import { useRowSelection } from './useRowSelection';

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
        'absolute left-1/2 z-20 h-7 -translate-x-1/2 rounded-full px-3.5 text-xs text-muted-foreground shadow-[0_12px_32px_rgba(0,0,0,.14)] transition-[bottom]',
        // 浮条 bottom-6、高约 42px：上移到它上面再留一点空
        lifted ? 'bottom-20' : 'bottom-6',
      )}
    >
      {t('page.backToTop')}
    </Button>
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

export function InboxPage({ view = 'list', itemId, onOpenItem, onOpenManager, onOpenInbox, onOpenBook, onOpenSavedBook, onOpenPage }: {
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
  /** 速递正文里的 wiki 链接（研究主题、主题总结） */
  onOpenPage: (rel: string) => void;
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
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  // 速递标签的专注态：页头面包屑接「/ 标题 ⤢ Esc 退出」（DigestWorkspace 报上来）
  const [digestFocus, setDigestFocus] = useState<DigestFocus | null>(null);
  // 速递工作区报上来的日历状态：页头的日历图标按它画（往期速递）
  const [digestCalendar, setDigestCalendar] = useState<DigestCalendarState | null>(null);
  const wikiRoot = useWikiStore(s => s.root);
  /**
   * 列表页的滚动容器：动态列表分批加载的观察根、「返回顶部」盯的也是它。
   * 用 state 回调 ref 而不是 ref 对象：子组件的 layout effect 先于这个 div 的 ref 挂上，拿 state 才能在挂上后再跑一轮。
   */
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  /** 勾选的消息（动态）或订阅源（管理订阅）；换范围、换视图、改筛选就清掉 */
  const { selected, clear: clearSelection, toggleIn, toggleAllIn } = useRowSelection();

  // 分类只有条目：范围是分类（含未分类）时速递、管理源都退成条目（侧栏点分类本来就切到条目，这里兜底）
  const digestView = feedView === 'digest' && scope.kind === 'all';
  const stream = !digestView && (feedView === 'stream' || scope.kind === 'folder');
  /** 速递末尾「在条目里看这一天」：切到条目并带这一天的时间筛选 */
  const showItemsOfDay = (date: string) => {
    const day = dateStart(date);
    setFeedView('stream', { time: { from: day, to: day } });
  };

  /** 动态实际生效的筛选：订阅源筛选里剔掉不在当前范围的源；不认主题筛选（侧栏管范围） */
  const filters = useMemo(() => {
    const own: FeedFilters = storedFilters.folderIds.length ? { ...storedFilters, folderIds: [] } : storedFilters;
    return scopedFilters(feeds, folders, scope, own);
  }, [feeds, folders, scope, storedFilters]);

  useEffect(() => { clearSelection(); }, [scope, feedView, filters, manageFilters, clearSelection]);

  const manager = view === 'manager';
  const reading = view === 'item' && !!itemId;

  const folderName = (id: string | null) =>
    (id === null ? unfiledFolderName() : folders.find(folder => folder.id === id)?.name ?? unfiledFolderName());
  /**
   * 列表这一层叫什么（面包屑第二格，正文页也用它）：分类范围、或全部条目的订阅源筛选正好是一个分类时叫分类名
   * （侧栏点分类就是这么开的），否则按视图叫「每日速递 / 全部条目 / 管理源」。
   */
  const listFolder = scope.kind === 'folder' ? scope.folderId
    : feedView === 'stream' ? filterFolder(storedFilters.feedIds, feeds, folders) : undefined;
  const listLabel = listFolder !== undefined ? folderName(listFolder)
    : t(digestView ? 'views.digest' : stream ? 'views.stream' : 'views.manage');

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
  /** 条目标签页头 ‹ › 的先后：与列表同序同筛选、不看状态（见 feedTable.readingRange） */
  const readingOrder = useMemo(
    () => (view === 'list' && stream ? readingRange(feeds, items, scope, storedFilters, folders).map(item => item.id) : []),
    [view, stream, feeds, items, scope, storedFilters, folders],
  );
  /** 动态列表的身份：范围或筛选一变，列表退回第一批、滚回顶部，记着的位置作废 */
  const listKey = useMemo(() => JSON.stringify([scope, filters]), [scope, filters]);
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
  const unseenFeeds = useMemo(() => unseenFeedIds(items), [items]);

  if (view === 'list') {
    const isAll = scope.kind === 'all';

    // 动态 = 标签栏 + 信息速递：整宽铺开（与主题工作区同一种版面），页头只留一行
    if (digestView) {
      return (
        <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
          <div data-tauri-drag-region="deep" className="h-1.5 shrink-0" />
          <div data-tauri-drag-region="deep" className="flex min-h-9 shrink-0 items-center gap-2 px-6 pb-2">
            <Breadcrumb
              className="flex-1"
              items={digestFocus
                ? [{ label: t('nav.feeds'), onClick: digestFocus.onExit }, { label: t('views.digest'), onClick: digestFocus.onExit }, { label: digestFocus.title }]
                : [{ label: t('nav.feeds') }, { label: t('views.digest') }]}
              suffix={digestFocus ? (
                <>
                  <button
                    type="button"
                    aria-label={t('page.exitFocus')}
                    aria-pressed="true"
                    title={t('page.exitFocusTitle')}
                    onClick={digestFocus.onExit}
                    className="ml-1 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground transition-colors hover:bg-foreground/10"
                  >
                    <Maximize2 className="size-3" />
                  </button>
                  <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground/70">{t('page.escToExit')}</span>
                </>
              ) : undefined}
            />
            {digestCalendar && <DigestCalendar {...digestCalendar} />}
            {/* 速递生成方式的常驻入口：生成过之后空状态的「开启」就不在了，引导（复制任务说明）还要能找到 */}
            <Button
              variant="ghost"
              className="h-7 gap-1.5 px-2 text-xs text-foreground/70"
              onClick={() => setOnboardingOpen(true)}
            >
              <AlarmClock className="size-3" />{t('page.schedule')}
            </Button>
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
          </div>
          {wikiRoot ? (
            <DigestWorkspace
              root={wikiRoot}
              onOpenPage={onOpenPage}
              onOpenItemPage={onOpenItem}
              onOpenBook={onOpenBook}
              onOpenSavedBook={onOpenSavedBook}
              onStart={() => setOnboardingOpen(true)}
              onShowItems={showItemsOfDay}
              onFocusChange={setDigestFocus}
              onCalendarChange={setDigestCalendar}
            />
          ) : (
            <p className="border-t border-border/60 px-6 py-14 text-center text-xs text-muted-foreground">
              {t('page.needWikiRoot')}
            </p>
          )}
          <DigestOnboardingDialog open={onboardingOpen} onOpenChange={setOnboardingOpen} />
        </div>
      );
    }

    const emptyState = (text: string, action: string, onAction: () => void) => (
      <div className="flex flex-col items-center gap-2.5 border-t border-border/60 px-4 py-14 text-xs text-muted-foreground">
        <span>{text}</span>
        <Button variant="outline" className="h-7 px-3 text-xs text-foreground" onClick={onAction}>
          {action}
        </Button>
      </div>
    );

    // 动态：没筛（默认全部时间）还是空就只说一句；筛光了给「重置筛选」
    const streamEmpty = isDefaultFilters(filters) ? (
      <div className="border-t border-border/60 px-4 py-14 text-center text-xs text-muted-foreground">{t('page.noItems')}</div>
    ) : emptyState(t('page.noMatchingItems'), t('discover.resetFilters'), resetFilters);
    // 管理订阅：被筛光了给「重置筛选」；没筛也没有（空主题）就只说一句
    const manageEmpty = isDefaultManageFilters(manageFilters) ? (
      <div className="border-t border-border/60 px-4 py-14 text-center text-xs text-muted-foreground">{t('page.noFeeds')}</div>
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

    // 全部条目（含侧栏点分类）：列表 + 标签工作区，点一条开成原文标签（与主题页同一种版面），页头由工作区画
    if (stream) {
      return (
        <FeedItemsWorkspace
          listLabel={listLabel}
          order={readingOrder}
          actions={refreshButton}
          onOpenItemPage={onOpenItem}
          onOpenBook={onOpenBook}
          onOpenSavedBook={onOpenSavedBook}
          list={openItem => (
            <>
              <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-y-auto">
                {/* 顶部留白单独成一条拖拽区：整宽可拖窗口 */}
                <div data-tauri-drag-region="deep" className="h-1.5" />
                <div className="flex w-full flex-col gap-3.5 px-6 pb-10">
                  {/* 订阅是侧栏一级项、分类在「来源」筛选里，页头不再有面包屑：工具条就是第一行（中线对齐红绿灯） */}
                  <h1 className="sr-only">{t('nav.feeds')}</h1>
                  {loading && !feeds.length ? <LoadingTable /> : !feeds.length ? (
                    <div className="flex flex-col items-start gap-3 py-6">
                      <div data-tauri-drag-region="deep" className="flex min-h-9 w-full items-center justify-end gap-1">{manageButton}{refreshButton}</div>
                      <p className="text-[13px] text-muted-foreground">{t('page.noFeedsYet')}</p>
                      <Button variant="outline" size="sm" onClick={onOpenManager}>
                        <Plus className="text-muted-foreground" />{t('page.discoverMore')}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div data-tauri-drag-region="deep" className="flex min-h-9 items-center">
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
                      <FeedStreamList
                        items={streamList}
                        feeds={feeds}
                        folders={folders}
                        showTopic={isAll}
                        selected={selected}
                        scrollRoot={scrollRoot}
                        listKey={listKey}
                        onToggleRow={toggleIn(itemOrder)}
                        onFocusFeed={feedId => setFilters({ feedIds: [feedId] })}
                        onOpenItem={openItem}
                        onOpenBook={onOpenBook}
                        empty={streamEmpty}
                      />
                    </>
                  )}
                </div>
              </div>
              <FeedItemBulkBar itemIds={selectedItems} onClear={clearSelection} />
              {feeds.length > 0 && <BackToTopButton scrollRoot={scrollRoot} lifted={selectedItems.length > 0} />}
            </>
          )}
        />
      );
    }

    return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-y-auto">
          {/* 顶部留白单独成一条拖拽区：整宽可拖窗口 */}
          <div data-tauri-drag-region="deep" className="h-1.5" />
          <div className="flex w-full flex-col gap-3.5 px-6 pb-10">
            <div data-tauri-drag-region="deep" className="flex min-h-9 flex-wrap items-center gap-2">
              <Breadcrumb
                className="flex-1"
                items={[{ label: t('nav.feeds'), onClick: () => setFeedView('stream') }, { label: listLabel }]}
              />
              {refreshButton}
            </div>

            {loading && !feeds.length ? <LoadingTable /> : !feeds.length ? (
              <div className="flex flex-col items-start gap-3 py-6">
                <p className="text-[13px] text-muted-foreground">{t('page.noFeedsYet')}</p>
                <Button variant="outline" size="sm" onClick={onOpenManager}>
                  <Plus className="text-muted-foreground" />{t('page.discoverMore')}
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
                  actions={(
                    <>
                      <Button variant="outline" onClick={onOpenManager} className="h-7 gap-1.5 px-3 text-xs">
                        <Compass className="size-3" />{t('page.discoverMore')}
                      </Button>
                      <AddSourceButton onClick={() => setAddOpen(true)} />
                    </>
                  )}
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
        {/* 管理源只在「全部」范围（分类只有条目）：新加的源不落分类 */}
        <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} folderId={null} />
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

  // 发现页：顶上那一排（面包屑 + 动作）上面 6px 留白、标题行 min-h-9。
  // 五列的表整宽铺开、贴左（左边距 24 与资料/主题页一致）；relative 给它的底部浮条定位。
  return (
    <div className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background px-6 pb-6', manager && 'relative')}>
      {/* 顶部留白单独成一条拖拽区 */}
      <div data-tauri-drag-region="deep" className="h-1.5 shrink-0" />
      <div className="flex min-h-0 w-full flex-1 flex-col">
        {manager ? <FeedManagerPane onOpenInbox={() => onOpenInbox()} /> : null}
      </div>
    </div>
  );
}
