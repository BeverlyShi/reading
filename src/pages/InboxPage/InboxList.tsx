/**
 * InboxList — 主区的条目流：平铺，新 → 旧（照原型 feeds.js）。
 *
 * 按来源看是左栏筛选器的事。三种态各有各的样子：拉取中给 Skeleton、没订阅源给空态、
 * 有源但没东西也要说一声，别留一片白让人以为坏了。
 *
 * 两条收录路径与放进主题弹窗在这一层起一份（useCollectItem），各行只报「点了哪条」。
 */
import { useMemo } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Settings2 } from 'lucide-react';
import { sortItemsNewestFirst } from '@/services/feed/itemTime';
import type { Feed, FeedItem } from '@/services/feed/types';
import { InboxItemRow } from './InboxItemRow';
import { useCollectItem, useSavedTopicLabel } from './CollectControls';

function LoadingRows() {
  return (
    <div className="space-y-4 px-6 py-3">
      {[0, 1, 2].map(i => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3 w-40" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function InboxList({ items, feeds, loading, onOpenItem, onOpenManager, onOpenBookSpace }: {
  items: FeedItem[];
  feeds: Feed[];
  loading: boolean;
  onOpenItem: (itemId: string) => void;
  onOpenManager: () => void;
  /** 已收录标签：打开这份资料的资料页 */
  onOpenBookSpace: (bookId: string) => void;
}) {
  const { busyId, collect, collectTo, dialog } = useCollectItem();
  const savedLabel = useSavedTopicLabel();
  const sorted = useMemo(() => sortItemsNewestFirst(items), [items]);
  const feedById = useMemo(() => new Map(feeds.map(feed => [feed.id, feed])), [feeds]);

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

  return (
    <>
      <ScrollArea className="h-full min-h-0 flex-1">
        <div className="pb-6">
          {sorted.map(item => (
            <InboxItemRow
              key={item.id}
              item={item}
              feed={feedById.get(item.feedId)}
              savedLabel={savedLabel(item.savedBookId)}
              busy={busyId === item.id}
              onOpen={onOpenItem}
              onCollect={id => void collect(id)}
              onCollectTo={id => void collectTo(id)}
              onOpenBookSpace={onOpenBookSpace}
            />
          ))}
        </div>
      </ScrollArea>
      {dialog}
    </>
  );
}
