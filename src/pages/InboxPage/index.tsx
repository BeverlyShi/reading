/**
 * InboxPage — 「订阅」一级页的三种视图（PRD §3.2；主题书架合并后订阅独立成一级导航）。
 *
 * 筛选器（全部 / 文件夹 / 单个源）已并进全局侧栏的「订阅」子树（见 AppSidebar），本页自己不再有左栏，
 * 只按 inboxStore 里的当前范围出内容。列表视图收窄居中：标题行（源名 / 文件夹名 / 全部条目 + 一段小灰字
 * 说范围，右边刷新、全部标记已看）下面一道线，条目平铺。
 *
 * 「发现」（`view='manager'`，加源与管理已订阅的源）与条目正文（`view='item'`）也在这一屏里，
 * 容器（宽度、面包屑行高）由这里统一给，三种视图字体间距一致。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useEffect, useMemo, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import { selectVisibleItems, useInboxStore } from '@/stores/inboxStore';
import { InboxList } from './InboxList';
import { FeedManagerPane } from './FeedManagerPane';
import { FeedItemReaderPane } from './FeedItemReaderPane';

/** 列表工具行的「刷新」「全部标记已看」：照原型 `.btn.sm.ghost`，无边框、#525252 字，悬停浅底字变深 */
const TOOL_BTN = 'border-0 rounded-md px-2.5 text-xs font-medium text-foreground/80 hover:bg-muted hover:text-foreground';

export function InboxPage({ view = 'list', itemId, onOpenItem, onOpenManager, onOpenInbox, onOpenBook, onOpenSavedBook }: {
  /** list = 条目列表；manager = 发现（加源、管理已订阅）；item = 条目正文。 */
  view?: 'list' | 'manager' | 'item';
  /** view='item' 时要读的那一条。 */
  itemId?: string;
  onOpenItem: (itemId: string) => void;
  /** 进发现页（列表空态用它）。 */
  onOpenManager: () => void;
  /** 回列表视图；给了 feedId 顺带把范围切到那个源（null = 「全部」）。 */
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
  const selectedFeedId = useInboxStore(s => s.selectedFeedId);
  const selectedFolderId = useInboxStore(s => s.selectedFolderId);
  const selectFeed = useInboxStore(s => s.selectFeed);
  const markAllSeen = useInboxStore(s => s.markAllSeen);
  const refreshNow = useInboxStore(s => s.refreshNow);

  const visibleItems = useMemo(
    () => selectVisibleItems({ items, feeds, selectedFeedId, selectedFolderId }),
    [items, feeds, selectedFeedId, selectedFolderId],
  );
  const selectedFeed = feeds.find(feed => feed.id === selectedFeedId);
  const selectedFolder = folders.find(folder => folder.id === selectedFolderId);
  const manager = view === 'manager';
  const reading = view === 'item' && !!itemId;

  // 标题行右边那段小灰字：全部报启用的源数、文件夹报它的源数、单个源报它所在的文件夹（未归类不报）
  const scopeNote = selectedFeedId
    ? folders.find(folder => folder.id === selectedFeed?.folderId)?.name ?? null
    : selectedFolderId
      ? `文件夹 · ${feeds.filter(feed => feed.folderId === selectedFolderId).length} 个源`
      : `${feeds.filter(feed => feed.enabled).length} 个源`;

  // 选中的源 / 文件夹被删了就退回「全部」，免得标题和列表对着一个不存在的范围。
  // 列表还没加载出来（空数组）时不算「没了」，别在开机那一下把记着的选择清掉。
  useEffect(() => {
    if (selectedFeedId && feeds.length && !selectedFeed) selectFeed(null);
    else if (selectedFolderId && folders.length && !selectedFolder) selectFeed(null);
  }, [selectedFeedId, selectedFolderId, feeds.length, folders.length, selectedFeed, selectedFolder, selectFeed]);

  // 翻篇的范围就是刚才那一列，顺序与列表一致。
  const readingItem = reading ? items.find(item => item.id === itemId) : undefined;
  const { prevId, nextId } = reading
    ? getAdjacentItemIds(visibleItems, itemId!)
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

  if (view === 'list') {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div className="mx-auto flex min-h-0 w-full max-w-[880px] flex-1 flex-col">
          {/* .feeds-main .toolbar */}
          <div data-tauri-drag-region className="flex min-h-[60px] shrink-0 items-center gap-2 px-6 pt-4 pb-3">
            <h1 className="min-w-0 truncate text-base font-semibold">
              {selectedFeed?.title ?? selectedFolder?.name ?? '全部条目'}
            </h1>
            {scopeNote && <span className="mr-1.5 shrink-0 text-xs text-muted-foreground">{scopeNote}</span>}
            <span className="flex-1" />
            {/* .btn.sm.ghost：无边框，悬停出浅底 */}
            <Button variant="ghost" size="sm" className={TOOL_BTN} disabled={loading} onClick={() => void refreshNow()}>
              <RefreshCw className={cn(loading && 'animate-spin')} />刷新
            </Button>
            <Button variant="ghost" size="sm" className={TOOL_BTN} onClick={() => void markAllSeen()}>全部标记已看</Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col border-t border-border">
            <InboxList
              items={visibleItems}
              feeds={feeds}
              loading={loading}
              onOpenItem={onOpenItem}
              onOpenManager={onOpenManager}
              onOpenBook={onOpenBook}
            />
          </div>
        </div>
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
