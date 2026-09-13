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

export function InboxItemRow({ item, feed, onOpen, onOpenBook }: {
  item: FeedItem;
  feed?: Feed;
  onOpen: (itemId: string) => void;
  /** 已收录的那条去资料库里看正本（角标下的小链接）。 */
  onOpenBook: (bookId: string) => void;
}) {
  const savedBookId = item.status === 'saved' ? item.savedBookId : null;
  return (
    // 整行可点，但状态那一栏另有小链接——链接不能套在 button 里，所以外层是 div，
    // 主点击区是它里面那个撑满的 button。
    <div className={cn('flex items-start rounded-lg transition-colors hover:bg-muted/60', item.status === 'ignored' && 'opacity-50')}>
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-lg px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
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
      </button>
      {item.status === 'saved' && (
        <div className="flex shrink-0 flex-col items-end gap-1 py-3 pr-3">
          <Badge variant="outline" className="gap-1 font-normal text-muted-foreground">
            <Check className="size-3" />已收录
          </Badge>
          {savedBookId && (
            <button
              type="button"
              onClick={() => onOpenBook(savedBookId)}
              className="rounded-sm text-[11px] text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              在全部资料中查看
            </button>
          )}
        </div>
      )}
      {item.status === 'ignored' && (
        <div className="shrink-0 py-3 pr-3">
          <Badge variant="outline" className="font-normal text-muted-foreground">已忽略</Badge>
        </div>
      )}
    </div>
  );
}
