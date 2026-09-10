/**
 * InboxPage — 收件箱 tab 的列表页（PRD §3.2）。
 *
 * 形状与主题页同源：左边一栏筛选器，右边「面包屑 + 白卡片」。左栏只改过滤条件不换页，
 * 所以整页没有二级导航；条目点开才 push 到阅读页（见 FeedItemReaderPage）。
 *
 * 拉取由 inboxStore 的调度器在应用级驱动，本页只订阅结果，不自己发起轮询。
 */
import { useMemo } from 'react';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SidebarProvider } from '@/components/ui/sidebar';
import { countTodayByFeed, selectVisibleItems, useInboxStore } from '@/stores/inboxStore';
import { InboxSidebar } from './InboxSidebar';
import { InboxList } from './InboxList';

export function InboxPage({ onOpenItem, onOpenManager, onOpenBook }: {
  onOpenItem: (itemId: string) => void;
  /** 进订阅源管理页（左栏底部与空态都用它）。 */
  onOpenManager: () => void;
  /** 已收录的条目「在资料库中查看」：直接打开那本资料。 */
  onOpenBook: (bookId: string) => void;
}) {
  const feeds = useInboxStore(s => s.feeds);
  const items = useInboxStore(s => s.items);
  const loading = useInboxStore(s => s.loading);
  const selectedFeedId = useInboxStore(s => s.selectedFeedId);
  const selectFeed = useInboxStore(s => s.selectFeed);
  const markAllSeen = useInboxStore(s => s.markAllSeen);

  const visibleItems = useMemo(() => selectVisibleItems({ items, selectedFeedId }), [items, selectedFeedId]);
  const todayCounts = useMemo(() => countTodayByFeed(items), [items]);
  const selectedFeed = feeds.find(feed => feed.id === selectedFeedId);

  return (
    <SidebarProvider keyboardShortcut={false} className="h-full min-h-0 bg-background max-sm:flex-col">
      <InboxSidebar
        feeds={feeds}
        todayCounts={todayCounts}
        selectedFeedId={selectedFeedId}
        onSelect={selectFeed}
        onOpenManager={onOpenManager}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4 lg:p-6">
        <div className="mx-auto flex min-h-0 w-full max-w-[820px] flex-1 flex-col">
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
        </div>
      </div>
    </SidebarProvider>
  );
}
