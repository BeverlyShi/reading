/**
 * FeedAvatar — 订阅源头像：有 favicon 用 favicon，没有就灰底首字母。管理订阅表格、动态列表、订阅源筛选、发现页共用。
 */
import { cn } from '@/lib/utils';
import type { Feed } from '@/services/feed/types';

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
