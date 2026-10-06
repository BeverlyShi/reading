/**
 * AppSidebar — 左侧常驻主导航。
 *
 * 一级项两个：工作台、订阅（设置在底部）。「工作台」下挂两节：「资料」（未归类资料列表的入口）
 * 和「主题」（再下一级是用户手动固定的主题，见 topicPinsStore）。视觉与交互照已验收的原型
 * （.design/topic-merge-demo 的 sidebar.js + base.css 的 .sb-*）。
 *
 * 子项与父项的分工：点父项文字回工作台首页，右边的箭头只管收起展开；点「主题」文字进主题首页，
 * 它右边的箭头同样只管收起展开已固定主题；「资料」和已固定主题是「跳到那一层」（App 里先回对应的首页再压栈，
 * 返回回那个首页）。箭头一个写法（订阅那块的也一样）：无边框、灰色，悬停变深。
 * 高亮：停在工作台首页亮父项，停在主题首页亮「主题」，停在未归类列表上亮「资料」，停在某个已固定主题上亮那一行
 * （「主题」一节收起时改亮「主题」），工作台体系内其余页面亮父项；父项收起或整条侧栏折成窄栏时子项看不见，也改亮父项。
 *
 * 固定主题可以拖着换顺序；首页的主题卡按 TOPIC_DRAG_TYPE 拖进「工作台」这一块（父项或子列表）即固定。
 *
 * 「订阅」与「工作台」同构（见 FeedsMenuItem），订阅页自己不再有左栏筛选器：
 * - 点父项 = 看全部条目，箭头只管收起展开（feedSidebarStore 记住），悬停出「新建文件夹」；
 * - 子列表 = 文件夹（只有一层）→ 未归类的源 → 「发现更多源」。点文件夹名 = 看它所有源的合并条目，
 *   文件夹的箭头只管开合；停用的源一律不显示（只在发现页「已订阅」里管）。
 * - 红点：源有未看就亮；文件夹收起时替里面的源亮；子列表看不见时父项按「今天新到」亮。
 * - 高亮：列表视图跟着筛选（源 / 文件夹 / 全部 = 父项），读正文时跟着那条所属的源（所在文件夹收起时亮文件夹），
 *   发现页亮「发现更多源」；子列表看不见时一律亮父项。
 * - 拖拽只认 FEED_DRAG_TYPE：源拖到文件夹（行或它展开的子列表）= 放进去，拖到「订阅」行 = 移出到未归类；
 *   与工作台那块的主题拖拽互不相接。
 *   本文件的拖拽（主题、源）都是 HTML5 拖放，靠 tauri.conf.json 的 `dragDropEnabled: false`：开着时
 *   macOS 上 wry 接管 WKWebView 的全部拖放回调，页面里的 dragover/drop 一个都收不到（能拿起、放不下）。
 *   发起拖动的元素也不能是 <button>（WebKit 拖不起来）。
 * - 右键：「订阅」行只有新建文件夹；文件夹有重命名 / 全部标记已看 / 删除（只拆文件夹，源回未归类）；
 *   源只有「移动到…」。新建的文件夹直接进入行内改名。
 *
 * 顶上先空出一条 38px 的拖拽带给 macOS overlay 标题栏的红绿灯：灯在 x≈12–66，
 * 所以折叠态的窄栏也得比 shadcn 默认的 3rem 宽（见 App.tsx 里覆盖的 --sidebar-width-icon）。
 * Windows 有原生标题栏，这一条只留一点点留白。
 *
 * 折叠态子列表整块不渲染，红点降级成图标右上角的小点。降级是条件渲染不是 CSS 隐藏——
 * 两种形态同时挂在 DOM 里读屏会念两遍。
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  BookOpen, Check, ChevronLeft, ChevronRight, Folder, FolderPlus, Hash, LayoutDashboard, Library, Plus, Rss, Settings, X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar,
} from '@/components/ui/sidebar';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator,
  ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';
import { isMac } from '@/lib/platform';
import { FEED_DRAG_TYPE, TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';
import { unseenFeedIds, useInboxStore } from '@/stores/inboxStore';
import { useFeedSidebarStore } from '@/stores/feedSidebarStore';
import type { Feed } from '@/services/feed/types';
import { pinTopic, selectPinnedRels, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';

/** home = 工作台首页，questions = 主题首页（二者同属「工作台」一级项），feeds = 订阅 */
export type TabKey = 'home' | 'questions' | 'feeds';

/** 折叠态窄栏要放得下红绿灯（x≈12–66），比 shadcn 默认的 3rem 宽 */
export const SIDEBAR_WIDTH_ICON = '4.5rem';

/** 展开态宽度，照原型 .sb */
export const SIDEBAR_WIDTH = '236px';

/** 折叠态把一级项收成 32px 方块，靠左右内边距把它摆到窄栏正中（(72-32)/2 = 20px） */
const ICON_INSET = 'group-data-[collapsible=icon]:px-5';

/** .sb-subitem */
const SUB_ITEM = 'flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-[13px] text-sidebar-foreground/80 outline-hidden ring-sidebar-ring hover:bg-sidebar-accent focus-visible:ring-2';
const SUB_ITEM_ON = 'bg-sidebar-accent font-medium text-sidebar-foreground';

/** 开合箭头（两个父项、「主题」一行、订阅文件夹共用）：无边框、灰色，悬停变深 */
const CHEVRON_BTN = 'absolute right-2 flex size-[18px] items-center justify-center rounded-sm text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring';

/** 红点（.dot.red）；折叠态的 .pip 再加定位与一圈侧栏底色 */
const RED_DOT = 'size-1.5 shrink-0 rounded-full bg-red-500';
const PIP = 'pointer-events-none absolute top-[7px] right-[7px] ring-2 ring-sidebar';

type DropHint = { rel: string; after: boolean } | 'zone' | null;

/** 订阅体系的三档：条目列表 / 发现页 / 条目正文 */
export type FeedsView = 'list' | 'manager' | 'item';

export function AppSidebar({
  activeTab, topicsHomeActive = false, unclassifiedActive = false, currentRel = null,
  feedsView = null, readingFeedId = null,
  onOpenWorkbenchHome, onOpenTopicsHome, onOpenUnclassified, onOpenTopic,
  onOpenFeeds, onOpenFeed, onOpenFeedFolder, onOpenFeedDiscover, onOpenSettings,
}: {
  /** 当前属于哪个一级项（阅读器按栈里最近的 tab 算） */
  activeTab: TabKey;
  /** 正停在主题首页本身（侧栏里亮「主题」） */
  topicsHomeActive?: boolean;
  /** 停在未归类列表上（侧栏里叫「资料」） */
  unclassifiedActive?: boolean;
  /** 停在某个 wiki 页上时它的 rel；是已固定主题就亮那一行 */
  currentRel?: string | null;
  /** 父项「工作台」：回工作台首页 */
  onOpenWorkbenchHome: () => void;
  /** 子项「主题」：进主题首页 */
  onOpenTopicsHome: () => void;
  onOpenUnclassified: () => void;
  onOpenTopic: (rel: string) => void;
  /** 停在订阅体系的哪一档（列表 / 发现 / 条目正文）；不在订阅里为 null */
  feedsView?: FeedsView | null;
  /** 读条目正文时，这一条所属的源 */
  readingFeedId?: string | null;
  /** 点「订阅」父项：看全部条目 */
  onOpenFeeds: () => void;
  onOpenFeed: (feedId: string) => void;
  /** 点文件夹名：看它所有源的合并条目 */
  onOpenFeedFolder: (folderId: string) => void;
  /** 「发现更多源」 */
  onOpenFeedDiscover: () => void;
  onOpenSettings: () => void;
}) {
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

  // 未归类 = 不属于任何主题的资料（口径同资料列表的主题筛选，见 buildBookTopicIndex）。
  // 索引还没对上当前根、或书库还没加载完一次时不报数，免得先闪一个错的数（全算未归类 / 0）。
  const indexReady = !root || indexedRoot === root;
  const unclassified = useMemo(() => {
    if (!indexReady || !booksLoaded) return null;
    const bookTopics = buildBookTopicIndex(index);
    return books.filter(book => !bookTopics.has(book.id));
  }, [indexReady, booksLoaded, index, books]);
  const unclassifiedUnread = !!unclassified?.some(book => book.firstOpenedAt == null);

  const pinned = useMemo(() => selectPinnedRels(pins, root, index), [pins, root, index]);

  const subsShown = !collapsed && topicsOpen;
  const pinOn = currentRel !== null && pinned.includes(currentRel);
  const inWorkbench = activeTab === 'home' || activeTab === 'questions';
  const topicsOn = inWorkbench && (!subsShown || !(unclassifiedActive || pinOn || topicsHomeActive));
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
        <SidebarGroup className={cn('px-2.5 py-2', ICON_INSET)}>
          <SidebarMenu className="gap-0.5">
            <SidebarMenuItem {...zoneProps}>
              <div className="group/topics relative">
                <SidebarMenuButton
                  tooltip="工作台"
                  isActive={topicsOn}
                  aria-current={topicsOn ? 'page' : undefined}
                  aria-controls="app-page-panel"
                  onClick={onOpenWorkbenchHome}
                  className={cn('group-hover/topics:bg-sidebar-accent', !collapsed && 'pr-8')}
                >
                  <LayoutDashboard />
                  <span className="flex-1 truncate">工作台</span>
                </SidebarMenuButton>
                {!collapsed && (
                  <button
                    type="button"
                    aria-expanded={topicsOpen}
                    aria-label={topicsOpen ? '收起工作台子列表' : '展开工作台子列表'}
                    onClick={event => { event.stopPropagation(); setTopicsOpen(!topicsOpen); }}
                    className={cn(CHEVRON_BTN, 'top-[7px]')}
                  >
                    <ChevronRight className={cn('size-3.5 transition-transform duration-150', topicsOpen && 'rotate-90')} />
                  </button>
                )}
                {collapsed && unclassifiedUnread && (
                  <span role="img" aria-label="资料里有未读" className={cn(RED_DOT, PIP)} />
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
                    aria-current={unclassifiedActive ? 'page' : undefined}
                    aria-controls="app-page-panel"
                    onClick={onOpenUnclassified}
                    className={cn(SUB_ITEM, unclassifiedActive && SUB_ITEM_ON)}
                  >
                    <Library aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">资料</span>
                    {unclassifiedUnread && <span role="img" aria-label="有未读资料" className={RED_DOT} />}
                  </button>

                  <div className="relative">
                    <button
                      type="button"
                      aria-current={pinSectionOn ? 'page' : undefined}
                      aria-controls="app-page-panel"
                      onClick={onOpenTopicsHome}
                      className={cn(SUB_ITEM, 'pr-8', pinSectionOn && SUB_ITEM_ON)}
                    >
                      <Hash aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">主题</span>
                    </button>
                    <button
                      type="button"
                      aria-expanded={pinnedOpen}
                      aria-label={pinnedOpen ? '收起常用主题' : '展开常用主题'}
                      onClick={() => setPinnedOpen(!pinnedOpen)}
                      className={cn(CHEVRON_BTN, 'top-[5px]')}
                    >
                      <ChevronRight className={cn('size-3.5 transition-transform duration-150', pinnedOpen && 'rotate-90')} />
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
                            title={`${title}（拖动排序）`}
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
                              aria-label={`取消固定「${title}」`}
                              title="取消固定"
                              onClick={event => {
                                event.stopPropagation();
                                if (root) unpinTopic(root, rel);
                              }}
                              className="hidden size-[18px] shrink-0 items-center justify-center rounded-sm text-muted-foreground group-focus-within/pin:flex group-hover/pin:flex hover:bg-foreground/8 hover:text-foreground"
                            >
                              <X className="size-3" />
                            </button>
                          </div>
                        );
                      })}

                      {pinned.length === 0 && indexReady && (
                        <div className="px-2 pt-0.5 pb-1.5 text-[11px] leading-normal text-muted-foreground">
                          在主题的「⋯」里选「固定到侧栏」，或把主题卡拖到这里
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
              onOpenFeed={onOpenFeed}
              onOpenFolder={onOpenFeedFolder}
              onOpenDiscover={onOpenFeedDiscover}
            />
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className={cn('px-2.5 py-2', ICON_INSET)}>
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

/** 订阅子树里该亮哪一行；null = 不在订阅体系 */
type FeedsLit =
  | { kind: 'parent' }
  | { kind: 'feed'; id: string }
  | { kind: 'folder'; id: string }
  | { kind: 'discover' }
  | null;

/** 拖源的落点：某个文件夹，或 folderId=null 的「订阅」父项（移出到未归类） */
type FeedDropTarget = { folderId: string | null } | null;

/** 源拖过时的落点：同工作台落点的淡主色底；行没有左边线可借，改描一圈主色内边 */
const FEED_DROP_ON = 'rounded-md bg-primary/6 shadow-[inset_0_0_0_1px_var(--primary)]';

/**
 * 文件夹的行内改名：Enter / 失焦提交，Esc 放弃。输入法组字中的回车不算提交。
 * 提交与放弃都只认第一次（Enter 之后卸载可能再补一次 blur）。
 */
function FolderNameInput({ name, onDone }: { name: string; onDone: (next: string | null) => void }) {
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
      aria-label="文件夹名称"
      onFocus={event => event.currentTarget.select()}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget.value); }
        else if (event.key === 'Escape') { event.preventDefault(); finish(null); }
      }}
      onBlur={event => finish(event.currentTarget.value)}
      className="h-7 w-full min-w-0 rounded-md border border-sidebar-ring bg-background px-2 text-[13px] text-sidebar-foreground outline-hidden"
    />
  );
}

/** 「订阅」一级项与它下面的文件夹 / 源子树（规则见文件头） */
function FeedsMenuItem({
  collapsed, active, view, readingFeedId, onOpenFeeds, onOpenFeed, onOpenFolder, onOpenDiscover,
}: {
  collapsed: boolean;
  /** 一级导航停在订阅上 */
  active: boolean;
  view: FeedsView | null;
  readingFeedId: string | null;
  onOpenFeeds: () => void;
  onOpenFeed: (feedId: string) => void;
  onOpenFolder: (folderId: string) => void;
  onOpenDiscover: () => void;
}) {
  const hasNewItems = useInboxStore(s => s.unseenTodayCount > 0);
  const feeds = useInboxStore(s => s.feeds);
  const folders = useInboxStore(s => s.folders);
  const items = useInboxStore(s => s.items);
  const selectedFeedId = useInboxStore(s => s.selectedFeedId);
  const selectedFolderId = useInboxStore(s => s.selectedFolderId);
  const createFolder = useInboxStore(s => s.createFolder);
  const renameFolder = useInboxStore(s => s.renameFolder);
  const deleteFolder = useInboxStore(s => s.deleteFolder);
  const moveFeedToFolder = useInboxStore(s => s.moveFeedToFolder);
  const markFolderSeen = useInboxStore(s => s.markFolderSeen);
  const feedsOpen = useFeedSidebarStore(s => s.feedsOpen);
  const setFeedsOpen = useFeedSidebarStore(s => s.setFeedsOpen);
  const closedFolderIds = useFeedSidebarStore(s => s.closedFolderIds);
  const toggleFolder = useFeedSidebarStore(s => s.toggleFolder);
  const openFolder = useFeedSidebarStore(s => s.openFolder);
  /** 正在行内改名的文件夹 */
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);

  const unseen = useMemo(() => unseenFeedIds(items), [items]);
  const folderIds = useMemo(() => new Set(folders.map(folder => folder.id)), [folders]);
  /** 源实际落在哪个文件夹：指向已不存在的文件夹算未归类 */
  const folderOf = (feed: Feed) => (feed.folderId && folderIds.has(feed.folderId) ? feed.folderId : null);
  const shownFeeds = useMemo(() => feeds.filter(feed => feed.enabled), [feeds]);
  const unfiled = shownFeeds.filter(feed => folderOf(feed) === null);

  const subsShown = !collapsed && feedsOpen;

  // ── 高亮 ──
  const litForFeed = (feedId: string | null): FeedsLit => {
    const feed = feedId ? shownFeeds.find(f => f.id === feedId) : undefined;
    if (!feed) return { kind: 'parent' };
    const folderId = folderOf(feed);
    return folderId && closedFolderIds.includes(folderId) ? { kind: 'folder', id: folderId } : { kind: 'feed', id: feed.id };
  };
  let lit: FeedsLit = null;
  if (active) {
    if (!subsShown) lit = { kind: 'parent' };
    else if (view === 'manager') lit = { kind: 'discover' };
    else if (view === 'item') lit = litForFeed(readingFeedId);
    else if (view === 'list' && selectedFeedId) lit = litForFeed(selectedFeedId);
    else if (view === 'list' && selectedFolderId && folderIds.has(selectedFolderId)) lit = { kind: 'folder', id: selectedFolderId };
    else lit = { kind: 'parent' };
  }
  const parentOn = lit?.kind === 'parent';
  const feedOn = (id: string) => lit?.kind === 'feed' && lit.id === id;
  const folderOn = (id: string) => lit?.kind === 'folder' && lit.id === id;
  const discoverOn = lit?.kind === 'discover';

  // ── 新建 / 改名 ──
  /** 新建文件夹（可顺手把一个源放进去）并直接进入改名 */
  const startNewFolder = async (feedId?: string) => {
    try {
      const folder = await createFolder();
      if (feedId) await moveFeedToFolder(feedId, folder.id);
      setFeedsOpen(true);
      openFolder(folder.id);
      setEditingFolderId(folder.id);
    } catch (e) {
      toast.error(`新建文件夹失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const finishRename = (folderId: string, name: string, next: string | null) => {
    setEditingFolderId(null);
    if (next === null || !next.trim() || next.trim() === name) return;
    void renameFolder(folderId, next);
  };

  const removeFolder = async (folderId: string, name: string) => {
    try {
      const released = await deleteFolder(folderId);
      toast(`已删除文件夹「${name}」，${released} 个源回到未归类`);
    } catch (e) {
      toast.error(`删除文件夹失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ── 拖拽：源拖进文件夹 / 拖回「订阅」父项 ──
  /** 正在拖的源（dragover 阶段拿不到 dataTransfer 的值，自己记着） */
  const draggingFeed = useRef<string | null>(null);
  const [draggingFeedId, setDraggingFeedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<FeedDropTarget>(null);

  const acceptsFeedDrag = (event: DragEvent<HTMLElement>) =>
    draggingFeed.current !== null || Array.from(event.dataTransfer?.types ?? []).includes(FEED_DRAG_TYPE);

  const endFeedDrag = () => {
    draggingFeed.current = null;
    setDraggingFeedId(null);
    setDropTarget(null);
  };

  /** 一个落点的三件套；folderId=null 是「订阅」父项 */
  const feedDropProps = (folderId: string | null) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!acceptsFeedDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      setDropTarget(prev => (prev?.folderId === folderId ? prev : { folderId }));
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropTarget(prev => (prev?.folderId === folderId ? null : prev));
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const feedId = draggingFeed.current ?? event.dataTransfer?.getData(FEED_DRAG_TYPE);
      if (!feedId) return;
      event.preventDefault();
      const feed = feeds.find(f => f.id === feedId);
      if (feed && feed.folderId !== folderId) void moveFeedToFolder(feedId, folderId);
      if (folderId) openFolder(folderId);
      endFeedDrag();
    },
  });
  const isDropTarget = (folderId: string | null) => dropTarget !== null && dropTarget.folderId === folderId;

  const feedRow = (feed: Feed) => {
    const on = feedOn(feed.id);
    const current = folderOf(feed);
    return (
      <ContextMenu key={feed.id}>
        {/* 拖动的是外层 div 而不是按钮：WebKit（Tauri 的 macOS 窗口）里 <button draggable> 根本拖不起来，
            jsdom 和 Chromium 却照拖不误，测试抓不到。点击仍由里面的按钮承担（键盘可达），冒泡到这一层 */}
        <ContextMenuTrigger
          render={<div />}
          data-feed={feed.id}
          draggable
          title={feed.title}
          onClick={() => onOpenFeed(feed.id)}
          onDragStart={(event: DragEvent<HTMLElement>) => {
            draggingFeed.current = feed.id;
            setDraggingFeedId(feed.id);
            try {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData(FEED_DRAG_TYPE, feed.id);
            } catch {
              // 部分环境不给写 dataTransfer，侧栏内部靠 draggingFeed 也能走通
            }
          }}
          onDragEnd={endFeedDrag}
          className={cn(SUB_ITEM, 'cursor-pointer select-none', on && SUB_ITEM_ON, draggingFeedId === feed.id && 'opacity-40')}
        >
          <button
            type="button"
            aria-current={on ? 'page' : undefined}
            aria-controls="app-page-panel"
            className={cn('h-full min-w-0 flex-1 truncate text-left outline-hidden', feed.failCount >= 3 && 'text-destructive')}
          >
            {feed.title}
          </button>
          {unseen.has(feed.id) && <span role="img" aria-label={`${feed.title}有未看内容`} className={RED_DOT} />}
        </ContextMenuTrigger>
        <ContextMenuContent finalFocus={false}>
          <ContextMenuSub>
            <ContextMenuSubTrigger>移动到…</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {folders.map(folder => (
                <ContextMenuItem key={folder.id} onClick={() => { if (current !== folder.id) void moveFeedToFolder(feed.id, folder.id); }}>
                  <Folder className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  {current === folder.id && <Check aria-label="当前所在" />}
                </ContextMenuItem>
              ))}
              {folders.length > 0 && <ContextMenuSeparator />}
              <ContextMenuItem onClick={() => { if (current !== null) void moveFeedToFolder(feed.id, null); }}>
                <span className="min-w-0 flex-1 truncate">未归类</span>
                {current === null && <Check aria-label="当前所在" />}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => void startNewFolder(feed.id)}>
                <FolderPlus className="text-muted-foreground" />新建文件夹…
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <SidebarMenuItem>
      <ContextMenu disabled={collapsed}>
        <ContextMenuTrigger
          {...feedDropProps(null)}
          data-feed-drop={isDropTarget(null) || undefined}
          className={cn('group/feeds relative rounded-md', isDropTarget(null) && FEED_DROP_ON)}
        >
          <SidebarMenuButton
            tooltip="订阅"
            isActive={parentOn}
            aria-current={parentOn ? 'page' : undefined}
            aria-controls="app-page-panel"
            onClick={onOpenFeeds}
            className={cn('group-hover/feeds:bg-sidebar-accent', !collapsed && 'pr-8')}
          >
            <Rss />
            <span className="flex-1 truncate">订阅</span>
            {!collapsed && !feedsOpen && hasNewItems && (
              <span
                role="img"
                aria-label="有新条目"
                className={cn(RED_DOT, 'group-focus-within/feeds:invisible group-hover/feeds:invisible')}
              />
            )}
          </SidebarMenuButton>
          {!collapsed && (
            <>
              <button
                type="button"
                aria-label="新建文件夹"
                title="新建文件夹"
                onClick={event => { event.stopPropagation(); void startNewFolder(); }}
                className="absolute top-[7px] right-[30px] hidden size-[18px] items-center justify-center rounded-sm text-muted-foreground outline-hidden group-focus-within/feeds:flex group-hover/feeds:flex hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                <FolderPlus className="size-3.5" />
              </button>
              <button
                type="button"
                aria-expanded={feedsOpen}
                aria-label={feedsOpen ? '收起订阅源' : '展开订阅源'}
                onClick={event => { event.stopPropagation(); setFeedsOpen(!feedsOpen); }}
                className={cn(CHEVRON_BTN, 'top-[7px]')}
              >
                <ChevronRight className={cn('size-3.5 transition-transform duration-150', feedsOpen && 'rotate-90')} />
              </button>
            </>
          )}
          {collapsed && hasNewItems && (
            <span role="img" aria-label="订阅有新条目" className={cn(RED_DOT, PIP)} />
          )}
        </ContextMenuTrigger>
        <ContextMenuContent finalFocus={false}>
          <ContextMenuItem onClick={() => void startNewFolder()}>
            <FolderPlus className="text-muted-foreground" />新建文件夹
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {subsShown && (
        <div
          data-testid="feed-sub-list"
          className="mt-0.5 mb-1.5 ml-[17px] flex flex-col gap-px border-l border-sidebar-border py-px pl-[9px]"
        >
          {folders.map(folder => {
            const open = !closedFolderIds.includes(folder.id);
            const members = feeds.filter(feed => feed.folderId === folder.id);
            const shown = members.filter(feed => feed.enabled);
            const on = folderOn(folder.id);
            const anyUnseen = members.some(feed => unseen.has(feed.id));
            const dot = !open && shown.some(feed => unseen.has(feed.id));
            return (
              <div
                key={folder.id}
                data-feed-folder={folder.id}
                {...feedDropProps(folder.id)}
                data-feed-drop={isDropTarget(folder.id) || undefined}
                className={cn('flex flex-col gap-px', isDropTarget(folder.id) && FEED_DROP_ON)}
              >
                {editingFolderId === folder.id ? (
                  <FolderNameInput
                    name={folder.name}
                    onDone={next => finishRename(folder.id, folder.name, next)}
                  />
                ) : (
                  <ContextMenu>
                    <ContextMenuTrigger className="relative">
                      <button
                        type="button"
                        title={folder.name}
                        aria-current={on ? 'page' : undefined}
                        aria-controls="app-page-panel"
                        onClick={() => onOpenFolder(folder.id)}
                        className={cn(SUB_ITEM, 'pr-8', on && SUB_ITEM_ON)}
                      >
                        <Folder aria-hidden="true" className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                        {dot && <span role="img" aria-label={`${folder.name}有未看内容`} className={RED_DOT} />}
                      </button>
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={open ? `收起「${folder.name}」` : `展开「${folder.name}」`}
                        onClick={() => toggleFolder(folder.id)}
                        className={cn(CHEVRON_BTN, 'top-[5px]')}
                      >
                        <ChevronRight className={cn('size-3.5 transition-transform duration-150', open && 'rotate-90')} />
                      </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent finalFocus={false}>
                      <ContextMenuItem onClick={() => setEditingFolderId(folder.id)}>重命名</ContextMenuItem>
                      <ContextMenuItem disabled={!anyUnseen} onClick={() => void markFolderSeen(folder.id)}>
                        全部标记已看
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem variant="destructive" onClick={() => void removeFolder(folder.id, folder.name)}>
                        删除文件夹
                      </ContextMenuItem>
                      <div className="px-1.5 pb-1 text-[11px] text-muted-foreground">
                        {members.length} 个源会回到未归类
                      </div>
                    </ContextMenuContent>
                  </ContextMenu>
                )}

                {open && (
                  <div className="ml-[15px] flex flex-col gap-px border-l border-sidebar-border pl-[9px]">
                    {shown.map(feedRow)}
                    {shown.length === 0 && (
                      <div className="px-2 py-1 text-[11px] leading-normal text-muted-foreground">把源拖到这里</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {unfiled.map(feedRow)}

          <button
            type="button"
            aria-current={discoverOn ? 'page' : undefined}
            aria-controls="app-page-panel"
            onClick={onOpenDiscover}
            className={cn(SUB_ITEM, 'text-muted-foreground', discoverOn && SUB_ITEM_ON)}
          >
            <Plus aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">发现更多源</span>
          </button>
        </div>
      )}
    </SidebarMenuItem>
  );
}
