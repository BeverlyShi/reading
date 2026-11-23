/**
 * FeedRowMenu — 管理订阅表格行尾的「⋯」（订阅页表格化方案 §6；订阅页动态与管理订阅方案批 3 沿用）。
 *
 * 标记已看（这个源有未看才出现）/ 移动到…（TopicPicker）/ 暂停更新·恢复更新 / 拉取频率（子菜单四档，当前档打勾）/
 * 显示转推（只有 X 账号订阅有：勾选状态存在订阅地址的 ?reposts=1 上，切换后立刻重拉一次）/
 * 重命名（交给调用方：表格行就地换成 RenameInput）/ 取消订阅（交给页面，立即生效、带撤销）。菜单与选择器都 portal 出去，不会被表格的横向滚动裁掉。
 *
 * 「移动到…」与「重命名」要把焦点交给别处（选择器的输入框 / 行内改名框）：等菜单彻底关完（onOpenChangeComplete）
 * 再打开，且菜单不把焦点还给 ⋯——菜单开着时焦点被它圈住，早一步打开的输入框会被抢走焦点、当场失焦提交。
 */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Ellipsis } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInboxStore } from '@/stores/inboxStore';
import { isXAccountFeedUrl, xFeedShowsReposts, xFeedUrl, xHandleOf } from '@/services/feed/platformFeeds';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, markFeedsSeen, moveFeeds, toggleFeedsPaused } from './feedActions';

const interval = (value: string, key: 'm15' | 'h1' | 'h6' | 'd1') => ({
  value,
  get label() { return i18n.t(`feeds:rowMenu.intervals.${key}`); },
});

/** 拉取频率的四档（技术方案 §六）：值是 interval_min，直接落库；label 按当前界面语言取。 */
export const INTERVALS: Array<{ value: string; readonly label: string }> = [
  interval('15', 'm15'),
  interval('60', 'h1'),
  interval('360', 'h6'),
  interval('1440', 'd1'),
];

/** 名字就地改：菜单点「重命名」才把源名换成输入框，回车或失焦落库，Esc 原样退回。 */
export function RenameInput({ feed, onDone, className }: { feed: Feed; onDone: () => void; className?: string }) {
  const { t } = useTranslation('feeds');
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
      aria-label={t('rowMenu.nameAria', { title: feed.title })}
      className={cn('h-6 bg-background px-1.5 text-xs', className)}
    />
  );
}

export function FeedRowMenu({ feed, folderId, folders, hasUnseen, onRename, onUnsubscribe }: {
  feed: Feed;
  /** 所在主题（null = 未分类） */
  folderId: string | null;
  folders: FeedFolder[];
  hasUnseen: boolean;
  onRename: () => void;
  onUnsubscribe: () => void;
}) {
  const { t } = useTranslation('feeds');
  const updateFeed = useInboxStore(s => s.updateFeed);
  const retryFeed = useInboxStore(s => s.retryFeed);
  const anchor = useRef<HTMLDivElement>(null);
  /** 等菜单关完再做的那件事 */
  const after = useRef<'move' | 'rename' | null>(null);
  /** 这次关菜单不把焦点还给 ⋯（与 after 分开记：两个回调谁先跑没有保证） */
  const keepFocus = useRef(false);
  const [picking, setPicking] = useState(false);

  // 转推开关只认账号页地址：rsshub 推特路由没有这个开关（照旧不显示转推）
  const xHandle = isXAccountFeedUrl(feed.url) ? xHandleOf(feed.url) : null;
  const showsReposts = xHandle ? xFeedShowsReposts(feed.url) : false;
  /** 改地址就是改开关；已拉到的条目不动（guid 不变，转推按新开关下一轮补进来），改完立刻拉一次 */
  const toggleReposts = async () => {
    if (!xHandle) return;
    // 换了地址就是换了一份内容：上一份的条件请求头不能再带
    await updateFeed(feed.id, { url: xFeedUrl(xHandle, { reposts: !showsReposts }), etag: null, lastModified: null });
    await retryFeed(feed.id);
  };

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
              className="size-6 text-muted-foreground"
              title={t('rowMenu.more')}
              aria-label={t('rowMenu.moreAria', { title: feed.title })}
            />
          )}
        >
          <Ellipsis className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-40" finalFocus={() => !keepFocus.current}>
          {hasUnseen && (
            <>
              <DropdownMenuItem onClick={() => void markFeedsSeen([feed.id])}>{t('bulk.markSeen')}</DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onClick={() => { after.current = 'move'; keepFocus.current = true; }}>{t('bulk.moveTo')}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void toggleFeedsPaused([feed.id])}>
            {feed.enabled ? t('bulk.pause') : t('bulk.resume')}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t('rowMenu.interval')}</DropdownMenuSubTrigger>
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
          {xHandle && (
            <DropdownMenuCheckboxItem checked={showsReposts} onCheckedChange={() => void toggleReposts()}>
              {t('rowMenu.showReposts')}
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuItem onClick={() => { after.current = 'rename'; keepFocus.current = true; }}>{t('rowMenu.rename')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onUnsubscribe}>{t('discover.unsubscribe')}</DropdownMenuItem>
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
