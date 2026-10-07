/**
 * FeedRowMenu — 订阅源表格行尾的「⋯」（订阅页表格化方案 §6）。
 *
 * 标记已看（这个源有未看才出现）/ 移动到…（TopicPicker）/ 暂停更新·恢复更新 / 拉取频率（子菜单四档，当前档打勾）/
 * 重命名（行内改名，交给表格）/ 取消订阅（交给页面的确认框）。菜单与选择器都 portal 出去，不会被表格的横向滚动裁掉。
 *
 * 「移动到…」与「重命名」要把焦点交给别处（选择器的输入框 / 行内改名框）：等菜单彻底关完（onOpenChangeComplete）
 * 再打开，且菜单不把焦点还给 ⋯——菜单开着时焦点被它圈住，早一步打开的输入框会被抢走焦点、当场失焦提交。
 */
import { useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInboxStore } from '@/stores/inboxStore';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { INTERVALS } from './FeedManagerPane';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, markFeedsSeen, moveFeeds, toggleFeedsPaused } from './feedActions';

export function FeedRowMenu({ feed, folderId, folders, hasUnseen, onRename, onUnsubscribe }: {
  feed: Feed;
  /** 所在主题（null = 未分类） */
  folderId: string | null;
  folders: FeedFolder[];
  hasUnseen: boolean;
  onRename: () => void;
  onUnsubscribe: () => void;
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
    <div ref={anchor} className="flex w-full justify-center">
      <DropdownMenu onOpenChange={open => { if (open) { after.current = null; keepFocus.current = false; } }} onOpenChangeComplete={onMenuClosed}>
        <DropdownMenuTrigger
          render={(
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              title="更多操作"
              aria-label={`更多操作：${feed.title}`}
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
