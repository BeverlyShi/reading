/**
 * InboxPage — 「订阅」一级页（PRD §3.2；订阅页动态与管理订阅方案 2026-10-07 批 2–3）。
 *
 * 范围（全部 / 主题）由全局侧栏的「订阅」子树和本页面包屑切换，视图（动态 / 管理订阅）由页头右侧的分段切换，
 * 都存在 inboxStore 里，本页只按它出内容；范围对两个视图都生效。页头：面包屑「订阅 / 概览」或「订阅 / 主题名」
 * （共用 Breadcrumb）+ 仅图标的刷新 +「动态 | 管理订阅」，随内容同宽（动态 800px、管理订阅 1120px）。
 * - 动态：工具条（搜索 / 时间 / 状态 / 订阅源 / 重置 + 右侧「当前全部已看」）+ 阅读列表（FeedStreamList，
 *   一行一条、新 → 旧，feedTable.streamItems，滚到底自动分批追加），消息浮条。不要主题筛选——侧栏管范围。
 *   时间默认「全部」，空态只说一句「这里还没有消息」；筛过才给「重置筛选」。
 *   「当前全部已看」与 Shift 连选按筛选结果的全量算，不管列表眼下画了多少条。
 *   滚过一屏后底部居中出「返回顶部」胶囊（多选浮条出来时上移让开）。从正文返回时列表回到原来的条数与滚动位置。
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
import { useTranslation } from 'react-i18next';
import { AlarmClock, AlignLeft, CheckCheck, Maximize2, Newspaper, Plus, RefreshCw, Rss } from 'lucide-react';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import {
  feedFilterOptions, feedFolderOf, feedsInScope, isDefaultFilters, isDefaultManageFilters, itemDays, manageRows,
  readingRange, scopedFilters, streamItems, unfiledFolderName, type FeedFilters,
} from '@/services/feed/feedTable';
import { useInboxStore, type FeedView } from '@/stores/inboxStore';
import { openFeedItemTab } from '@/stores/feedTabRequestStore';
import { useWikiStore } from '@/stores/wikiStore';
import { dateStart } from '@/services/digest/digestFile';
import { DigestWorkspace, type DigestFocus } from './DigestWorkspace';
import { DigestOnboardingDialog } from './DigestOnboardingDialog';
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
const TOOL_BTN = 'h-7 gap-1.5 rounded-md px-2.5 text-xs font-normal';

/** 页头「动态 | 条目 | 管理订阅」分段切换（灰底胶囊，选中白底）；动态 = 信息速递，条目 = 逐条列表 */
const VIEW_TABS: Array<{ view: FeedView; icon: typeof Rss }> = [
  { view: 'digest', icon: Newspaper },
  { view: 'stream', icon: AlignLeft },
  { view: 'manage', icon: Rss },
];

function ViewTabs({ value, onChange }: { value: FeedView; onChange: (view: FeedView) => void }) {
  const { t } = useTranslation('feeds');
  return (
    <div role="tablist" aria-label={t('views.label')} className="inline-flex shrink-0 gap-0.5 rounded-[9px] bg-muted p-[3px]">
      {VIEW_TABS.map(({ view, icon: Icon }) => {
        const on = view === value;
        return (
          <button
            key={view}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(view)}
            className={cn(
              'inline-flex h-6 items-center gap-1.5 rounded-[7px] px-3.5 text-xs outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring',
              on
                ? 'bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08),0_0_0_1px_rgba(0,0,0,.03)]'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-3" /><span className="whitespace-nowrap">{t(`views.${view}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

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
  const wikiRoot = useWikiStore(s => s.root);
  /**
   * 列表页的滚动容器：动态列表分批加载的观察根、「返回顶部」盯的也是它。
   * 用 state 回调 ref 而不是 ref 对象：子组件的 layout effect 先于这个 div 的 ref 挂上，拿 state 才能在挂上后再跑一轮。
   */
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  /** 勾选的消息（动态）或订阅源（管理订阅）；换范围、换视图、改筛选就清掉 */
  const { selected, clear: clearSelection, toggleIn, toggleAllIn } = useRowSelection();

  // 速递只属于概览：在某个分类（含未分类）里时「动态」退成条目（侧栏点分类本来就切到条目，这里兜底）
  const digestView = feedView === 'digest' && scope.kind === 'all';
  const stream = feedView === 'stream' || (feedView === 'digest' && !digestView);
  /** 条目视图点一行 = 回到「动态」开这篇的原文标签；速递只属于概览，在分类里先回概览 */
  const openItemTab = (id: string) => {
    if (scope.kind !== 'all') setScope({ kind: 'all' });
    setFeedView('digest');
    openFeedItemTab(id);
  };
  /** 页头切视图：在分类里点「动态」，侧栏回到概览 */
  const changeView = (next: FeedView) => {
    if (next === 'digest' && scope.kind !== 'all') setScope({ kind: 'all' });
    setFeedView(next);
  };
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

  if (view === 'list') {
    const isAll = scope.kind === 'all';
    const goAll = () => setScope({ kind: 'all' });

    // 动态 = 标签栏 + 信息速递：整宽铺开（与主题工作区同一种版面），页头只留一行
    if (digestView) {
      return (
        <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
          <div data-tauri-drag-region="deep" className="h-1.5 shrink-0" />
          <div data-tauri-drag-region="deep" className="flex min-h-9 shrink-0 items-center gap-2 px-6 pb-2">
            <Breadcrumb
              className="flex-1"
              items={digestFocus
                ? [{ label: t('nav.feeds'), onClick: digestFocus.onExit }, { label: t('nav.overview'), onClick: digestFocus.onExit }, { label: digestFocus.title }]
                : [{ label: t('nav.feeds') }, { label: t('nav.overview') }]}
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
            <ViewTabs value="digest" onChange={changeView} />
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

    return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-y-auto">
          {/* 顶部留白单独成一条拖拽区：整宽可拖窗口 */}
          <div data-tauri-drag-region="deep" className="h-1.5" />
          <div className={cn('mx-auto flex w-full flex-col gap-3.5 px-9 pb-10', stream ? 'max-w-[800px]' : 'max-w-[1120px]')}>
            <div data-tauri-drag-region="deep" className="flex min-h-9 flex-wrap items-center gap-2">
              <Breadcrumb
                className="flex-1"
                items={[
                  { label: t('nav.feeds'), onClick: isAll ? undefined : goAll },
                  { label: isAll ? t('nav.overview') : folderName(scope.folderId) },
                ]}
              />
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
              <ViewTabs value={digestView ? 'digest' : stream ? 'stream' : 'manage'} onChange={changeView} />
            </div>

            {loading && !feeds.length ? <LoadingTable /> : !feeds.length ? (
              <div className="flex flex-col items-start gap-3 py-6">
                <p className="text-[13px] text-muted-foreground">{t('page.noFeedsYet')}</p>
                <Button variant="outline" size="sm" onClick={onOpenManager}>
                  <Plus className="text-muted-foreground" />{t('page.discoverMore')}
                </Button>
              </div>
            ) : stream ? (
              <>
                <FeedFilterBar
                  filters={filters}
                  groupedFeeds={isAll}
                  feedGroups={feedGroups}
                  itemDays={days}
                  searchPlaceholder={t('page.searchItems')}
                  onChange={setFilters}
                  onReset={resetFilters}
                  actions={(
                    <Button
                      variant="ghost"
                      className={TOOL_BTN}
                      disabled={!visibleUnseen.length}
                      onClick={() => void markItemsSeen(visibleUnseen)}
                    >
                      <CheckCheck className="size-3" />{t('page.markAllSeen')}
                    </Button>
                  )}
                />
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
                  onOpenItem={openItemTab}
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
        {stream && feeds.length > 0 && <BackToTopButton scrollRoot={scrollRoot} lifted={selectedItems.length > 0} />}
        <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} folderId={isAll ? null : scope.folderId} />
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
  // 五列的表，宽度与订阅表格页一致；relative 给它的底部浮条定位。
  return (
    <div className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background px-4 pb-4 lg:px-6 lg:pb-6', manager && 'relative')}>
      {/* 顶部留白单独成一条拖拽区 */}
      <div data-tauri-drag-region="deep" className="h-1.5 shrink-0" />
      <div className={cn('mx-auto flex min-h-0 w-full flex-1 flex-col', manager ? 'max-w-[1120px]' : 'max-w-[820px]')}>
        {manager ? <FeedManagerPane onOpenInbox={() => onOpenInbox()} /> : null}
      </div>
    </div>
  );
}
