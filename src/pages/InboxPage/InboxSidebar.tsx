/**
 * InboxSidebar — 左栏订阅源筛选器。
 *
 * 它只是筛选器，不是导航：点一个源只改主区的过滤条件，不换页（PRD §3.2）。
 * 用 shadcn Sidebar 的 Group/Menu/MenuButton 拼，选中态是浅灰底深字；右侧不报数字，
 * 只有一颗红点说「这个源还有没看的」——收件箱是流水不是账本，看数字容易被逼着清零。
 *
 * 每行的三点菜单（悬停出现，选中的那行常显）把「清未看 / 改频率 / 暂停 / 取消关注」
 * 就地做完，不必绕去管理页。
 */
import { useState } from 'react';
import { Check, Inbox, MoreHorizontal, Settings2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { useInboxStore } from '@/stores/inboxStore';
import type { Feed } from '@/services/feed/types';
import { FeedAvatar } from './InboxItemRow';
import { INTERVALS } from './FeedManagerPane';
import { DeleteFeedDialog } from './DeleteFeedDialog';

/**
 * 一行一个源：本体是筛选按钮，右边挂三点菜单与红点。
 *
 * 菜单里的「设置…」开的是另一个浮层（菜单点完就关），所以 Popover 的锚点是行里一个
 * 零尺寸的桩，位置对齐三点按钮——浮层从三点那儿落下来。
 */
function FeedRow({ feed, active, hasUnseen, onSelect, onDelete }: {
  feed: Feed;
  active: boolean;
  hasUnseen: boolean;
  onSelect: () => void;
  onDelete: (feed: Feed) => void;
}) {
  const updateFeed = useInboxStore(s => s.updateFeed);
  const markFeedSeen = useInboxStore(s => s.markFeedSeen);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 浮层开着时行保持高亮：焦点已经不在按钮上，光靠 isActive 会闪一下变回普通行。
  const lit = active || menuOpen || settingsOpen;

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        onClick={onSelect}
        title={feed.title}
        className={cn(lit && 'bg-sidebar-accent text-sidebar-accent-foreground')}
      >
        <FeedAvatar feed={feed} className="size-4 rounded-sm text-[9px]" />
        <span className={cn('truncate', feed.failCount >= 3 && 'text-destructive')}>{feed.title}</span>
      </SidebarMenuButton>
      {hasUnseen && (
        <span
          role="img"
          aria-label={`${feed.title}有未看内容`}
          className="pointer-events-none absolute top-1/2 right-2 size-1.5 -translate-y-1/2 rounded-full bg-red-500"
        />
      )}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger render={<SidebarMenuAction
          className="right-5"
          showOnHover={!lit}
          aria-label={`订阅源操作：${feed.title}`}
          title="更多操作"
        />}><MoreHorizontal /></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-40">
          <DropdownMenuItem disabled={!hasUnseen} onClick={() => void markFeedSeen(feed.id)}>
            <Check />全部标记已看
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setSettingsOpen(true)}><Settings2 />设置…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(feed)}>
            <Trash2 />移除关注
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
        <PopoverTrigger
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-none absolute top-4 right-5 size-0"
        />
        <PopoverContent align="end" className="w-[240px] p-3">
          <p className="mb-2.5 truncate text-sm font-medium" title={feed.title}>{feed.title}</p>
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">拉取间隔</span>
            <Select
              value={String(feed.intervalMin)}
              onValueChange={value => { if (typeof value === 'string') void updateFeed(feed.id, { intervalMin: Number(value) }); }}
            >
              <SelectTrigger size="sm" className="w-[104px] shrink-0" aria-label={`拉取间隔：${feed.title}`}>
                <SelectValue>
                  {(value: string | null) => INTERVALS.find(i => i.value === value)?.label ?? '1 小时'}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {INTERVALS.map(interval => (
                  <SelectItem key={interval.value} value={interval.value}>{interval.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">暂停监测</span>
            {/* 库里存的是 enabled，面板上问的是「暂停」，两边正好相反。 */}
            <Switch
              checked={!feed.enabled}
              onCheckedChange={paused => void updateFeed(feed.id, { enabled: !paused })}
              aria-label={`暂停监测：${feed.title}`}
            />
          </div>
        </PopoverContent>
      </Popover>
    </SidebarMenuItem>
  );
}

export function InboxSidebar({ feeds, unseenIds, selectedFeedId, managerActive, onSelect, onOpenManager }: {
  feeds: Feed[];
  /** 还有未看条目的源（红点看它）。 */
  unseenIds: Set<string>;
  /** 管理视图下不给（undefined = 一项都不高亮，选中态归「管理订阅源」）。 */
  selectedFeedId?: string | null;
  managerActive?: boolean;
  onSelect: (feedId: string | null) => void;
  onOpenManager: () => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<Feed | null>(null);

  return (
    <aside aria-label="订阅源" className="flex h-full w-[248px] shrink-0 flex-col border-r border-border/40 bg-sidebar max-sm:h-auto max-sm:max-h-[40%] max-sm:w-full max-sm:border-r-0 max-sm:border-b">
      {/* 「订阅源」这行小标题与主题页资料栏的「资料 / 关系」工具条同一高度：
          pt-4 + h-9（见 TopicSidePanel），组自己的上内边距归零免得再压下去 */}
      <ScrollArea className="min-h-0 flex-1 px-1 pt-4">
        <SidebarGroup className="pt-0">
          <SidebarGroupLabel className="h-9">订阅源</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={selectedFeedId === null}
                  onClick={() => onSelect(null)}
                >
                  <Inbox className="text-muted-foreground" />
                  <span className="truncate">全部</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {feeds.map(feed => (
                <FeedRow
                  key={feed.id}
                  feed={feed}
                  active={selectedFeedId === feed.id}
                  hasUnseen={unseenIds.has(feed.id)}
                  onSelect={() => onSelect(feed.id)}
                  onDelete={setPendingDelete}
                />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </ScrollArea>
      <div className="shrink-0 border-t border-border/40 p-2">
        <Button
          variant="ghost"
          size="sm"
          className={cn('w-full justify-start font-normal', managerActive && 'bg-sidebar-accent text-sidebar-accent-foreground')}
          onClick={onOpenManager}
        >
          <Settings2 className="text-muted-foreground" />管理订阅源
        </Button>
      </div>

      <DeleteFeedDialog feed={pendingDelete} onClose={() => setPendingDelete(null)} />
    </aside>
  );
}
