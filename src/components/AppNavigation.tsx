import { Tabs } from '@base-ui/react/tabs';
import { Settings } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';

export type TabKey = 'questions' | 'library' | 'output';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'questions', label: '主题' },
  { key: 'library', label: '书库' },
  { key: 'output', label: '输出' },
];

/** ReUI c-tabs-7（base-nova）：line Tabs + 数量徽标，适配现有导航栈与主题变量。 */
export function AppNavigation({ active, onSelect, onOpenSettings, immersive }: {
  active: TabKey;
  onSelect: (tab: TabKey) => void;
  onOpenSettings: () => void;
  immersive: boolean;
}) {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);
  const error = useWikiIndexStore(s => s.error);
  // 主题与看板共用可信索引；书库和输出列表没有同口径的可靠加载标志，省略徽标。
  const topicCount = root && indexedRoot === root && !loading && !error && !index.readFailures.length
    ? index.byType.question.length
    : undefined;

  return (
    <header hidden={immersive} data-tauri-drag-region className="shrink-0 border-b border-border/50 select-none">
      {/* 左右等宽留白保证 Tabs 按窗口居中，左侧 96px 让开 macOS 红绿灯。 */}
      <div data-tauri-drag-region className="grid h-14 grid-cols-[minmax(96px,1fr)_auto_minmax(96px,1fr)] items-center">
        <div data-tauri-drag-region />
        <Tabs.Root value={active}>
          <Tabs.List aria-label="主导航" activateOnFocus={false} className="inline-flex h-8 w-fit items-center justify-center gap-1 bg-transparent p-0.5 text-muted-foreground">
            {TABS.map(tab => (
              <Tabs.Tab
                key={tab.key}
                id={`app-tab-${tab.key}`}
                value={tab.key}
                aria-controls="app-page-panel"
                // 点击当前 Tab 也要从详情回列表；先交给 App 检查未保存状态再更新选中项。
                onClick={() => onSelect(tab.key)}
                className="relative inline-flex h-full items-center justify-center gap-2 rounded-md border-0 bg-transparent px-3 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:text-foreground after:absolute after:inset-x-0 after:-bottom-1 after:h-0.5 after:bg-foreground after:opacity-0 after:transition-opacity data-active:after:opacity-100"
              >
                {tab.label}
                {tab.key === 'questions' && topicCount !== undefined && (
                  <Badge variant="secondary" className="h-5 rounded-sm border-0 bg-primary/10 px-1.5 text-[11px] text-primary tabular-nums">
                    {topicCount}
                  </Badge>
                )}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.Root>
        <div data-tauri-drag-region className="flex justify-end pr-3">
          <Tooltip>
            <TooltipTrigger
              aria-label="API 设置"
              onClick={onOpenSettings}
              className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Settings className="size-4" />
            </TooltipTrigger>
            <TooltipContent>API 设置</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
