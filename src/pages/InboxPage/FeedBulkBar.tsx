/**
 * FeedBulkBar — 勾了订阅源之后底部居中的浮条（订阅页表格化方案 §6，样式沿用资料页的选中浮条）。
 *
 * 「已选 N 个订阅源」| 标记已看（这些源的全部未看，不受时间筛选限制）/ 移动到…（TopicPicker）/
 * 暂停更新（全都已暂停时换成「恢复更新」）/ 取消订阅（交给页面的确认框）| ×。
 * 除取消订阅（确认后由页面清）外，做完一个动作就清掉选择。
 */
import { useState } from 'react';
import { CheckCheck, FolderInput, Pause, Play, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { feedFolderOf } from '@/services/feed/feedTable';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, markFeedsSeen, moveFeeds, toggleFeedsPaused } from './feedActions';

const BAR_BTN = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] outline-hidden transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted [&_svg]:size-3.5';
const DIVIDER = 'mx-1 h-4 w-px bg-border';

export function FeedBulkBar({ feeds, folders, onClear, onUnsubscribe }: {
  /** 勾选的订阅源（按表格可见顺序） */
  feeds: Feed[];
  folders: FeedFolder[];
  onClear: () => void;
  onUnsubscribe: (feeds: Feed[]) => void;
}) {
  const [moving, setMoving] = useState(false);
  if (!feeds.length) return null;

  const ids = feeds.map(feed => feed.id);
  const allPaused = feeds.every(feed => !feed.enabled);
  const topics = new Set(feeds.map(feed => feedFolderOf(feed, folders)));
  const current = topics.size === 1 ? [...topics][0] : undefined;
  const run = (action: (ids: string[]) => Promise<void>) => { onClear(); void action(ids); };

  return (
    <div
      role="toolbar"
      aria-label="批量操作"
      className="absolute bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-border bg-background py-1.5 pr-1.5 pl-4 text-[13px] whitespace-nowrap shadow-[0_12px_32px_rgba(0,0,0,.14)] animate-in fade-in-0 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none"
    >
      <span className="mr-2 tabular-nums">已选 {feeds.length} 个订阅源</span>
      <span aria-hidden="true" className={DIVIDER} />
      <button type="button" className={BAR_BTN} onClick={() => run(markFeedsSeen)}>
        <CheckCheck />标记已看
      </button>
      <TopicPicker
        folders={folders}
        current={current}
        open={moving}
        onOpenChange={setMoving}
        onPick={folderId => run(selected => moveFeeds(selected, folderId))}
        onCreate={name => run(selected => createTopicAndMove(selected, name))}
        side="top"
        trigger={<button type="button" className={BAR_BTN}><FolderInput />移动到…</button>}
      />
      <button type="button" className={BAR_BTN} onClick={() => run(toggleFeedsPaused)}>
        {allPaused ? <Play /> : <Pause />}{allPaused ? '恢复更新' : '暂停更新'}
      </button>
      <button
        type="button"
        className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/8')}
        onClick={() => onUnsubscribe(feeds)}
      >
        <Trash2 />取消订阅
      </button>
      <span aria-hidden="true" className={DIVIDER} />
      <button
        type="button"
        aria-label="取消选择"
        title="取消选择"
        onClick={onClear}
        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
