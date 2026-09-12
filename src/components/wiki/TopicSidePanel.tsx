import { useRef, type ReactNode } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { FolderOpen, Network, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

export type TopicPanelTab = 'materials' | 'relations';

/** 主题辅助区：资料保留挂载，地图仅在可见时提供挂载槽。 */
export function TopicSidePanel({ tab, onTabChange, collapsed, onCollapsedChange, compact, materials, relations }: {
  tab: TopicPanelTab;
  onTabChange: (tab: TopicPanelTab) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  compact?: boolean;
  materials: ReactNode;
  relations: ReactNode;
}) {
  const collapseButton = useRef<HTMLButtonElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const toggleCollapsed = () => {
    onCollapsedChange(!collapsed);
    requestAnimationFrame(() => (collapsed ? collapseButton : expandButton).current?.focus());
  };

  return (
    <aside aria-label="主题资料与关系" className={cn(
      // 底色跟全局侧栏同一档（--sidebar）：两栏并排不再差一格灰，靠右边那条 1px 分隔线分开
      'shrink-0 bg-sidebar',
      compact ? 'w-full border-b border-border/40' : 'h-full border-r border-border/40',
      !compact && (collapsed ? 'w-12' : 'w-[288px]'),
    )}>
      <div hidden={!collapsed} className="p-2">
        <Button ref={expandButton} variant="ghost" size="icon-sm" title="展开资料与关系" aria-label="展开资料与关系" aria-expanded={false} onClick={toggleCollapsed}>
          <PanelLeftOpen />
        </Button>
      </div>
      <Tabs.Root hidden={collapsed} value={tab} onValueChange={value => onTabChange(value as TopicPanelTab)} className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 pt-4 pb-3">
          <Tabs.List aria-label="主题辅助视图" className="flex h-9 min-w-0 flex-1 items-center gap-1 rounded-lg border border-border/60 bg-sidebar-accent p-1">
            <Tabs.Tab value="materials" className="flex h-full flex-1 items-center justify-center gap-1.5 rounded-md text-[13px] text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-sm focus-visible:outline-2 focus-visible:outline-ring">
              <FolderOpen className="size-4" />资料
            </Tabs.Tab>
            <Tabs.Tab value="relations" className="flex h-full flex-1 items-center justify-center gap-1.5 rounded-md text-[13px] text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-sm focus-visible:outline-2 focus-visible:outline-ring">
              <Network className="size-4" />关系
            </Tabs.Tab>
          </Tabs.List>
          <Button ref={collapseButton} variant="ghost" size="icon-sm" title="收起资料与关系" aria-label="收起资料与关系" aria-expanded={true} onClick={toggleCollapsed}>
            <PanelLeftClose />
          </Button>
        </div>
        <ScrollArea className={cn('min-h-0 flex-1', compact && 'max-h-72 [&_[data-slot=scroll-area-viewport]]:max-h-72')}>
          <Tabs.Panel value="materials" keepMounted className="px-3 pb-5 outline-none">
            {materials}
          </Tabs.Panel>
          <Tabs.Panel value="relations" keepMounted className="space-y-4 px-3 pb-5 outline-none">
            {!collapsed && tab === 'relations' && relations}
          </Tabs.Panel>
        </ScrollArea>
      </Tabs.Root>
    </aside>
  );
}
