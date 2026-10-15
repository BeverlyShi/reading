/**
 * AppSidebar — 左侧常驻主导航。
 *
 * 一级项两个：工作台、订阅（设置在底部）。「工作台」下挂三节：「概览」（工作台首页）、「资料」（未归类资料列表的入口）
 * 和「主题」（再下一级是用户手动固定的主题，见 topicPinsStore）。视觉与交互照已验收的原型
 * （.design/topic-merge-demo 的 sidebar.js + base.css 的 .sb-*）。
 *
 * 子项与父项的分工：展开态点父项（工作台、订阅）整行只管收起展开（同右边的箭头），不跳页；各组第一项「概览」
 * 才是原来点父项打开的那一页。折成窄栏时子列表看不见，点父项图标仍直接进该组的概览。
 * 点「主题」文字进主题首页，它右边的箭头同样只管收起展开已固定主题；「资料」和已固定主题是「跳到那一层」
 * （App 里先回对应的首页再压栈，返回回那个首页）。箭头一个写法（订阅那块的也一样）：无边框、灰色，悬停变深。
 * 高亮：停在工作台首页亮「概览」，停在主题首页亮「主题」，停在未归类列表上亮「资料」，停在某个已固定主题上亮那一行
 * （「主题」一节收起时改亮「主题」），工作台体系内其余页面亮「概览」；父项收起或整条侧栏折成窄栏时子项看不见，改亮父项。
 *
 * 固定主题可以拖着换顺序；首页的主题卡按 TOPIC_DRAG_TYPE 拖进「工作台」这一块（父项或子列表）即固定。
 *
 * 「订阅」与「工作台」同构（见 FeedsMenuItem），订阅页自己不再有左栏筛选器：
 * - 点父项 = 收起展开（同箭头，feedSidebarStore 记住；窄栏时进每日速递当前视图）；
 * - 子列表 = 「每日速递」「全部条目」「管理源」三项，就是订阅页的三个视图（页头不再有视图切换）。
 *   「全部条目」下再挂一层分类（代码里是 feed_folders）→ 虚拟分类「未分类」（有没归进分类的源才出现，固定在最后，
 *   不能改名删除）；分类只有条目视图。分类一层与「主题」下的已固定主题同一写法：不带图标、左边一条引导线，
 *   「全部条目」右边的箭头只管收起展开（feedSidebarStore.itemsOpen 记住），悬停出「+」新建分类。
 *   「发现更多源」挪进管理源页工具条。单个订阅源不在侧栏里列，在表格里点。
 * - 红点：分类里任一源有未看就亮；分类列表收起时「全部条目」按同一口径亮；整个子列表看不见时父项按「今天新到」亮。
 *   「管理源」不亮红点（红点只表示有未看）。
 * - 高亮：范围是分类时亮那个分类（分类列表收起时亮「全部条目」），全部范围按视图亮三项之一；读正文时亮那一条的源
 *   所在的分类（从速递标签里读的亮「每日速递」），发现页亮「管理源」；子列表看不见时一律亮父项。
 * - 本文件的拖拽（主题固定）是 HTML5 拖放，靠 tauri.conf.json 的 `dragDropEnabled: false`：开着时
 *   macOS 上 wry 接管 WKWebView 的全部拖放回调，页面里的 dragover/drop 一个都收不到（能拿起、放不下）。
 *   发起拖动的元素也不能是 <button>（WebKit 拖不起来）。
 * - 右键：「订阅」行只有新建分类；分类有重命名 / 全部标记已看 / 删除分类（只拆分类，源回未分类）；
 *   「未分类」没有右键。新建的分类直接进入行内改名。
 *
 * 顶上先空出一条 34px 的拖拽带给 macOS overlay 标题栏的红绿灯：灯在 x≈12–66，
 * 所以折叠态的窄栏也得比 shadcn 默认的 3rem 宽（见 App.tsx 里覆盖的 --sidebar-width-icon）。
 * Windows 有原生标题栏，这一条只留一点点留白。
 *
 * 折叠态子列表整块不渲染，红点降级成图标右上角的小点。降级是条件渲染不是 CSS 隐藏——
 * 两种形态同时挂在 DOM 里读屏会念两遍。
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlignLeft, BookOpen, ChevronLeft, ChevronRight, FolderPlus, Globe, Hash, LayoutDashboard, LayoutGrid, Library, Newspaper, Plus, Rss,
  Settings, SlidersHorizontal, X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { currentUiLanguage, i18nAvailable, setUiLanguage } from '@/i18n';
import type { UiLanguage } from '@/i18n';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar,
} from '@/components/ui/sidebar';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';
import { isMac } from '@/lib/platform';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';
import { unseenFeedIds, useInboxStore, type FeedView } from '@/stores/inboxStore';
import { useFeedSidebarStore } from '@/stores/feedSidebarStore';
import { feedFolderOf } from '@/services/feed/feedTable';
import { pinTopic, selectPinnedRels, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';

/** home = 工作台首页，questions = 主题首页（二者同属「工作台」一级项），feeds = 订阅 */
export type TabKey = 'home' | 'questions' | 'feeds';

/** 折叠态窄栏要放得下红绿灯（x≈12–66），比 shadcn 默认的 3rem 宽 */
export const SIDEBAR_WIDTH_ICON = '4.5rem';

/** 展开态宽度，照原型 .sb */
export const SIDEBAR_WIDTH = '236px';

/** 折叠态把一级项收成 32px 方块，靠左右内边距把它摆到窄栏正中（(72-32)/2 = 20px） */
const ICON_INSET = 'group-data-[collapsible=icon]:px-5';

/** .sb-subitem：选中只加底色、字变深，不加粗——加粗的中文看着像大一号，和没选中的同级项对不齐 */
const SUB_ITEM = 'flex h-6 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-xs text-sidebar-foreground/80 outline-hidden ring-sidebar-ring hover:bg-sidebar-accent focus-visible:ring-2';
const SUB_ITEM_ON = 'bg-sidebar-accent text-sidebar-foreground';

/** 开合箭头（两个父项、「主题」一行共用）：无边框、灰色，悬停变深 */
const CHEVRON_BTN = 'absolute right-2 flex size-[18px] items-center justify-center rounded-sm text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring';

/** 红点（.dot.red）；折叠态的 .pip 再加定位与一圈侧栏底色 */
const RED_DOT = 'size-1.5 shrink-0 rounded-full bg-red-500';
const PIP = 'pointer-events-none absolute top-[7px] right-[7px] ring-2 ring-sidebar';

type DropHint = { rel: string; after: boolean } | 'zone' | null;

/** 订阅体系的三档：条目列表 / 发现页 / 条目正文 */
export type FeedsView = 'list' | 'manager' | 'item';

export function AppSidebar({
  activeTab, topicsHomeActive = false, materialsActive = false, currentRel = null,
  feedsView = null, readingFeedId = null,
  onOpenWorkbenchHome, onOpenTopicsHome, onOpenMaterials, onOpenTopic,
  onOpenFeeds, onOpenFeedView, onOpenFeedFolder, onOpenSettings,
}: {
  /** 当前属于哪个一级项（阅读器按栈里最近的 tab 算） */
  activeTab: TabKey;
  /** 正停在主题首页本身（侧栏里亮「主题」） */
  topicsHomeActive?: boolean;
  /** 停在资料列表上 */
  materialsActive?: boolean;
  /** 停在某个 wiki 页上时它的 rel；是已固定主题就亮那一行 */
  currentRel?: string | null;
  /** 「工作台 › 概览」（窄栏时点父项图标）：回工作台首页 */
  onOpenWorkbenchHome: () => void;
  /** 子项「主题」：进主题首页 */
  onOpenTopicsHome: () => void;
  onOpenMaterials: () => void;
  onOpenTopic: (rel: string) => void;
  /** 停在订阅体系的哪一档（列表 / 发现 / 条目正文）；不在订阅里为 null */
  feedsView?: FeedsView | null;
  /** 读条目正文时，这一条所属的源 */
  readingFeedId?: string | null;
  /** 窄栏时点「订阅」图标：全部范围、视图不变 */
  onOpenFeeds: () => void;
  /** 「每日速递 / 全部条目 / 管理源」：全部范围的某个视图 */
  onOpenFeedView: (view: FeedView) => void;
  /** 点主题：该主题的订阅源；null = 虚拟主题「未分类」 */
  onOpenFeedFolder: (folderId: string | null) => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation(['sidebar', 'common']);
  const { state, toggleSidebar } = useSidebar();
  const collapsed = state === 'collapsed';
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);
  const error = useWikiIndexStore(s => s.error);
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  const pins = useTopicPinsStore(s => s.pins);
  // 子列表开合在 store 里（见 topicPinsStore）：从首页卡片菜单等别处固定主题也要能把它展开
  const topicsOpen = useTopicPinsStore(s => s.topicsOpen);
  const setTopicsOpen = useTopicPinsStore(s => s.setTopicsOpen);
  const pinnedOpen = useTopicPinsStore(s => s.pinnedOpen);
  const setPinnedOpen = useTopicPinsStore(s => s.setPinnedOpen);

  // 固定主题的种子：该根的索引第一次建好时种一次（store 里没有记录才真的种）
  const questionPages = index.byType.question;
  useEffect(() => {
    if (!root || indexedRoot !== root || loading || error) return;
    useTopicPinsStore.getState().seedIfAbsent(root, questionPages);
  }, [root, indexedRoot, loading, error, questionPages]);

  // 「资料」上的红点：有任何一份没打开过的资料就亮（不论在不在主题里）。书库还没加载完一次时不亮
  const indexReady = !root || indexedRoot === root;
  const materialsUnread = booksLoaded && books.some(book => book.firstOpenedAt == null);

  const pinned = useMemo(() => selectPinnedRels(pins, root, index), [pins, root, index]);

  const subsShown = !collapsed && topicsOpen;
  const pinOn = currentRel !== null && pinned.includes(currentRel);
  const inWorkbench = activeTab === 'home' || activeTab === 'questions';
  // 子列表看得见时亮「概览」，看不见时父项代亮
  const overviewOn = inWorkbench && subsShown && !(materialsActive || pinOn || topicsHomeActive);
  const topicsOn = inWorkbench && !subsShown;
  // 「主题」一行：停在主题首页上亮；一节收起时，停在已固定主题上也亮这一行
  const pinSectionOn = inWorkbench && subsShown && (topicsHomeActive || (!pinnedOpen && pinOn));

  // ── 拖拽：侧栏里拖动排序；外面拖进来的主题 = 固定 ──
  /** 侧栏内部正在拖的那一行（dragover 阶段拿不到 dataTransfer 的值，自己记着） */
  const draggingRel = useRef<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<DropHint>(null);

  const acceptsDrag = (event: DragEvent<HTMLElement>) =>
    draggingRel.current !== null || Array.from(event.dataTransfer?.types ?? []).includes(TOPIC_DRAG_TYPE);

  /** 落点在哪一行、上半还是下半；落在自己身上或行外面算落在整块上 */
  const hoveredPin = (event: DragEvent<HTMLElement>, rel: string | null) => {
    const item = (event.target as HTMLElement).closest?.<HTMLElement>('[data-pin]');
    const itemRel = item?.dataset.pin;
    if (!item || !itemRel || itemRel === rel) return null;
    const rect = item.getBoundingClientRect();
    return { rel: itemRel, after: event.clientY > rect.top + rect.height / 2 };
  };

  const endDrag = () => {
    draggingRel.current = null;
    setDragging(null);
    setDropHint(null);
  };

  const onZoneDragOver = (event: DragEvent<HTMLElement>) => {
    if (!root || !acceptsDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const hit = hoveredPin(event, draggingRel.current);
    setDropHint(prev => {
      if (!hit) return 'zone';
      return prev && prev !== 'zone' && prev.rel === hit.rel && prev.after === hit.after ? prev : hit;
    });
  };

  const onZoneDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropHint(null);
  };

  const onZoneDrop = (event: DragEvent<HTMLElement>) => {
    if (!root) return;
    const rel = draggingRel.current ?? event.dataTransfer?.getData(TOPIC_DRAG_TYPE);
    if (!rel) return;
    event.preventDefault();
    const page = index.byRel.get(rel);
    if (page?.type !== 'question') { endDrag(); return; }
    const before = pins[root] ?? [];
    const rest = before.filter(r => r !== rel);
    const hit = hoveredPin(event, rel);
    // 落在某一行上 = 插到它前/后；落在整块上 = 已固定的原地不动、新来的排到末尾
    const at = hit && rest.includes(hit.rel)
      ? rest.indexOf(hit.rel) + (hit.after ? 1 : 0)
      : before.includes(rel) ? before.indexOf(rel) : undefined;
    // pinTopic 顺带把子列表和「主题」一节都展开（收起的父项上落下来也看得见）
    pinTopic(root, rel, page.title, at);
    endDrag();
  };

  const zoneProps = { onDragOver: onZoneDragOver, onDragLeave: onZoneDragLeave, onDrop: onZoneDrop };

  return (
    <Sidebar collapsible="icon">
      {/* 红绿灯的空带：不画灯，只把这一条让出来并留成拖拽区。非 macOS 没有灯也没有覆盖式标题栏 */}
      {isMac
        ? <div data-tauri-drag-region="deep" className="h-[34px] shrink-0" />
        : <div className="h-2 shrink-0" />}
      <SidebarHeader className={ICON_INSET}>
        <div data-tauri-drag-region="deep" className="flex h-8 items-center gap-2 overflow-hidden p-0.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
            <BookOpen aria-hidden="true" className="size-3.5" />
          </span>
          <span className={cn(
            'min-w-0 flex-1 truncate text-[13px] font-semibold transition-opacity duration-100',
            collapsed && 'opacity-0',
          )}>{t('common:app.name')}</span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className={cn('px-2.5 py-2', ICON_INSET)}>
          <SidebarMenu className="gap-0.5">
            <SidebarMenuItem {...zoneProps}>
              <div className="group/topics relative">
                <SidebarMenuButton
                  tooltip={t('workspace')}
                  isActive={topicsOn}
                  aria-current={topicsOn ? 'page' : undefined}
                  aria-expanded={collapsed ? undefined : topicsOpen}
                  aria-controls={collapsed ? 'app-page-panel' : undefined}
                  onClick={collapsed ? onOpenWorkbenchHome : () => setTopicsOpen(!topicsOpen)}
                  className={cn('group-hover/topics:bg-sidebar-accent', !collapsed && 'pr-8')}
                >
                  <LayoutDashboard />
                  <span className="flex-1 truncate">{t('workspace')}</span>
                </SidebarMenuButton>
                {!collapsed && (
                  <button
                    type="button"
                    aria-expanded={topicsOpen}
                    aria-label={topicsOpen ? t('collapseWorkspace') : t('expandWorkspace')}
                    onClick={event => { event.stopPropagation(); setTopicsOpen(!topicsOpen); }}
                    className={cn(CHEVRON_BTN, 'top-[5px]')}
                  >
                    <ChevronRight className={cn('size-3 transition-transform duration-150', topicsOpen && 'rotate-90')} />
                  </button>
                )}
                {collapsed && materialsUnread && (
                  <span role="img" aria-label={t('sourcesHaveUnread')} className={cn(RED_DOT, PIP)} />
                )}
              </div>

              {subsShown && (
                <div
                  data-testid="topic-sub-list"
                  data-drop-zone={dropHint === 'zone' || undefined}
                  className={cn(
                    'mt-0.5 mb-1.5 ml-[17px] flex flex-col gap-px border-l border-sidebar-border py-px pl-[9px]',
                    dropHint === 'zone' && 'rounded-r-md border-l-primary bg-primary/6',
                  )}
                >
                  <button
                    type="button"
                    aria-current={overviewOn ? 'page' : undefined}
                    aria-controls="app-page-panel"
                    onClick={onOpenWorkbenchHome}
                    className={cn(SUB_ITEM, overviewOn && SUB_ITEM_ON)}
                  >
                    <LayoutGrid aria-hidden="true" className="size-3 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{t('overview')}</span>
                  </button>

                  <button
                    type="button"
                    aria-current={materialsActive ? 'page' : undefined}
                    aria-controls="app-page-panel"
                    onClick={onOpenMaterials}
                    className={cn(SUB_ITEM, materialsActive && SUB_ITEM_ON)}
                  >
                    <Library aria-hidden="true" className="size-3 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{t('sources')}</span>
                    {materialsUnread && <span role="img" aria-label={t('unreadSources')} className={RED_DOT} />}
                  </button>

                  <div className="relative">
                    <button
                      type="button"
                      aria-current={pinSectionOn ? 'page' : undefined}
                      aria-controls="app-page-panel"
                      onClick={onOpenTopicsHome}
                      className={cn(SUB_ITEM, 'pr-8', pinSectionOn && SUB_ITEM_ON)}
                    >
                      <Hash aria-hidden="true" className="size-3 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{t('topics')}</span>
                    </button>
                    <button
                      type="button"
                      aria-expanded={pinnedOpen}
                      aria-label={pinnedOpen ? t('collapsePinned') : t('expandPinned')}
                      onClick={() => setPinnedOpen(!pinnedOpen)}
                      className={cn(CHEVRON_BTN, 'top-[3px]')}
                    >
                      <ChevronRight className={cn('size-3 transition-transform duration-150', pinnedOpen && 'rotate-90')} />
                    </button>
                  </div>

                  {pinnedOpen && (
                    <div data-testid="pinned-topic-list" className="ml-[15px] flex flex-col gap-px border-l border-sidebar-border pl-[9px]">
                      {pinned.map(rel => {
                        const title = index.byRel.get(rel)?.title ?? rel;
                        const on = currentRel === rel;
                        const hint = dropHint && dropHint !== 'zone' && dropHint.rel === rel ? dropHint : null;
                        return (
                          <div
                            key={rel}
                            data-pin={rel}
                            draggable
                            title={t('dragToReorder', { title })}
                            onDragStart={event => {
                              draggingRel.current = rel;
                              setDragging(rel);
                              try {
                                event.dataTransfer.effectAllowed = 'move';
                                event.dataTransfer.setData(TOPIC_DRAG_TYPE, rel);
                              } catch {
                                // 部分环境不给写 dataTransfer，内部排序靠 draggingRel 也能走通
                              }
                            }}
                            onDragEnd={endDrag}
                            onClick={() => onOpenTopic(rel)}
                            className={cn(
                              SUB_ITEM, 'group/pin cursor-pointer select-none pr-2 pl-0',
                              on && SUB_ITEM_ON,
                              dragging === rel && 'opacity-40',
                              hint && (hint.after ? 'shadow-[inset_0_-2px_0_var(--primary)]' : 'shadow-[inset_0_2px_0_var(--primary)]'),
                            )}
                          >
                            <button
                              type="button"
                              aria-current={on ? 'page' : undefined}
                              aria-controls="app-page-panel"
                              className="h-full min-w-0 flex-1 truncate pl-2 text-left outline-hidden"
                            >
                              {title}
                            </button>
                            <button
                              type="button"
                              aria-label={t('unpinNamed', { title })}
                              title={t('unpin')}
                              onClick={event => {
                                event.stopPropagation();
                                if (root) unpinTopic(root, rel);
                              }}
                              className="hidden size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground group-focus-within/pin:flex group-hover/pin:flex hover:bg-foreground/8 hover:text-foreground"
                            >
                              <X className="size-2.5" />
                            </button>
                          </div>
                        );
                      })}

                      {pinned.length === 0 && indexReady && (
                        <div className="px-2 pt-0.5 pb-1.5 text-[11px] leading-normal text-muted-foreground">
                          {t('pinnedEmpty')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </SidebarMenuItem>

            <FeedsMenuItem
              collapsed={collapsed}
              active={activeTab === 'feeds'}
              view={feedsView}
              readingFeedId={readingFeedId}
              onOpenFeeds={onOpenFeeds}
              onOpenView={onOpenFeedView}
              onOpenFolder={onOpenFeedFolder}
            />
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className={cn('px-2.5 py-2', ICON_INSET)}>
        <SidebarMenu>
          {i18nAvailable && <LanguageMenuItem collapsed={collapsed} />}
          <SidebarMenuItem>
            <SidebarMenuButton tooltip={t('settings')} onClick={onOpenSettings}>
              <Settings />
              <span className="flex-1 truncate">{t('settings')}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      {/* 折叠钮骑在侧栏与内容区的分隔线上：宽度一变它跟着走，不必自己算位置 */}
      <button
        type="button"
        onClick={toggleSidebar}
        aria-label={collapsed ? t('expandSidebar') : t('collapseSidebar')}
        title={collapsed ? t('expandSidebarShortcut') : t('collapseSidebarShortcut')}
        className="absolute top-[42px] right-0 z-20 flex size-[22px] translate-x-1/2 items-center justify-center rounded-full border border-sidebar-border bg-background text-muted-foreground shadow-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronLeft className={cn('size-3 transition-transform', collapsed && 'rotate-180')} />
      </button>
    </Sidebar>
  );
}

/** 订阅子树里该亮哪一行：view = 三个视图项之一（stream =「全部条目」）；folder 的 id 为 null 是「未分类」；整体 null = 不在订阅体系 */
type FeedsLit =
  | { kind: 'parent' }
  | { kind: 'view'; view: FeedView }
  | { kind: 'folder'; id: string | null }
  | null;

/**
 * 订阅分类的行内改名：Enter / 失焦提交，Esc 放弃。输入法组字中的回车不算提交。
 * 提交与放弃都只认第一次（Enter 之后卸载可能再补一次 blur）。
 */
function FolderNameInput({ name, onDone }: { name: string; onDone: (next: string | null) => void }) {
  const { t } = useTranslation('sidebar');
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  return (
    <input
      autoFocus
      defaultValue={name}
      aria-label={t('folderName')}
      onFocus={event => event.currentTarget.select()}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget.value); }
        else if (event.key === 'Escape') { event.preventDefault(); finish(null); }
      }}
      onBlur={event => finish(event.currentTarget.value)}
      className="h-6 w-full min-w-0 rounded-md border border-sidebar-ring bg-background px-2 text-xs text-sidebar-foreground outline-hidden"
    />
  );
}


/** 「订阅」一级项与它下面的主题子树（规则见文件头） */
function FeedsMenuItem({
  collapsed, active, view, readingFeedId, onOpenFeeds, onOpenView, onOpenFolder,
}: {
  collapsed: boolean;
  /** 一级导航停在订阅上 */
  active: boolean;
  view: FeedsView | null;
  readingFeedId: string | null;
  onOpenFeeds: () => void;
  onOpenView: (view: FeedView) => void;
  onOpenFolder: (folderId: string | null) => void;
}) {
  const { t } = useTranslation('sidebar');
  const hasNewItems = useInboxStore(s => s.unseenTodayCount > 0);
  const feeds = useInboxStore(s => s.feeds);
  const folders = useInboxStore(s => s.folders);
  const items = useInboxStore(s => s.items);
  const scope = useInboxStore(s => s.scope);
  const feedView = useInboxStore(s => s.feedView);
  const createFolder = useInboxStore(s => s.createFolder);
  const renameFolder = useInboxStore(s => s.renameFolder);
  const deleteFolder = useInboxStore(s => s.deleteFolder);
  const markFolderSeen = useInboxStore(s => s.markFolderSeen);
  const feedsOpen = useFeedSidebarStore(s => s.feedsOpen);
  const setFeedsOpen = useFeedSidebarStore(s => s.setFeedsOpen);
  const itemsOpen = useFeedSidebarStore(s => s.itemsOpen);
  const setItemsOpen = useFeedSidebarStore(s => s.setItemsOpen);
  /** 正在行内改名的分类 */
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);

  /** 源 id → 所在主题（null = 未分类） */
  const folderOfFeed = useMemo(
    () => new Map(feeds.map(feed => [feed.id, feedFolderOf(feed, folders)])),
    [feeds, folders],
  );
  /** 有未看的主题（含 null = 未分类） */
  const unseenFolders = useMemo(() => {
    const ids = new Set<string | null>();
    for (const feedId of unseenFeedIds(items)) {
      if (folderOfFeed.has(feedId)) ids.add(folderOfFeed.get(feedId)!);
    }
    return ids;
  }, [items, folderOfFeed]);
  const hasUnfiled = useMemo(() => [...folderOfFeed.values()].includes(null), [folderOfFeed]);

  const subsShown = !collapsed && feedsOpen;

  // ── 高亮 ──
  const allItems: FeedsLit = { kind: 'view', view: 'stream' };
  /** 指向一个侧栏里看得见的分类；看不见（分类列表收起 / 已删 / 未分类此刻没有源）就亮「全部条目」 */
  const litForFolder = (folderId: string | null): FeedsLit =>
    itemsOpen && (folderId === null ? hasUnfiled : folders.some(folder => folder.id === folderId))
      ? { kind: 'folder', id: folderId }
      : allItems;
  const litForFeed = (feedId: string | null): FeedsLit =>
    (feedId && folderOfFeed.has(feedId) ? litForFolder(folderOfFeed.get(feedId)!) : allItems);
  let lit: FeedsLit = null;
  if (active) {
    if (!subsShown) lit = { kind: 'parent' };
    else if (view === 'manager') lit = { kind: 'view', view: 'manage' };
    else if (view === 'item') lit = feedView === 'digest' ? { kind: 'view', view: 'digest' } : litForFeed(readingFeedId);
    else if (scope.kind === 'folder') lit = litForFolder(scope.folderId);
    else lit = { kind: 'view', view: feedView };
  }
  const parentOn = lit?.kind === 'parent';
  const viewOn = (v: FeedView) => lit?.kind === 'view' && lit.view === v;
  const folderOn = (id: string | null) => lit?.kind === 'folder' && lit.id === id;

  // ── 新建 / 改名 / 删除 ──
  /** 新建分类并直接进入改名 */
  const startNewFolder = async () => {
    try {
      const folder = await createFolder();
      setFeedsOpen(true);
      setItemsOpen(true);
      setEditingFolderId(folder.id);
    } catch (e) {
      toast.error(t('newFolderFailed', { error: e instanceof Error ? e.message : String(e) }));
    }
  };

  const finishRename = (folderId: string, name: string, next: string | null) => {
    setEditingFolderId(null);
    if (next === null || !next.trim() || next.trim() === name) return;
    void renameFolder(folderId, next);
  };

  const removeFolder = async (folderId: string, name: string) => {
    try {
      await deleteFolder(folderId);
      toast(t('folderDeleted', { name }));
    } catch (e) {
      toast.error(t('deleteFolderFailed', { error: e instanceof Error ? e.message : String(e) }));
    }
  };

  /** 三个视图项一行；dot = 分类列表收起时「全部条目」代亮红点 */
  const viewButton = (v: FeedView, Icon: typeof Rss, label: string, dot = false, extra?: string) => {
    const on = viewOn(v);
    return (
      <button
        type="button"
        aria-current={on ? 'page' : undefined}
        aria-controls="app-page-panel"
        onClick={() => onOpenView(v)}
        className={cn(SUB_ITEM, extra, on && SUB_ITEM_ON)}
      >
        <Icon aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {dot && <span role="img" aria-label={t('itemsHaveUnseen')} className={RED_DOT} />}
      </button>
    );
  };

  /** 分类一行（含虚拟的「未分类」：folderId = null）：与已固定主题同一写法，不带图标 */
  const folderButton = (folderId: string | null, name: string) => {
    const on = folderOn(folderId);
    const dot = unseenFolders.has(folderId);
    return (
      <button
        type="button"
        title={name}
        aria-current={on ? 'page' : undefined}
        aria-controls="app-page-panel"
        onClick={() => onOpenFolder(folderId)}
        className={cn(SUB_ITEM, on && SUB_ITEM_ON)}
      >
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {dot && <span role="img" aria-label={t('folderHasUnseen', { name })} className={RED_DOT} />}
      </button>
    );
  };

  return (
    <SidebarMenuItem>
      <ContextMenu disabled={collapsed}>
        <ContextMenuTrigger className="group/feeds relative rounded-md">
          <SidebarMenuButton
            tooltip={t('feeds')}
            isActive={parentOn}
            aria-current={parentOn ? 'page' : undefined}
            aria-expanded={collapsed ? undefined : feedsOpen}
            aria-controls={collapsed ? 'app-page-panel' : undefined}
            onClick={collapsed ? onOpenFeeds : () => setFeedsOpen(!feedsOpen)}
            className={cn('group-hover/feeds:bg-sidebar-accent', !collapsed && 'pr-8')}
          >
            <Rss />
            <span className="flex-1 truncate">{t('feeds')}</span>
            {!collapsed && !feedsOpen && hasNewItems && (
              <span
                role="img"
                aria-label={t('newItems')}
                className={cn(RED_DOT, 'group-focus-within/feeds:invisible group-hover/feeds:invisible')}
              />
            )}
          </SidebarMenuButton>
          {!collapsed && (
            <>
              <button
                type="button"
                aria-expanded={feedsOpen}
                aria-label={feedsOpen ? t('collapseFeeds') : t('expandFeeds')}
                onClick={event => { event.stopPropagation(); setFeedsOpen(!feedsOpen); }}
                className={cn(CHEVRON_BTN, 'top-[5px]')}
              >
                <ChevronRight className={cn('size-3 transition-transform duration-150', feedsOpen && 'rotate-90')} />
              </button>
            </>
          )}
          {collapsed && hasNewItems && (
            <span role="img" aria-label={t('feedsHaveNewItems')} className={cn(RED_DOT, PIP)} />
          )}
        </ContextMenuTrigger>
        <ContextMenuContent finalFocus={false}>
          <ContextMenuItem onClick={() => void startNewFolder()}>
            <FolderPlus className="text-muted-foreground" />{t('newFolder')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {subsShown && (
        <div
          data-testid="feed-sub-list"
          className="mt-0.5 mb-1.5 ml-[17px] flex flex-col gap-px border-l border-sidebar-border py-px pl-[9px]"
        >
          {viewButton('digest', Newspaper, t('dailyDigest'))}

          <div className="group/items relative">
            {viewButton('stream', AlignLeft, t('allItems'), !itemsOpen && unseenFolders.size > 0, 'pr-12')}
            <button
              type="button"
              aria-label={t('newFolder')}
              title={t('newFolder')}
              onClick={() => void startNewFolder()}
              className="absolute top-[3px] right-[26px] hidden size-[18px] items-center justify-center rounded-sm text-muted-foreground outline-hidden group-focus-within/items:flex group-hover/items:flex hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              <Plus className="size-3" />
            </button>
            <button
              type="button"
              aria-expanded={itemsOpen}
              aria-label={itemsOpen ? t('collapseFolders') : t('expandFolders')}
              onClick={() => setItemsOpen(!itemsOpen)}
              className={cn(CHEVRON_BTN, 'top-[3px]')}
            >
              <ChevronRight className={cn('size-3 transition-transform duration-150', itemsOpen && 'rotate-90')} />
            </button>
          </div>

          {itemsOpen && (
            <div data-testid="feed-folder-list" className="ml-[15px] flex flex-col gap-px border-l border-sidebar-border pl-[9px]">
              {folders.map(folder => (
                <div key={folder.id} data-feed-folder={folder.id}>
                  {editingFolderId === folder.id ? (
                    <FolderNameInput
                      name={folder.name}
                      onDone={next => finishRename(folder.id, folder.name, next)}
                    />
                  ) : (
                    <ContextMenu>
                      <ContextMenuTrigger className="relative">
                        {folderButton(folder.id, folder.name)}
                      </ContextMenuTrigger>
                      <ContextMenuContent finalFocus={false}>
                        <ContextMenuItem onClick={() => setEditingFolderId(folder.id)}>{t('rename')}</ContextMenuItem>
                        <ContextMenuItem disabled={!unseenFolders.has(folder.id)} onClick={() => void markFolderSeen(folder.id)}>
                          {t('markAllSeen')}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem variant="destructive" onClick={() => void removeFolder(folder.id, folder.name)}>
                          {t('deleteFolder')}
                        </ContextMenuItem>
                        <div className="px-1.5 pb-1 text-[11px] text-muted-foreground">
                          {t('deleteFolderHint')}
                        </div>
                      </ContextMenuContent>
                    </ContextMenu>
                  )}
                </div>
              ))}

              {hasUnfiled && <div data-feed-folder="unfiled">{folderButton(null, t('uncategorized'))}</div>}
            </div>
          )}

          {viewButton('manage', SlidersHorizontal, t('manageSources'))}
        </div>
      )}
    </SidebarMenuItem>
  );
}

/**
 * 语言切换（设置上方，仅 i18nAvailable）：展开态是「地球 + 语言 + 中文|EN 分段开关」一行，
 * 收起态只剩地球图标、点一下切到另一种语言。语言名本身不翻译。
 * 点了立即切；App 按语言 key 整棵重挂，这一行也跟着换成另一种语言。
 */
const LANGUAGE_OPTIONS: { value: UiLanguage; label: string }[] = [
  { value: 'zh', label: '中文' }, // i18n-exception: 语言名本身不翻译
  { value: 'en', label: 'EN' },
];

function LanguageMenuItem({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation(['sidebar', 'common']);
  const current = currentUiLanguage();
  const target = current === 'zh' ? 'en' : 'zh';

  if (collapsed) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={t('switchLanguage', { lang: t(`common:language.${target}`) })}
          onClick={() => void setUiLanguage(target)}
        >
          <Globe />
          <span className="flex-1 truncate">{t('language')}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem>
      <div className="flex h-7 w-full items-center gap-2 p-2 text-[13px] [&_svg]:size-3.5 [&_svg]:shrink-0">
        <Globe />
        <span className="min-w-0 flex-1 truncate">{t('language')}</span>
        <div
          role="radiogroup"
          aria-label={t('language')}
          className="flex shrink-0 items-center rounded-md border border-sidebar-border bg-sidebar-accent p-0.5"
        >
          {LANGUAGE_OPTIONS.map(opt => {
            const on = opt.value === current;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => { if (!on) void setUiLanguage(opt.value); }}
                className={cn(
                  'flex h-5 items-center rounded-[4px] border px-2 text-[12px] leading-none transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  on
                    ? 'border-sidebar-border bg-background text-foreground shadow-xs'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    </SidebarMenuItem>
  );
}
