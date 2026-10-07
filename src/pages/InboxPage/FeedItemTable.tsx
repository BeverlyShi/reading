/**
 * FeedItemTable — 消息模式（筛了订阅源）的消息表格（订阅页表格化方案批 4 第 4 条，照原型 Main.dc.html 的 `.g-feed` / `.grp`）。
 *
 * 与订阅源表格同一套视觉（FeedSourceTable 的行 / 格常量）：勾选 | 订阅源（小图标 + 名称，点了 = 订阅源筛选只留它）|
 * 消息（未看蓝点 + 标题，点了开正文）| 更新时间（HH:MM）| 收录状态（已收录标签常驻；未收录的安静款「收录 ⌄」悬停才出）| ⋯。
 * 多个源的消息混排。
 *
 * 按天分组（itemTime 的本地日，新 → 旧），分组行「今天 10月7日 周三 / 昨天 … / 10月3日 周六」；分组行左侧的勾选框
 * 选中 / 取消当天全部（部分选中显示横杠）。表头勾选框全选可见行，Shift+点击连选一段——选择由页面持有（浮条在页面上）。
 *
 * 行 ⋯：标记已看 / 标记未看（按当前状态二选一）、删除（置 ignored，toast 带撤销）。
 */
import type { ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { formatClock, type DayGroup } from '@/services/feed/feedTable';
import { itemTime } from '@/services/feed/itemTime';
import type { Feed, FeedItem } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { CollectSplitButton, REVEAL_ON_HOVER, SavedTag, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { FeedAvatar } from './FeedAvatar';
import { CELL, ROW, UnseenDot } from './FeedSourceTable';
import { deleteItems } from './feedActions';

/** 列模板：勾选 | 订阅源 | 消息 | 更新时间 | 收录状态 | ⋯ */
const COLS = 'grid-cols-[44px_minmax(120px,180px)_minmax(0,1fr)_96px_190px_44px]';

/** 消息行尾的 ⋯：看过没看过二选一、删除 */
function ItemRowMenu({ item }: { item: FeedItem }) {
  const setItemsStatus = useInboxStore(s => s.setItemsStatus);
  const unseen = item.status === 'unseen';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            title="更多操作"
            aria-label={`更多操作：${item.title}`}
          />
        )}
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuItem onClick={() => void setItemsStatus([item.id], unseen ? 'seen' : 'unseen')}>
          {unseen ? '标记已看' : '标记未看'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => void deleteItems([item.id])}>删除</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FeedItemTable({
  groups, feeds, selected, onToggleRow, onToggleGroup, onToggleAll, onFocusFeed, onOpenItem, onOpenBook, empty,
}: {
  /** 按天分好的消息（新 → 旧） */
  groups: DayGroup[];
  /** 订阅源列查名字 / 图标用 */
  feeds: Feed[];
  /** 勾选的消息 id */
  selected: ReadonlySet<string>;
  /** 勾 / 取消勾一行；shift = 按住 Shift 点的（连选一段） */
  onToggleRow: (itemId: string, shift: boolean) => void;
  /** 分组行勾选框：选中 / 取消当天全部 */
  onToggleGroup: (itemIds: string[]) => void;
  /** 表头勾选框：全选 / 全不选当前可见行 */
  onToggleAll: () => void;
  /** 点订阅源列：订阅源筛选只留这个源 */
  onFocusFeed: (feedId: string) => void;
  onOpenItem: (itemId: string) => void;
  /** 已收录标签：整屏阅读这份资料 */
  onOpenBook: (bookId: string) => void;
  /** 没有消息时表头下面显示的空态 */
  empty: ReactNode;
}) {
  const { busyId, collect, collectTo, dialog } = useCollectItem();
  const savedLabel = useSavedTopicLabel();
  const feedById = new Map(feeds.map(feed => [feed.id, feed]));
  const ids = groups.flatMap(group => group.items.map(item => item.id));
  const allSelected = ids.length > 0 && ids.every(id => selected.has(id));
  const someSelected = !allSelected && ids.some(id => selected.has(id));

  const collectCell = (item: FeedItem) => {
    if (item.status === 'saved') {
      const bookId = item.savedBookId;
      return <SavedTag label={savedLabel(bookId)} onOpen={bookId ? () => onOpenBook(bookId) : undefined} />;
    }
    const busy = busyId === item.id;
    return (
      <CollectSplitButton
        variant="quiet"
        className={cn(REVEAL_ON_HOVER, busy && 'pointer-events-auto opacity-100')}
        busy={busy}
        onCollect={() => void collect(item.id)}
        onCollectTo={() => void collectTo(item.id)}
      />
    );
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <div role="table" aria-label="消息" className="min-w-[760px]">
        <div role="row" className={cn('grid min-h-10 items-center rounded-t-xl bg-muted/50 text-xs font-medium text-muted-foreground', COLS)}>
          <div role="columnheader" className="flex items-center justify-center">
            <Checkbox
              aria-label="全选"
              checked={allSelected}
              indeterminate={someSelected}
              disabled={!ids.length}
              onClick={onToggleAll}
            />
          </div>
          <div role="columnheader" className={CELL}>订阅源</div>
          <div role="columnheader" className={cn(CELL, 'pl-6')}>消息</div>
          <div role="columnheader" className={CELL}>更新时间</div>
          <div role="columnheader" className={CELL}>收录状态</div>
          <div role="columnheader" aria-label="操作" />
        </div>

        {groups.length === 0 ? empty : groups.map(group => {
          const groupIds = group.items.map(item => item.id);
          const picked = groupIds.filter(id => selected.has(id)).length;
          return (
            <div key={group.day} role="rowgroup" data-day-group={group.day}>
              <div role="row" className="grid min-h-9 grid-cols-[44px_minmax(0,1fr)] items-center border-t border-border/60 bg-muted/50 text-xs">
                <div role="cell" className="flex items-center justify-center">
                  <Checkbox
                    aria-label={`选中${group.label}的全部消息`}
                    checked={picked > 0 && picked === groupIds.length}
                    indeterminate={picked > 0 && picked < groupIds.length}
                    onClick={() => onToggleGroup(groupIds)}
                  />
                </div>
                <div role="cell" className={CELL}>
                  <span className="font-semibold text-foreground">{group.label}</span>
                  <span className="text-muted-foreground">{group.sub}</span>
                </div>
              </div>

              {group.items.map(item => {
                const isSelected = selected.has(item.id);
                const feed = feedById.get(item.feedId);
                return (
                  <div
                    key={item.id}
                    role="row"
                    aria-selected={isSelected}
                    data-feed-item={item.id}
                    className={cn(ROW, 'group hover:bg-muted/40', isSelected && 'bg-primary/4 hover:bg-primary/6', COLS)}
                  >
                    <div role="cell" className="flex items-center justify-center">
                      <Checkbox
                        aria-label={`选择${item.title}`}
                        checked={isSelected}
                        onClick={event => onToggleRow(item.id, event.shiftKey)}
                      />
                    </div>
                    <div role="cell" className={CELL}>
                      <button
                        type="button"
                        title={feed?.title}
                        onClick={() => onFocusFeed(item.feedId)}
                        className="flex min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <FeedAvatar feed={feed} className="size-[18px] rounded-sm text-[9px]" />
                        <span className="min-w-0 truncate">{feed?.title ?? '未知来源'}</span>
                      </button>
                    </div>
                    <div role="cell" className={CELL}>
                      <UnseenDot on={item.status === 'unseen'} />
                      <button
                        type="button"
                        title={item.title}
                        onClick={() => onOpenItem(item.id)}
                        className="min-w-0 flex-1 truncate rounded-sm text-left underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {item.title}
                      </button>
                    </div>
                    <div role="cell" className={cn(CELL, 'text-xs text-muted-foreground tabular-nums whitespace-nowrap')}>
                      {formatClock(itemTime(item))}
                    </div>
                    <div role="cell" className={CELL}>{collectCell(item)}</div>
                    <div role="cell" className="flex items-center justify-center">
                      <ItemRowMenu item={item} />
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {dialog}
    </div>
  );
}
