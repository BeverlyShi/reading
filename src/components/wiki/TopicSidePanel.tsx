import { useRef, type ReactNode } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { Folder, PanelLeft, Share2 } from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

export type TopicPanelTab = 'materials' | 'relations';

/** .seg button */
const SEG_TAB = 'flex h-full flex-1 items-center justify-center gap-1.5 rounded-md text-[13px] text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-[0_1px_2px_rgba(0,0,0,.08)] focus-visible:outline-2 focus-visible:outline-ring';
/** .icon-btn */
const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-black/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

/**
 * 主题工作区左栏（照原型 views.css 的 `.ws-left`）：宽 296、灰底、右边框；顶部「资料 | 关系」分段 + 收起按钮，
 * 收起后是 46px 窄条，只剩展开按钮。资料保留挂载，地图仅在可见时提供挂载槽。
 */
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
      'shrink-0 bg-muted',
      compact ? 'w-full border-b border-border' : 'flex h-full min-h-0 flex-col border-r border-border/70',
      !compact && (collapsed ? 'w-[46px] items-center' : 'w-[296px]'),
    )}>
      <div hidden={!collapsed} className="pt-3">
        <button ref={expandButton} type="button" title="展开左栏" aria-label="展开左栏" aria-expanded={false} onClick={toggleCollapsed} className={ICON_BTN}>
          <PanelLeft className="size-4" />
        </button>
      </div>
      <Tabs.Root hidden={collapsed} value={tab} onValueChange={value => onTabChange(value as TopicPanelTab)} className="flex h-full min-h-0 w-full flex-col">
        <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-3 pb-2">
          <Tabs.List aria-label="主题辅助视图" className="flex h-8 min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-black/[0.035] bg-muted p-[3px]">
            <Tabs.Tab value="materials" className={SEG_TAB}>
              <Folder className="size-3.5" />资料
            </Tabs.Tab>
            <Tabs.Tab value="relations" className={SEG_TAB}>
              <Share2 className="size-3.5" />关系
            </Tabs.Tab>
          </Tabs.List>
          <button ref={collapseButton} type="button" title="收起左栏" aria-label="收起左栏" aria-expanded={true} onClick={toggleCollapsed} className={ICON_BTN}>
            <PanelLeft className="size-[15px]" />
          </button>
        </div>
        <ScrollArea className={cn('min-h-0 flex-1', compact && 'max-h-72 [&_[data-slot=scroll-area-viewport]]:max-h-72')}>
          <Tabs.Panel value="materials" keepMounted className="px-2 pb-7 outline-none">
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
