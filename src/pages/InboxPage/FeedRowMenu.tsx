/**
 * FeedRowMenu — 订阅源表格行尾的「⋯」，只筛了一个订阅源时工具条上「管理这个订阅源」的 ⋯ 也是它
 * （订阅页表格化方案 §6、批 4 第 5 条）。
 *
 * 标记已看（这个源有未看才出现）/ 移动到…（TopicPicker）/ 暂停更新·恢复更新 / 拉取频率（子菜单四档，当前档打勾）/
 * 重命名（交给调用方：表格行就地换成 RenameInput，工具条上弹 RenameFeedDialog）/ 取消订阅（交给页面，立即生效、带撤销）。菜单与选择器都 portal 出去，不会被表格的横向滚动裁掉。
 *
 * 「移动到…」与「重命名」要把焦点交给别处（选择器的输入框 / 行内改名框）：等菜单彻底关完（onOpenChangeComplete）
 * 再打开，且菜单不把焦点还给 ⋯——菜单开着时焦点被它圈住，早一步打开的输入框会被抢走焦点、当场失焦提交。
 */
import { useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInboxStore } from '@/stores/inboxStore';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, markFeedsSeen, moveFeeds, toggleFeedsPaused } from './feedActions';

/** 拉取频率的四档（技术方案 §六）：值是 interval_min，直接落库。 */
export const INTERVALS: Array<{ value: string; label: string }> = [
  { value: '15', label: '15 分钟' },
  { value: '60', label: '1 小时' },
  { value: '360', label: '6 小时' },
  { value: '1440', label: '1 天' },
];

/** 名字就地改：菜单点「重命名」才把源名换成输入框，回车或失焦落库，Esc 原样退回。 */
export function RenameInput({ feed, onDone, className }: { feed: Feed; onDone: () => void; className?: string }) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const [draft, setDraft] = useState(feed.title);
  const cancelled = useRef(false);

  const commit = () => {
    if (cancelled.current) return;
    const next = draft.trim();
    if (next && next !== feed.title) void updateFeed(feed.id, { title: next });
    onDone();
  };

  return (
    <Input
      autoFocus
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onFocus={e => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') { cancelled.current = true; onDone(); }
      }}
      aria-label={`订阅源名称：${feed.title}`}
      className={cn('h-7 bg-background px-1.5 text-sm font-medium', className)}
    />
  );
}

/** 改名小弹窗：工具条上的 ⋯ 没有就地可换的源名，改名在这里做。回车或「保存」落库（trim 后为空或没变不改）。 */
export function RenameFeedDialog({ feed, onClose }: { feed: Feed | null; onClose: () => void }) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const [draft, setDraft] = useState('');
  const [shownFor, setShownFor] = useState<string | null>(null);
  // 每次打开都把草稿换成那个源当前的名字（渲染期间同步，不走 effect）
  const openFor = feed?.id ?? null;
  if (openFor !== shownFor) { setShownFor(openFor); if (feed) setDraft(feed.title); }

  const commit = () => {
    if (!feed) return;
    const next = draft.trim();
    if (next && next !== feed.title) void updateFeed(feed.id, { title: next });
    onClose();
  };

  return (
    <Dialog open={!!feed} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>重命名订阅源</DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onFocus={e => e.currentTarget.select()}
          onKeyDown={e => { if (e.key === 'Enter') commit(); }}
          aria-label="订阅源名称"
          className="h-9 bg-background"
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button disabled={!draft.trim()} onClick={commit}>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function FeedRowMenu({ feed, folderId, folders, hasUnseen, onRename, onUnsubscribe, triggerLabel, className }: {
  feed: Feed;
  /** 所在主题（null = 未分类） */
  folderId: string | null;
  folders: FeedFolder[];
  hasUnseen: boolean;
  onRename: () => void;
  onUnsubscribe: () => void;
  /** ⋯ 的 title / aria-label；缺省「更多操作」（aria 带上源名） */
  triggerLabel?: string;
  /** 外层容器（选择器的锚点）；缺省撑满表格那一格、居中 */
  className?: string;
}) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const anchor = useRef<HTMLDivElement>(null);
  /** 等菜单关完再做的那件事 */
  const after = useRef<'move' | 'rename' | null>(null);
  /** 这次关菜单不把焦点还给 ⋯（与 after 分开记：两个回调谁先跑没有保证） */
  const keepFocus = useRef(false);
  const [picking, setPicking] = useState(false);

  const onMenuClosed = (open: boolean) => {
    if (open) return;
    const next = after.current;
    after.current = null;
    if (next === 'move') setPicking(true);
    else if (next === 'rename') onRename();
  };

  return (
    <div ref={anchor} className={cn('flex w-full justify-center', className)}>
      <DropdownMenu onOpenChange={open => { if (open) { after.current = null; keepFocus.current = false; } }} onOpenChangeComplete={onMenuClosed}>
        <DropdownMenuTrigger
          render={(
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              title={triggerLabel ?? '更多操作'}
              aria-label={triggerLabel ?? `更多操作：${feed.title}`}
            />
          )}
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-40" finalFocus={() => !keepFocus.current}>
          {hasUnseen && (
            <>
              <DropdownMenuItem onClick={() => void markFeedsSeen([feed.id])}>标记已看</DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onClick={() => { after.current = 'move'; keepFocus.current = true; }}>移动到…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void toggleFeedsPaused([feed.id])}>
            {feed.enabled ? '暂停更新' : '恢复更新'}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>拉取频率</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={String(feed.intervalMin)}
                onValueChange={(value: string) => void updateFeed(feed.id, { intervalMin: Number(value) })}
              >
                {INTERVALS.map(interval => (
                  <DropdownMenuRadioItem key={interval.value} value={interval.value}>{interval.label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onClick={() => { after.current = 'rename'; keepFocus.current = true; }}>重命名</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onUnsubscribe}>取消订阅</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <TopicPicker
        folders={folders}
        current={folderId}
        open={picking}
        onOpenChange={setPicking}
        onPick={target => void moveFeeds([feed.id], target)}
        onCreate={name => void createTopicAndMove([feed.id], name)}
        anchor={anchor}
        align="end"
      />
    </div>
  );
}
