/**
 * InboxList — 主区的条目流：白卡片里按「今天 / 昨天 / 更早」分组倒序排。
 *
 * 按日期不按来源，因为用户的动机是「我关注的这些人今天发了什么」（PRD §3.2）；
 * 按来源看是左栏筛选器的事。三种态各有各的样子：拉取中给 Skeleton、没订阅源给空态、
 * 有源但今天没东西也要说一声，别留一张白卡片让人以为坏了。
 */
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Settings2 } from 'lucide-react';
import { groupItemsByDay } from '@/services/feed/groupByDay';
import type { Feed, FeedItem } from '@/services/feed/types';
import { InboxItemRow } from './InboxItemRow';

function LoadingRows() {
  return (
    <div className="space-y-4 px-3 py-3">
      {[0, 1, 2].map(i => (
        <div key={i} className="flex items-start gap-3">
          <Skeleton className="size-6 shrink-0 rounded-md" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function InboxList({ items, feeds, loading, onOpenItem, onOpenManager, onOpenBook }: {
  items: FeedItem[];
  feeds: Feed[];
  loading: boolean;
  onOpenItem: (itemId: string) => void;
  onOpenManager: () => void;
  onOpenBook: (bookId: string) => void;
}) {
  if (loading && !items.length) return <LoadingRows />;

  if (!feeds.length) {
    return (
      <div className="flex flex-col items-start gap-3 px-6 py-10">
        <p className="text-sm text-muted-foreground">还没有订阅源。</p>
        <Button variant="outline" size="sm" onClick={onOpenManager}>
          <Settings2 className="text-muted-foreground" />管理订阅源
        </Button>
      </div>
    );
  }

  if (!items.length) {
    return <p className="px-6 py-10 text-sm text-muted-foreground">这里还没有新内容，下一轮拉取后再来看看。</p>;
  }

  const groups = groupItemsByDay(items);
  const feedById = new Map(feeds.map(feed => [feed.id, feed]));

  return (
    <ScrollArea className="h-full min-h-0 flex-1">
      <div className="px-1 py-2">
        {groups.map((group, i) => (
          <section key={group.key} aria-label={group.label}>
            {i > 0 && <Separator className="my-3" />}
            <h2 className="px-3 py-2 text-xs font-medium text-muted-foreground">{group.label}</h2>
            {group.items.map(item => (
              <InboxItemRow
                key={item.id}
                item={item}
                feed={feedById.get(item.feedId)}
                onOpen={onOpenItem}
                onOpenBook={onOpenBook}
              />
            ))}
          </section>
        ))}
      </div>
    </ScrollArea>
  );
}
