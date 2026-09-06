/**
 * NavRail — 四 tab 应用壳的左侧导航栏（问题导向知识库 · 批 1a，输出 tab 见输出批 1）
 *
 * 左栏退回纯导航：问题 / 书库 / 资料 / 输出四项，内容全部在正文区展开——没有计数、没有分类、
 * 没有搜索框，也不再可拖调宽。展开 200px（图标+名字）/ 收起 80px（只图标，hover 出名字），
 * 收起态由外壳（App）持有并落 localStorage。
 * 顶部品牌区、底部设置入口从退役的 LibrarySidebar 原样搬过来。
 */

import { FolderOpen, Library, MessageCircleQuestion, PanelLeftClose, PanelLeftOpen, PenLine, Settings } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type TabKey = 'questions' | 'library' | 'materials' | 'output';

/** 两态宽度只有这一处字面量：外壳按收起态写成 :root 上的 --nav-rail-w，本栏与浮层都吃它 */
export const NAV_RAIL_WIDTH = { collapsed: 80, expanded: 200 } as const;

const TABS: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'questions', label: '问题', icon: MessageCircleQuestion },
  { key: 'library', label: '书库', icon: Library },
  { key: 'materials', label: '资料', icon: FolderOpen },
  { key: 'output', label: '输出', icon: PenLine },
];

export function NavRail({ collapsed, onToggleCollapse, active, onSelect, onOpenSettings }: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  /** 当前高亮的 tab：停在阅读/wiki 详情时取栈里最近的那个 tab（见 App） */
  active: TabKey;
  onSelect: (tab: TabKey) => void;
  onOpenSettings: () => void;
}) {
  return (
    <aside
      style={{ width: `var(--nav-rail-w, ${collapsed ? NAV_RAIL_WIDTH.collapsed : NAV_RAIL_WIDTH.expanded}px)` }}
      className="h-full shrink-0 flex flex-col overflow-hidden border-r border-border bg-background select-none transition-[width] duration-200"
    >
      {/* 品牌区：pt-8 让开 macOS overlay 标题栏的红绿灯（窗口左上约 78×28）；
          折叠态宽 80 也是为此——把红绿灯整个装进侧边栏，不压到右侧分割线 */}
      <div
        data-tauri-drag-region
        className={cn('flex items-center gap-2 pb-2 shrink-0', collapsed ? 'pt-9 px-2 justify-center' : 'pt-8 px-3')}
      >
        {!collapsed && <div className="flex-1 min-w-0 text-base font-semibold truncate">深度阅读器</div>}
        <Tooltip>
          <TooltipTrigger
            onClick={onToggleCollapse}
            className={cn(
              'shrink-0 flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors',
              collapsed ? 'w-11 h-11 rounded-lg' : 'w-7 h-7 rounded-md',
            )}
          >
            {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-4 w-4" />}
          </TooltipTrigger>
          <TooltipContent side={collapsed ? 'right' : 'bottom'}>{collapsed ? '展开导航' : '收起导航'}</TooltipContent>
        </Tooltip>
      </div>

      <nav className={cn('flex-1 min-h-0 flex flex-col py-2 px-2', collapsed ? 'gap-2 items-center' : 'gap-1')}>
        {TABS.map(tab => {
          const Icon = tab.icon;
          const on = active === tab.key;
          const tone = on
            ? 'bg-primary/10 text-primary font-semibold'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground';
          if (collapsed) {
            return (
              <Tooltip key={tab.key}>
                <TooltipTrigger
                  onClick={() => onSelect(tab.key)}
                  className={cn('w-11 h-11 shrink-0 flex items-center justify-center rounded-lg transition-colors', tone)}
                >
                  <Icon className="h-5 w-5" />
                </TooltipTrigger>
                <TooltipContent side="right">{tab.label}</TooltipContent>
              </Tooltip>
            );
          }
          return (
            <button
              key={tab.key}
              onClick={() => onSelect(tab.key)}
              className={cn(
                'w-full h-9 shrink-0 flex items-center gap-2.5 px-2.5 rounded-lg text-[13px] transition-colors',
                tone,
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 底部条：设置（沿用旧侧栏的位置与图标） */}
      <div className={cn('h-9 shrink-0 flex items-center border-t border-border', collapsed ? 'justify-center px-1' : 'px-2')}>
        <Tooltip>
          <TooltipTrigger
            onClick={onOpenSettings}
            className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <Settings className="h-4 w-4" />
          </TooltipTrigger>
          <TooltipContent side={collapsed ? 'right' : 'top'}>API 设置</TooltipContent>
        </Tooltip>
      </div>
    </aside>
  );
}
