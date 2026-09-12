/**
 * AppSidebar — 左侧常驻主导航（原顶部 Tab 条整条搬到这儿）。
 *
 * 一级项两个：资料库、主题。资料库自己带一层子项（书架 / 订阅），子项才是真正切屏的那一下——
 * 父项只管收起展开，不高亮也不落屏。顺序仍是内容流过用户的方向（PRD §3.1）。
 *
 * 顶上先空出一条 38px 的拖拽带给 macOS overlay 标题栏的红绿灯：灯在 x≈12–66，
 * 所以折叠态的窄栏也得比 shadcn 默认的 3rem 宽（见 App.tsx 里覆盖的 --sidebar-width-icon）。
 * Windows 有原生标题栏，这一条只留一点点留白。
 *
 * 折叠态按原型把角标降级成图标右上角的小点：订阅那颗红点上浮到资料库图标上，主题的数字变成
 * 一颗 primary 小点。降级是条件渲染不是 CSS 隐藏——两种形态同时挂在 DOM 里读屏会念两遍。
 */
import { useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, Hash, Library, Settings } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { isMac } from '@/lib/platform';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';
import { useInboxStore } from '@/stores/inboxStore';
import { useLibrarySectionStore, type LibrarySection } from '@/stores/librarySectionStore';

export type TabKey = 'questions' | 'library';

/** 折叠态窄栏要放得下红绿灯（x≈12–66），比 shadcn 默认的 3rem 宽 */
export const SIDEBAR_WIDTH_ICON = '4.5rem';

/** 折叠态把一级项收成 32px 方块，靠左右内边距把它摆到窄栏正中（(72-32)/2 = 20px） */
const ICON_INSET = 'group-data-[collapsible=icon]:px-5';

export function AppSidebar({ activeTab, onSelectLibrary, onSelectTopics, onOpenSettings }: {
  activeTab: TabKey;
  onSelectLibrary: (section: LibrarySection) => void;
  onSelectTopics: () => void;
  onOpenSettings: () => void;
}) {
  const { state, setOpen, toggleSidebar } = useSidebar();
  const collapsed = state === 'collapsed';
  // 资料库那层子项默认展开；折叠态点父项先把整条栏展开再摊开子项（同原型）
  const [libOpen, setLibOpen] = useState(true);
  const section = useLibrarySectionStore(s => s.section);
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
  // books 在主题页与资料库页都会 loadBooks，所以停在主题上也能亮。
  const hasUnread = useBookStore(s => s.books.some(b => b.firstOpenedAt == null));
  // 订阅红点（技术方案 §5.3）：今天拉到且还没看的条数 > 0。订阅并进资料库之后两个计数
  // 合用资料库这一颗点——「收了没读」和「今天有新到的没扫」都是资料库里等着你的东西。
  const hasNewInboxItems = useInboxStore(s => s.unseenTodayCount > 0);
  const dot = hasUnread || hasNewInboxItems;
  const libraryActive = activeTab === 'library';

  return (
    <Sidebar collapsible="icon">
      {/* 红绿灯的空带：不画灯，只把这一条让出来并留成拖拽区。非 macOS 没有灯也没有覆盖式标题栏 */}
      {isMac
        ? <div data-tauri-drag-region className="h-[38px] shrink-0" />
        : <div className="h-2 shrink-0" />}
      <SidebarHeader className={ICON_INSET}>
        <div data-tauri-drag-region className="flex h-8 items-center gap-2 overflow-hidden p-0.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
            <BookOpen aria-hidden="true" className="size-4" />
          </span>
          <span className={cn(
            'min-w-0 flex-1 truncate text-sm font-semibold transition-opacity duration-100',
            collapsed && 'opacity-0',
          )}>深读</span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className={ICON_INSET}>
          <SidebarMenu>
            <SidebarMenuItem>
              <Collapsible open={libOpen} onOpenChange={setLibOpen}>
                {/* 父项不落屏也不高亮：它只是「资料库」这一组的开关 */}
                <SidebarMenuButton
                  render={<CollapsibleTrigger />}
                  tooltip="资料库"
                  onClick={() => { if (collapsed) { setOpen(true); setLibOpen(true); } }}
                  className="group/lib"
                >
                  <Library />
                  <span className="flex-1 truncate">资料库</span>
                  <ChevronRight className="shrink-0 text-muted-foreground transition-transform group-aria-expanded/lib:rotate-90 group-data-[collapsible=icon]:hidden" />
                </SidebarMenuButton>
                <CollapsibleContent>
                  <SidebarMenuSub>
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton
                        render={<button type="button" />}
                        isActive={libraryActive && section === 'shelf'}
                        aria-current={libraryActive && section === 'shelf' ? 'page' : undefined}
                        aria-controls="app-page-panel"
                        onClick={() => onSelectLibrary('shelf')}
                      >
                        <span className="flex-1 truncate">书架</span>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton
                        render={<button type="button" />}
                        isActive={libraryActive && section === 'subscriptions'}
                        aria-current={libraryActive && section === 'subscriptions' ? 'page' : undefined}
                        aria-controls="app-page-panel"
                        onClick={() => onSelectLibrary('subscriptions')}
                      >
                        <span className="flex-1 truncate">订阅</span>
                        {!collapsed && dot && (
                          <span role="img" aria-label="有未读内容" className="size-1.5 shrink-0 rounded-full bg-red-500" />
                        )}
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  </SidebarMenuSub>
                </CollapsibleContent>
              </Collapsible>
              {collapsed && dot && (
                <span
                  role="img"
                  aria-label="有未读内容"
                  className="pointer-events-none absolute top-[7px] right-[7px] size-1.5 rounded-full bg-red-500 ring-2 ring-sidebar"
                />
              )}
            </SidebarMenuItem>

            <SidebarMenuItem className="mt-0.5">
              <SidebarMenuButton
                tooltip="主题"
                isActive={activeTab === 'questions'}
                aria-current={activeTab === 'questions' ? 'page' : undefined}
                aria-controls="app-page-panel"
                onClick={onSelectTopics}
              >
                <Hash />
                <span className="flex-1 truncate">主题</span>
              </SidebarMenuButton>
              {topicCount !== undefined && (collapsed ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-[7px] right-[7px] size-1.5 rounded-full bg-primary ring-2 ring-sidebar"
                />
              ) : (
                <SidebarMenuBadge className="rounded-sm bg-primary/10 px-1.5 text-[11px] text-primary">
                  {topicCount}
                </SidebarMenuBadge>
              ))}
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className={ICON_INSET}>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="设置" onClick={onOpenSettings}>
              <Settings />
              <span className="flex-1 truncate">设置</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      {/* 折叠钮骑在侧栏与内容区的分隔线上：宽度一变它跟着走，不必自己算位置 */}
      <button
        type="button"
        onClick={toggleSidebar}
        aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
        title={collapsed ? '展开侧栏（⌘B）' : '折叠侧栏（⌘B）'}
        className="absolute top-[46px] right-0 z-20 flex size-[22px] translate-x-1/2 items-center justify-center rounded-full border border-sidebar-border bg-background text-muted-foreground shadow-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronLeft className={cn('size-3.5 transition-transform', collapsed && 'rotate-180')} />
      </button>
    </Sidebar>
  );
}
