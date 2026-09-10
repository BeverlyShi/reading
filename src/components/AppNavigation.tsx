import { Tabs } from '@base-ui/react/tabs';
import { BookOpen, Settings } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';
import { useInboxStore } from '@/stores/inboxStore';

export type TabKey = 'inbox' | 'questions' | 'library';

// 从左到右就是内容流过用户的方向：收件箱 → 资料库 → 主题（PRD §3.1）。
const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'inbox', label: '收件箱' },
  { key: 'library', label: '资料库' },
  { key: 'questions', label: '主题' },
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
  // 主题与看板共用可信索引；资料库列表没有同口径的可靠加载标志，省略徽标。
  const topicCount = root && indexedRoot === root && !loading && !error && !index.readFailures.length
    ? index.byType.question.length
    : undefined;
  // 未读资料红点（见迁移 v100）：selector 直接返回 boolean，避免每次渲染拿到新数组引用。
  // books 在主题页与资料库页都会 loadBooks，所以停在主题 tab 上也能亮。
  const hasUnread = useBookStore(s => s.books.some(b => b.firstOpenedAt == null));
  // 收件箱红点（技术方案 §5.3）：今天拉到且还没看的条数 > 0。与资料库那颗是两个独立计数，
  // 一个说「今天有新到的没扫」，一个说「收了没读」，互不影响。
  const hasNewInboxItems = useInboxStore(s => s.unseenTodayCount > 0);

  return (
    <header hidden={immersive} data-tauri-drag-region className="shrink-0 border-b border-border/50 select-none">
      {/* 红绿灯与 Tab 共用水平中线；右侧依次为设置与品牌。 */}
      <div data-tauri-drag-region className="flex h-14 items-center gap-6 pl-24 pr-3">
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
                {tab.key === 'library' && hasUnread && (
                  <span role="img" aria-label="有未读资料" className="size-1.5 rounded-full bg-red-500" />
                )}
                {tab.key === 'inbox' && hasNewInboxItems && (
                  <span role="img" aria-label="有新到内容" className="size-1.5 rounded-full bg-red-500" />
                )}
                {tab.key === 'questions' && topicCount !== undefined && (
                  <Badge variant="secondary" className="h-5 rounded-sm border-0 bg-primary/10 px-1.5 text-[11px] text-primary tabular-nums">
                    {topicCount}
                  </Badge>
                )}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.Root>
        <div data-tauri-drag-region className="flex flex-1 items-center justify-end gap-4">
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
          <div data-tauri-drag-region className="flex shrink-0 items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-md bg-foreground text-background">
              <BookOpen aria-hidden="true" className="size-4" />
            </span>
            <span data-tauri-drag-region className="text-sm font-semibold">深读</span>
          </div>
        </div>
      </div>
    </header>
  );
}
