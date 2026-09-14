/**
 * InboxItemRow — 条目列表里的一行（照原型 feeds.js 的 `.fitem`）。
 *
 * 类型色块 + 标题 + 「来源 · 时间」，未看的在色块左边的留白里亮一个蓝点（绝对定位，看过之后标题不跳）；右边按状态：还没收的给「收录 ⌄」分裂按钮，已收录的给
 * 「✓ 已收录到 X」（点了去资料页），已忽略的整行淡出但不消失，免得用户点错了找不回来。
 * 整行可点，点进正文；右边的控件自己拦住点击，不会顺带开正文。
 */
import { Badge } from '@/components/ui/badge';
import { FormatTile } from '@/components/topics/topicVisuals';
import { cn } from '@/lib/utils';
import { formatListTime } from '@/services/feed/formatTime';
import { itemTime } from '@/services/feed/itemTime';
import type { Feed, FeedItem } from '@/services/feed/types';
import { CollectSplitButton, SavedTag } from './CollectControls';

/** 来源头像：有 favicon 用 favicon，没有就灰底首字母（订阅源管理那一屏在用）。 */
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

/** 行里的「来源」：原文域名（去掉 www.），没有原文链接就退回源名。 */
export function itemHost(item: FeedItem, feed?: Feed): string {
  const url = item.link ?? feed?.siteUrl ?? null;
  if (url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      /* 畸形地址退回源名 */
    }
  }
  return feed?.title ?? '未知来源';
}

/**
 * 行里的收录按钮平时隐藏（留占位、点不中，点击落到行上开正文），这些时候才出现：悬停这一行、行内有键盘焦点
 * （隐藏时照样能 Tab 到）、⌄ 菜单开着（鼠标移出行也不收）、正在收录、设备没有悬停能力。
 */
const REVEAL_ON_HOVER = cn(
  'pointer-events-none opacity-0 transition-opacity',
  'group-hover:pointer-events-auto group-hover:opacity-100',
  'group-focus-within:pointer-events-auto group-focus-within:opacity-100',
  'has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100',
  '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
);

export function InboxItemRow({ item, feed, savedLabel, busy, onOpen, onCollect, onCollectTo, onOpenBookSpace }: {
  item: FeedItem;
  feed?: Feed;
  /** 已收录的去向（「未归类」/「「主题」」/「「主题」等 N 个主题」） */
  savedLabel: string;
  /** 这一行正在收录 */
  busy?: boolean;
  onOpen: (itemId: string) => void;
  onCollect: (itemId: string) => void;
  onCollectTo: (itemId: string) => void;
  onOpenBookSpace: (bookId: string) => void;
}) {
  const savedBookId = item.status === 'saved' ? item.savedBookId : null;
  return (
    <div
      data-feed-item={item.id}
      onClick={() => onOpen(item.id)}
      className={cn(
        'group flex cursor-pointer items-center gap-3 border-b border-border/60 px-6 py-3 transition-colors hover:bg-muted/40',
        item.status === 'ignored' && 'opacity-50',
      )}
    >
      <FormatTile format="article" size="md" />
      {/* 键盘可达的点击区；点击冒泡给整行 */}
      <button type="button" className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring">
        <span className="relative block text-[13px] font-medium">
          {item.status === 'unseen' && (
            // 对齐标题首行（高 1lh），水平落在行左 24px 留白的正中：色块 32 + 间距 12 往左再退 15
            <span className="absolute top-0 -left-[59px] flex h-[1lh] items-center">
              <span role="img" aria-label="未看" title="未看" className="size-1.5 rounded-full bg-primary" />
            </span>
          )}
          {item.title}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {itemHost(item, feed)} · {formatListTime(itemTime(item))}
        </span>
      </button>
      {item.status === 'saved' ? (
        <SavedTag label={savedLabel} onOpen={savedBookId ? () => onOpenBookSpace(savedBookId) : undefined} />
      ) : item.status === 'ignored' ? (
        <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">已忽略</Badge>
      ) : (
        <CollectSplitButton
          variant="quiet"
          className={cn(REVEAL_ON_HOVER, busy && 'pointer-events-auto opacity-100')}
          busy={busy}
          onCollect={() => onCollect(item.id)}
          onCollectTo={() => onCollectTo(item.id)}
        />
      )}
    </div>
  );
}
