/**
 * InboxItemRow — 条目流里的一行。
 *
 * 一行要能一眼扫完：来源、时间、标题、一句摘要，右边是状态。整行可点，点进阅读页。
 * 颜色克制——钴蓝只留给「还没看」的那颗小圆点，状态一律 outline 角标（口径：已收录
 * 只加个勾，不用绿色），已忽略的整行淡出但不消失，免得用户点错了找不回来。
 */
import { Check } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { itemTime } from '@/services/feed/groupByDay';
import type { Feed, FeedItem } from '@/services/feed/types';

/** 今天的只给时刻，往前给月日——同一组里的时间戳长度一致，扫起来才齐。 */
export function formatItemTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  const sameDay = d.getFullYear() === today.getFullYear()
    && d.getMonth() === today.getMonth()
    && d.getDate() === today.getDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 来源头像：有 favicon 用 favicon，没有就灰底首字母。 */
export function FeedAvatar({ feed, className }: { feed?: Feed; className?: string }) {
  const letter = (feed?.title ?? '?').trim().charAt(0) || '?';
  return feed?.iconDataUrl ? (
    <img
      src={feed.iconDataUrl}
      alt=""
      className={cn('size-6 shrink-0 rounded-md object-cover', className)}
    />
  ) : (
    <span
      aria-hidden="true"
      className={cn('flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground', className)}
    >
      {letter}
    </span>
  );
}

export function InboxItemRow({ item, feed, onOpen }: {
  item: FeedItem;
  feed?: Feed;
  onOpen: (itemId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item.id)}
      className={cn(
        'flex w-full items-start gap-3 rounded-lg px-3 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring',
        item.status === 'ignored' && 'opacity-50',
      )}
    >
      <FeedAvatar feed={feed} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{feed?.title ?? '未知来源'}</span>
          <span className="shrink-0 text-muted-foreground/50">·</span>
          <span className="shrink-0 tabular-nums">{formatItemTime(itemTime(item))}</span>
        </div>
        <div className="mt-1 flex items-start gap-2">
          {item.status === 'unseen' && (
            <span role="img" aria-label="未看" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
          )}
          <span className="min-w-0 flex-1 text-sm font-medium leading-relaxed">{item.title}</span>
        </div>
        {item.summary && (
          <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{item.summary}</p>
        )}
      </div>
      {item.status === 'saved' && (
        <Badge variant="outline" className="shrink-0 gap-1 font-normal text-muted-foreground">
          <Check className="size-3" />已收录
        </Badge>
      )}
      {item.status === 'ignored' && (
        <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">已忽略</Badge>
      )}
    </button>
  );
}
