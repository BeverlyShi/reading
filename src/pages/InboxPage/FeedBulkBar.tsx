/**
 * FeedBulkBar — 勾选之后底部居中的浮条（订阅页表格化方案 §6，样式沿用资料页的选中浮条）。
 *
 * 管理订阅（FeedBulkBar）：移动到…（TopicPicker，可给主题改名）/
 * 暂停更新（全都已暂停时换成「恢复更新」）/ 取消订阅（交给页面，立即生效、带撤销）| ×。
 * 动态列表（FeedItemBulkBar）：标记已看（只改没看过的，已收录的不动）/ 收录（逐条收到资料库）/
 * 删除（置 ignored，带撤销）| ×。
 * 做完一个动作就清掉选择（取消订阅由页面清）。
 * 开合：选中变空时浮条不立刻卸，motion-rise 下沉淡出 200ms（进场上浮 300ms），期间照着最后一次非空的选择画、不接点击。
 */
import { useState, type ReactNode } from 'react';
import { MOTION, usePresence, type PresenceState } from '@/lib/motion';
import { useTranslation } from 'react-i18next';
import { Bookmark, CheckCheck, FolderInput, Pause, Play, Trash2, X } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { feedFolderOf } from '@/services/feed/feedTable';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { collectItems } from './CollectControls';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, deleteItems, markItemsSeen, moveFeeds, deleteTopic, renameTopic, toggleFeedsPaused } from './feedActions';

export const BAR_BTN = 'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs outline-hidden transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted [&_svg]:size-3';
const DIVIDER = 'mx-1 h-4 w-px bg-border';

/**
 * 选中列表的开合：有选中就开；清空后保持挂载 200ms 播退场，这段时间里沿用最后一次非空的选中，
 * 浮条上的按钮不会在下沉途中变样。
 */
function useKeptSelection<T>(list: T[]): { mounted: boolean; state: PresenceState; shown: T[] } {
  const open = list.length > 0;
  const { mounted, state } = usePresence(open, MOTION.exitPanel);
  const [kept, setKept] = useState(list);
  if (open && kept !== list) setKept(list);
  return { mounted, state, shown: open ? list : kept };
}

/** 浮条外壳：动作 | ×（不报选了几个） */
export function BarShell({ onClear, state = 'open', children }: { onClear: () => void; state?: PresenceState; children: ReactNode }) {
  const { t } = useTranslation('feeds');
  return (
    <div
      role="toolbar"
      aria-label={t('bulk.label')}
      data-state={state}
      className="motion-rise absolute bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-border bg-background py-1.5 pr-1.5 pl-1.5 text-xs whitespace-nowrap shadow-float"
    >
      {children}
      <span aria-hidden="true" className={DIVIDER} />
      <button
        type="button"
        aria-label={t('bulk.clear')}
        title={t('bulk.clear')}
        onClick={onClear}
        className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

export function FeedBulkBar({ feeds: selectedFeeds, folders, onClear, onUnsubscribe }: {
  /** 勾选的订阅源（按表格可见顺序） */
  feeds: Feed[];
  folders: FeedFolder[];
  onClear: () => void;
  onUnsubscribe: (feeds: Feed[]) => void;
}) {
  const { t } = useTranslation('feeds');
  const [moving, setMoving] = useState(false);
  const { mounted, state, shown: feeds } = useKeptSelection(selectedFeeds);
  if (!mounted) return null;

  const ids = feeds.map(feed => feed.id);
  const allPaused = feeds.every(feed => !feed.enabled);
  const topics = new Set(feeds.map(feed => feedFolderOf(feed, folders)));
  const current = topics.size === 1 ? [...topics][0] : undefined;
  const run = (action: (ids: string[]) => Promise<void>) => { onClear(); void action(ids); };

  return (
    <BarShell onClear={onClear} state={state}>
      <TopicPicker
        folders={folders}
        current={current}
        open={moving}
        onOpenChange={setMoving}
        onPick={folderId => run(selected => moveFeeds(selected, folderId))}
        onCreate={name => run(selected => createTopicAndMove(selected, name))}
        onRename={renameTopic}
        onDelete={folderId => void deleteTopic(folderId)}
        side="top"
        trigger={<button type="button" className={BAR_BTN}><FolderInput className="size-3" />{t('bulk.moveTo')}</button>}
      />
      <button type="button" className={BAR_BTN} onClick={() => run(toggleFeedsPaused)}>
        {allPaused ? <Play className="size-3" /> : <Pause className="size-3" />}{allPaused ? t('bulk.resume') : t('bulk.pause')}
      </button>
      <button
        type="button"
        className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/8')}
        onClick={() => onUnsubscribe(feeds)}
      >
        <Trash2 className="size-3" />{t('discover.unsubscribe')}
      </button>
    </BarShell>
  );
}

export function FeedItemBulkBar({ itemIds: selectedIds, onClear }: {
  /** 勾选的消息 id（按表格可见顺序） */
  itemIds: string[];
  onClear: () => void;
}) {
  const { t } = useTranslation('feeds');
  const { mounted, state, shown: itemIds } = useKeptSelection(selectedIds);
  if (!mounted) return null;
  const run = (action: (ids: string[]) => Promise<unknown>) => { const ids = itemIds; onClear(); void action(ids); };
  return (
    <BarShell onClear={onClear} state={state}>
      <button type="button" className={BAR_BTN} onClick={() => run(markItemsSeen)}>
        <CheckCheck className="size-3" />{t('bulk.markSeen')}
      </button>
      <button type="button" className={BAR_BTN} onClick={() => run(collectItems)}>
        <Bookmark className="size-3" />{t('collect.collect')}
      </button>
      <button
        type="button"
        className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/8')}
        onClick={() => run(deleteItems)}
      >
        <Trash2 className="size-3" />{t('bulk.delete')}
      </button>
    </BarShell>
  );
}
