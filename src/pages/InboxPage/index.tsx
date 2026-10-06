/**
 * InboxPage — 「订阅」一级页的三种视图（PRD §3.2；主题书架合并后订阅独立成一级导航）。
 *
 * 形状照原型 feeds.js：左边一栏筛选器，右边列表。左栏只改过滤条件不换页，
 * 条目点开也只换右栏内容（见 FeedItemReaderPane），左栏一直在。
 * 列表视图是通栏的：标题行（当前源名 / 全部条目 + 刷新、全部标记已看）下面一道线，条目平铺；
 * 「添加来源」在左栏标题行的「+」上。
 *
 * 「管理订阅源」（`view='manager'`，批六）与条目正文（`view='item'`，批七）也在这一屏里：
 * 左栏原地不动，只换右边那块内容，所以右栏容器（宽度、面包屑行高）由这里统一给，
 * 三种视图字体间距一致。读正文时左栏高亮的是这条所属的源，不是列表的筛选项。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SidebarProvider } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import { selectVisibleItems, unseenFeedIds, useInboxStore } from '@/stores/inboxStore';
import { AddSourceDialog } from './AddSourceDialog';
import { InboxSidebar } from './InboxSidebar';
import { InboxList } from './InboxList';
import { FeedManagerPane } from './FeedManagerPane';
import { FeedItemReaderPane } from './FeedItemReaderPane';

/** 列表工具行的「刷新」「全部标记已看」：照原型 `.btn.sm.ghost`，无边框、#525252 字，悬停浅底字变深 */
const TOOL_BTN = 'border-0 rounded-md px-2.5 text-xs font-medium text-foreground/80 hover:bg-muted hover:text-foreground';

export function InboxPage({ view = 'list', itemId, onOpenItem, onOpenManager, onOpenInbox, onOpenBook, onOpenSavedBook }: {
  /** list = 条目列表；manager = 订阅源管理；item = 条目正文（左栏三种视图都在）。 */
  view?: 'list' | 'manager' | 'item';
  /** view='item' 时要读的那一条。 */
  itemId?: string;
  onOpenItem: (itemId: string) => void;
  /** 进订阅源管理视图（左栏底部与空态都用它）。 */
  onOpenManager: () => void;
  /** 回列表视图；管理视图下点左栏的源要顺带把它选中。 */
  onOpenInbox: (feedId?: string | null) => void;
  /** 「已收录到 X」标签：整屏阅读这份资料。 */
  onOpenBook: (bookId: string) => void;
  /** 正文里一划即收之后原地换成资料阅读器。 */
  onOpenSavedBook: (bookId: string) => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const items = useInboxStore(s => s.items);
  const loading = useInboxStore(s => s.loading);
  const selectedFeedId = useInboxStore(s => s.selectedFeedId);
  const selectedFolderId = useInboxStore(s => s.selectedFolderId);
  const selectFeed = useInboxStore(s => s.selectFeed);
  const markAllSeen = useInboxStore(s => s.markAllSeen);
  const refreshNow = useInboxStore(s => s.refreshNow);
  const [addSourceOpen, setAddSourceOpen] = useState(false);

  const visibleItems = useMemo(
    () => selectVisibleItems({ items, feeds, selectedFeedId, selectedFolderId }),
    [items, feeds, selectedFeedId, selectedFolderId],
  );
  const unseenIds = useMemo(() => unseenFeedIds(items), [items]);
  const selectedFeed = feeds.find(feed => feed.id === selectedFeedId);
  const manager = view === 'manager';
  const reading = view === 'item' && !!itemId;

  // 读正文时左栏高亮这条所属的源（跟着看的东西走，不跟着筛选条件走）；
  // 翻篇的范围就是刚才那一列，顺序与列表一致。
  const readingItem = reading ? items.find(item => item.id === itemId) : undefined;
  const highlightFeedId = manager ? undefined : reading ? readingItem?.feedId : selectedFeedId;
  const { prevId, nextId } = reading
    ? getAdjacentItemIds(visibleItems, itemId!)
    : { prevId: null, nextId: null };

  // 正在读的条目被连带删掉（比如从左栏移除了它所属的源）时回到列表，
  // 别让右栏停在一个已不存在的条目上。只在「刚才还在、现在没了」时触发，
  // 避免初始化尚未加载完 items 时误判。
  const hadReadingItem = useRef(false);
  useEffect(() => {
    if (!reading) { hadReadingItem.current = false; return; }
    if (readingItem) { hadReadingItem.current = true; return; }
    if (hadReadingItem.current) { hadReadingItem.current = false; onOpenInbox(); }
  }, [reading, readingItem, onOpenInbox]);

  return (
    <SidebarProvider keyboardShortcut={false} className="h-full min-h-0 bg-background max-sm:flex-col">
      <InboxSidebar
        feeds={feeds}
        totalCount={items.length}
        unseenIds={unseenIds}
        selectedFeedId={highlightFeedId}
        managerActive={manager}
        onSelect={view === 'list' ? selectFeed : onOpenInbox}
        onOpenManager={onOpenManager}
        onAddSource={() => setAddSourceOpen(true)}
      />
      {view === 'list' ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* .feeds-main .toolbar */}
          <div data-tauri-drag-region className="flex min-h-[60px] shrink-0 items-center gap-2 px-6 pt-4 pb-3">
            <h1 className="mr-1.5 min-w-0 truncate text-base font-semibold">{selectedFeed?.title ?? '全部条目'}</h1>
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
      ) : (
        // 管理与正文两档：右栏顶上那一排（面包屑 + 动作）外层 pt-4、标题行 min-h-9
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-4 pb-4 lg:px-6 lg:pb-6">
          <div className="mx-auto flex min-h-0 w-full max-w-[820px] flex-1 flex-col">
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
      )}

      <AddSourceDialog open={addSourceOpen} onOpenChange={setAddSourceOpen} />
    </SidebarProvider>
  );
}
