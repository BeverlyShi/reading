/**
 * InboxPage — 收件箱 tab 的三种视图（PRD §3.2）。
 *
 * 形状与主题页同源：左边一栏筛选器，右边「面包屑 + 白卡片」。左栏只改过滤条件不换页，
 * 条目点开也只换右栏内容（见 FeedItemReaderPane），左栏一直在。
 *
 * 「管理订阅源」（`view='manager'`，批六）与条目正文（`view='item'`，批七）也在这一屏里：
 * 左栏原地不动，只换右边那块内容，所以右栏容器（宽度、面包屑行高）由这里统一给，
 * 三种视图字体间距一致。读正文时左栏高亮的是这条所属的源，不是列表的筛选项。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useEffect, useMemo, useRef } from 'react';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SidebarProvider } from '@/components/ui/sidebar';
import { getAdjacentItemIds } from '@/services/feed/adjacentItems';
import { selectVisibleItems, unseenFeedIds, useInboxStore } from '@/stores/inboxStore';
import { InboxSidebar } from './InboxSidebar';
import { InboxList } from './InboxList';
import { FeedManagerPane } from './FeedManagerPane';
import { FeedItemReaderPane } from './FeedItemReaderPane';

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
  /** 已收录的条目「在资料库中查看」：直接打开那本资料。 */
  onOpenBook: (bookId: string) => void;
  /** 正文里一划即收之后原地换成资料阅读器。 */
  onOpenSavedBook: (bookId: string) => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const items = useInboxStore(s => s.items);
  const loading = useInboxStore(s => s.loading);
  const selectedFeedId = useInboxStore(s => s.selectedFeedId);
  const selectFeed = useInboxStore(s => s.selectFeed);
  const markAllSeen = useInboxStore(s => s.markAllSeen);

  const visibleItems = useMemo(() => selectVisibleItems({ items, selectedFeedId }), [items, selectedFeedId]);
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
        unseenIds={unseenIds}
        selectedFeedId={highlightFeedId}
        managerActive={manager}
        onSelect={view === 'list' ? selectFeed : onOpenInbox}
        onOpenManager={onOpenManager}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4 lg:p-6">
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
              onOpenSavedBook={onOpenSavedBook}
            />
          ) : (
            <>
              <div className="mb-3 flex min-h-10 shrink-0 items-center gap-3 py-1">
                <Breadcrumb
                  className="flex-1"
                  items={selectedFeed
                    ? [{ label: '收件箱', onClick: () => selectFeed(null) }, { label: selectedFeed.title }]
                    : [{ label: '收件箱' }]}
                />
                <Button variant="outline" size="sm" onClick={() => void markAllSeen()}>全部标记已看</Button>
              </div>
              <Card className="min-h-0 flex-1 gap-0 overflow-hidden rounded-lg py-0 shadow-none ring-border/40">
                <InboxList
                  items={visibleItems}
                  feeds={feeds}
                  loading={loading}
                  onOpenItem={onOpenItem}
                  onOpenManager={onOpenManager}
                  onOpenBook={onOpenBook}
                />
              </Card>
            </>
          )}
        </div>
      </div>
    </SidebarProvider>
  );
}
