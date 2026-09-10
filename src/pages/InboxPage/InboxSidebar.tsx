/**
 * InboxSidebar — 左栏订阅源筛选器。
 *
 * 它只是筛选器，不是导航：点一个源只改主区的过滤条件，不换页（PRD §3.2）。
 * 用 shadcn Sidebar 的 Group/Menu/MenuButton/MenuBadge 拼，选中态是浅灰底深字，
 * 今日新增数用灰 pill——收件箱整体中性灰白，钴蓝留给正文链接和主按钮。
 */
import { Inbox, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import type { Feed } from '@/services/feed/types';
import { FeedAvatar } from './InboxItemRow';

function CountBadge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <SidebarMenuBadge className="static ml-auto rounded-4xl bg-muted px-1.5 text-[11px] text-muted-foreground">
      {count}
    </SidebarMenuBadge>
  );
}

export function InboxSidebar({ feeds, todayCounts, selectedFeedId, managerActive, onSelect, onOpenManager }: {
  feeds: Feed[];
  /** feedId → 今天新到的条数。 */
  todayCounts: Map<string, number>;
  /** 管理视图下不给（undefined = 一项都不高亮，选中态归「管理订阅源」）。 */
  selectedFeedId?: string | null;
  managerActive?: boolean;
  onSelect: (feedId: string | null) => void;
  onOpenManager: () => void;
}) {
  const total = [...todayCounts.values()].reduce((sum, n) => sum + n, 0);

  return (
    <aside aria-label="订阅源" className="flex h-full w-[248px] shrink-0 flex-col border-r border-border/40 bg-sidebar max-sm:h-auto max-sm:max-h-[40%] max-sm:w-full max-sm:border-r-0 max-sm:border-b">
      <ScrollArea className="min-h-0 flex-1 px-1 pt-3">
        <SidebarGroup>
          <SidebarGroupLabel>订阅源</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={selectedFeedId === null}
                  onClick={() => onSelect(null)}
                >
                  <Inbox className="text-muted-foreground" />
                  <span className="truncate">全部</span>
                  <CountBadge count={total} />
                </SidebarMenuButton>
              </SidebarMenuItem>
              {feeds.map(feed => (
                <SidebarMenuItem key={feed.id}>
                  <SidebarMenuButton
                    isActive={selectedFeedId === feed.id}
                    onClick={() => onSelect(feed.id)}
                    title={feed.title}
                  >
                    <FeedAvatar feed={feed} className="size-4 rounded-sm text-[9px]" />
                    <span className={cn('truncate', feed.failCount >= 3 && 'text-destructive')}>{feed.title}</span>
                    <CountBadge count={todayCounts.get(feed.id) ?? 0} />
                  </SidebarMenuButton>
                </SidebarMenuItem>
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
    </aside>
  );
}
