/**
 * InboxSidebar — 左栏订阅源筛选器。
 *
 * 它只是筛选器，不是导航：点一个源只改主区的过滤条件，不换页（PRD §3.2）。
 * 用 shadcn Sidebar 的 Group/Menu/MenuButton/MenuBadge 拼，选中态是浅灰底深字，
 * 今日新增数用灰 pill——收件箱整体中性灰白，钴蓝留给正文链接和主按钮。
 */
import { useState } from 'react';
import { Inbox, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem,
} from '@/components/ui/sidebar';
import { useInboxStore } from '@/stores/inboxStore';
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

export function InboxSidebar({ feeds, todayCounts, selectedFeedId, onSelect, onOpenManager }: {
  feeds: Feed[];
  /** feedId → 今天新到的条数。 */
  todayCounts: Map<string, number>;
  selectedFeedId: string | null;
  onSelect: (feedId: string | null) => void;
  onOpenManager: () => void;
}) {
  // TODO 批2 移到 FeedManagerPage：现在还没有管理页，先留个能把源加进来的口子，否则没法验收。
  const addFeedByUrl = useInboxStore(s => s.addFeedByUrl);
  const [draftUrl, setDraftUrl] = useState('');
  const [adding, setAdding] = useState(false);

  const addFeed = async () => {
    const url = draftUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    try {
      const feed = await addFeedByUrl(url);
      setDraftUrl('');
      toast.success(`已订阅《${feed.title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '订阅失败，请重试');
    } finally {
      setAdding(false);
    }
  };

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
      <div className="shrink-0 space-y-2 border-t border-border/40 p-2">
        <Button variant="ghost" size="sm" className="w-full justify-start font-normal" onClick={onOpenManager}>
          <Settings2 className="text-muted-foreground" />管理订阅源
        </Button>
        {/* TODO 批2 移到 FeedManagerPage */}
        <div className="flex gap-1.5">
          <Input
            value={draftUrl}
            onChange={e => setDraftUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void addFeed(); }}
            placeholder="贴一个网址或订阅地址"
            aria-label="添加订阅源"
            className="h-8 bg-background text-[13px]"
          />
          <Button size="sm" variant="outline" disabled={adding || !draftUrl.trim()} onClick={() => void addFeed()}>
            {adding ? '添加中' : '添加'}
          </Button>
        </div>
      </div>
    </aside>
  );
}
