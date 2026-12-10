/**
 * AppSidebar — 左侧常驻主导航。
 *
 * 一级项三个：概览、订阅、主题（设置在底部）。下面单独一行「待整理」（一直在，空着也在，好让人知道有这个地方；
 * 有没看过的资料亮红点），它不是主题，所以不放进「置顶主题」那一节。再下面一节「置顶主题」：小标题右边「+」新建主题，
 * 下面是用户手动固定的主题（见 topicPinsStore）。
 * 视觉照已验收的原型（侧边栏设计方案 · App.dc.html）：一级项与置顶主题同高同字号，置顶主题前面一个灰色「#」。
 *
 * 没有跨主题的资料表：资料都该在主题里，还没放进主题的在「待整理」列表（见 TriagePage），点它进那张列表。
 * 订阅的分类、每日速递、管理源也都不在侧栏里：速递挪进概览，分类变成订阅页「来源」筛选的分组，管理源在订阅页右上角。
 *
 * 高亮：
 * - 订阅体系（列表 / 条目正文 / 管理源 / 发现）亮「订阅」；
 * - 停在已固定主题上亮那一行，停在待整理列表上亮「待整理」；
 * - 其余工作台页面按栈里最近的 tab 亮「概览」或「主题」。
 *
 * 固定主题可以拖着换顺序；首页的主题卡按 TOPIC_DRAG_TYPE 拖进「置顶主题」这一节即固定。
 * 本文件的拖拽是 HTML5 拖放；发起拖动的元素不能是 <button>（WebKit 拖不起来）。
 *
 * 顶上一行（48px，也是拖拽带）给 macOS overlay 标题栏的红绿灯：三颗灯实测约 60 宽，在 x≈10–70、中线 y≈32，
 * 正好压在 80px 窄栏的中轴上，所以折叠态的窄栏比 shadcn 默认的 3rem 宽（见 App.tsx 里覆盖的 --sidebar-width-icon）。
 * 展开时这一行右端是收起按钮（与红绿灯同一条中线）；折叠时按钮挪到红绿灯正下方、当窄栏第一格。
 * 尺寸照原型（主题首页文件排版 · Main.dc.html）：每一行 32 高、行与行间距 4（步距 36），展开和折叠都一样；
 * 第一项顶边离红绿灯中线 20（48 的顶行 + 4）。折叠态每项是 32px 方块。图标一律 14、字 13（design-spec §3「侧栏一级项」）。
 * 侧栏与内容之间不画竖线，靠底色分开；那条缝上是 shadcn 的 SidebarRail，悬停出一条细线。
 * 2026-12-02 起这条缝能拖（usePanelResize，照已验收原型「侧边栏拖拽原型」）：展开宽 200–236，最宽就是原来的 236（用户定的，不许更宽），
 * 往窄拖过 140（200 与窄栏 80 的中点）吸附成窄栏，从窄栏往右拖回来重新展开；点一下照旧收起 / 展开，双击回 236。宽度记在本机。
 * 主题工作区左边文件树的收起照同一套样子（方形面板按钮 + 边缘细线，见 WikiPageShell）。
 * Windows 有原生标题栏，没有灯，这一行只放收起按钮。
 *
 * 折叠态只留三个一级项的图标，「待整理」与「置顶主题」都不渲染，红点降级成图标右上角的小点。降级是条件渲染不是 CSS 隐藏——
 * 两种形态同时挂在 DOM 里读屏会念两遍。
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { clampPanelWidth, usePanelResize } from '@/hooks/usePanelResize';
import { Globe, Hash, Inbox, LayoutGrid, PanelLeftClose, PanelLeftOpen, Plus, Rss, Settings, X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { i18nAvailable, setUiLanguage } from '@/i18n';
import type { UiLanguage } from '@/i18n';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useInboxStore } from '@/stores/inboxStore';
import { useUnclassifiedBooks } from '@/hooks/useUnclassifiedBooks';
import { selectPinnedRels, pinTopic, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiStructure } from '@/hooks/data';
import { useFlipList } from '@/lib/motion';
import { SidebarActiveIndicator } from '@/components/SidebarActiveIndicator';

/** home = 概览（工作台首页），questions = 主题首页，feeds = 订阅 */
export type TabKey = 'home' | 'questions' | 'feeds';

/** 折叠态窄栏：红绿灯（x≈10–70）左右各留 10，灯的中线与图标列的中轴重合；比 shadcn 默认的 3rem 宽 */
export const SIDEBAR_WIDTH_ICON = '5rem';

/** 展开态宽度：默认也是最宽（照原型 .sb），拖窄最多到 200，再窄就吸附成窄栏 */
export const SIDEBAR_MAX_WIDTH = 236;
export const SIDEBAR_MIN_WIDTH = 200;
/** 窄栏宽（= SIDEBAR_WIDTH_ICON），拖拽算吸附点用 */
const SIDEBAR_RAIL_WIDTH = 80;

// 宽度是单机偏好：落 localStorage，读不到或越界就回到默认
const SIDEBAR_WIDTH_KEY = 'wenji.sidebar.width';
export function readSidebarWidth(): number {
  try {
    const value = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return value > 0 ? clampPanelWidth(value, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH) : SIDEBAR_MAX_WIDTH;
  } catch {
    return SIDEBAR_MAX_WIDTH;
  }
}
export function writeSidebarWidth(width: number) {
  try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width)); } catch { /* 存不下就只记这一程 */ }
}

/** 折叠态把一级项收成 32px 方块，靠左右内边距把它摆到窄栏正中（(80-32)/2 = 24px） */
const ICON_INSET = 'group-data-[collapsible=icon]:px-6';

/** 一级项与底部两项的列表：32 高的行之间留 4（步距 36），折叠成窄栏也一样 */
const RAIL_MENU = 'gap-1';

/** 当前一级项：浮起的白块，与主题文件树里当前文件同一个样子 */
// 选中的白底卡片由 SidebarActiveIndicator 画（会在几项之间滑动），按钮自己选中时不再上底色
const MAIN_ON = 'h-8 data-active:bg-transparent data-active:hover:bg-transparent';

/** 置顶主题 / 待整理一行：与一级项同高同字号；选中只加底色，不加粗 */
const PIN_ROW = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-ui text-sidebar-foreground outline-hidden ring-sidebar-ring hover:bg-sidebar-accent focus-visible:ring-2';
const PIN_ROW_ON = 'bg-sidebar-accent';

/** 红点（.dot.red）；折叠态的 .pip 再加定位与一圈侧栏底色 */
const RED_DOT = 'size-1.5 shrink-0 rounded-full bg-unread';
const PIP = 'pointer-events-none absolute top-[7px] right-[7px] ring-2 ring-sidebar';

type DropHint = { rel: string; after: boolean } | 'zone' | null;

export function AppSidebar({
  width = SIDEBAR_MAX_WIDTH, onWidthChange,
  activeTab, topicsHomeActive = false, triageActive = false, currentRel = null,
  onOpenOverview, onOpenFeeds, onOpenTopicsHome, onOpenTopic, onOpenTriage, onNewTopic, onOpenSettings,
}: {
  /** 展开宽（px）；拖分界线改它 */
  width?: number;
  onWidthChange?: (width: number) => void;
  /** 当前属于哪个一级项（详情页按栈里最近的 tab 算） */
  activeTab: TabKey;
  /** 正停在主题首页本身 */
  topicsHomeActive?: boolean;
  /** 停在待整理列表上 */
  triageActive?: boolean;
  /** 停在某个 wiki 页上时它的 rel；是已固定主题就亮那一行 */
  currentRel?: string | null;
  onOpenOverview: () => void;
  onOpenFeeds: () => void;
  onOpenTopicsHome: () => void;
  onOpenTopic: (rel: string) => void;
  /** 「待整理」：进待整理列表 */
  onOpenTriage: () => void;
  /** 「置顶主题」右边的「+」：去主题首页开新建主题弹窗 */
  onNewTopic: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation(['sidebar', 'common']);
  const { state, open, setOpen, toggleSidebar } = useSidebar();
  const collapsed = state === 'collapsed';
  const rail = usePanelResize({
    open,
    width,
    min: SIDEBAR_MIN_WIDTH,
    max: SIDEBAR_MAX_WIDTH,
    defaultWidth: SIDEBAR_MAX_WIDTH,
    collapsedWidth: SIDEBAR_RAIL_WIDTH,
    onOpenChange: setOpen,
    onWidthChange: next => onWidthChange?.(next),
    // 宽度变量挂在 SidebarProvider 的外层上；拖动中 data-resizing 让侧栏开合跳过 FLIP 动画（见 ui/sidebar.tsx）
    target: handle => handle.closest<HTMLElement>('[data-slot="sidebar-wrapper"]'),
    apply: (wrapper, px) => wrapper.style.setProperty('--sidebar-width', `${px}px`),
  });
  const root = useWikiStore(s => s.root);
  const index = useWikiStructure();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);
  const error = useWikiIndexStore(s => s.error);
  const pins = useTopicPinsStore(s => s.pins);
  const hasNewItems = useInboxStore(s => s.unseenTodayCount > 0);

  // 固定主题的种子：该根的索引第一次建好时种一次（store 里没有记录才真的种）
  const questionPages = index.byType.question;
  useEffect(() => {
    if (!root || indexedRoot !== root || loading || error) return;
    useTopicPinsStore.getState().seedIfAbsent(root, questionPages);
  }, [root, indexedRoot, loading, error, questionPages]);

  const indexReady = !root || indexedRoot === root;
  /** 还没放进主题的资料（就绪前一律当没有） */
  const triageBooks = useUnclassifiedBooks();
  const triageUnread = triageBooks.some(book => book.firstOpenedAt == null);

  const pinned = useMemo(() => selectPinnedRels(pins, root, index), [pins, root, index]);
  const pinOn = currentRel !== null && pinned.includes(currentRel);
  // 固定 / 取消固定 / 拖动排序后，其余行 FLIP 滑到新位置（150ms）；首次出现的行没有旧位置，不动
  const pinListRef = useFlipList<HTMLDivElement>([pinned]);
  const inboxOn = triageActive;

  const overviewOn = activeTab === 'home' && !pinOn && !inboxOn;
  const feedsOn = activeTab === 'feeds';
  const topicsOn = activeTab === 'questions' && !pinOn && !inboxOn;
  const topicsMainOn = topicsOn || (topicsHomeActive && !pinOn);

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
    pinTopic(root, rel, page.title, at);
    endDrag();
  };

  const mainItem = (key: string, label: string, Icon: typeof Rss, on: boolean, onClick: () => void, dot = false, dotLabel = '') => (
    <SidebarMenuItem>
      <div className="relative" data-indicator-key={key}>
        <SidebarMenuButton
          tooltip={label}
          isActive={on}
          className={MAIN_ON}
          aria-current={on ? 'page' : undefined}
          aria-controls="app-page-panel"
          onClick={onClick}
        >
          <Icon />
          <span className="flex-1 truncate">{label}</span>
          {!collapsed && dot && <span role="img" aria-label={dotLabel} className={RED_DOT} />}
        </SidebarMenuButton>
        {collapsed && dot && <span role="img" aria-label={dotLabel} className={cn(RED_DOT, PIP)} />}
      </div>
    </SidebarMenuItem>
  );

  return (
    // 不画侧栏右边那条竖线：灰底侧栏贴着内容区，靠底色分开
    <Sidebar collapsible="icon" className="group-data-[side=left]:border-r-0">
      {/* 红绿灯那一行（不画灯，只让出来并留成拖拽区）：展开时右端是收起按钮，与灯同一条中线 */}
      <div data-drag-region="deep" className="flex h-12 shrink-0 items-start justify-end px-2.5 pt-4.5">
        {!collapsed && (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={t('collapseSidebar')}
            aria-expanded="true"
            title={t('collapseSidebarShortcut')}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            <PanelLeftClose aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </div>

      <SidebarContent>
        <SidebarGroup className={cn('px-2.5 pt-1 pb-2', ICON_INSET)}>
          <SidebarMenu className={cn(RAIL_MENU, 'relative')}>
            {/* 选中底块：必须是第一个子元素，才压在按钮下面 */}
            <SidebarActiveIndicator activeKey={overviewOn ? 'overview' : feedsOn ? 'feeds' : topicsMainOn ? 'topics' : null} />
            {/* 折叠时展开按钮在红绿灯正下方、当窄栏第一格（灯占满了窄栏那一行，放不下并排），与一级项同一套节奏 */}
            {collapsed && (
              <SidebarMenuItem>
                <SidebarMenuButton tooltip={t('expandSidebarShortcut')} aria-label={t('expandSidebar')} aria-expanded="false" onClick={toggleSidebar}>
                  <PanelLeftOpen className="size-3.5" />
                  <span className="flex-1 truncate">{t('expandSidebar')}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
            {mainItem('overview', t('overview'), LayoutGrid, overviewOn, onOpenOverview)}
            {mainItem('feeds', t('feeds'), Rss, feedsOn, onOpenFeeds, hasNewItems, t('feedsHaveNewItems'))}
            {mainItem('topics', t('topics'), Hash, topicsMainOn, onOpenTopicsHome)}
          </SidebarMenu>

          {!collapsed && (
            <button
              type="button"
              aria-current={inboxOn ? 'page' : undefined}
              aria-controls="app-page-panel"
              onClick={onOpenTriage}
              className={cn(PIN_ROW, 'mt-4', inboxOn && PIN_ROW_ON)}
            >
              <Inbox aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{t('triage')}</span>
              {triageUnread && <span role="img" aria-label={t('triageHasUnread')} className={RED_DOT} />}
            </button>
          )}

          {!collapsed && (
            <section
              aria-label={t('pinnedTopics')}
              data-testid="pinned-section"
              data-drop-zone={dropHint === 'zone' || undefined}
              onDragOver={onZoneDragOver}
              onDragLeave={onZoneDragLeave}
              onDrop={onZoneDrop}
              className={cn('mt-3 rounded-md', dropHint === 'zone' && 'bg-primary/6 ring-1 ring-primary/30')}
            >
              <div className="flex h-6 items-center justify-between pr-1 pl-2">
                <span className="text-meta text-muted-foreground">{t('pinnedTopics')}</span>
                <button
                  type="button"
                  aria-label={t('newTopic')}
                  title={t('newTopic')}
                  onClick={onNewTopic}
                  className="flex size-5 items-center justify-center rounded-sm text-muted-foreground outline-hidden hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                >
                  <Plus className="size-3" />
                </button>
              </div>

              <div ref={pinListRef} data-testid="pinned-topic-list" className="mt-0.5 flex flex-col gap-1">
                {pinned.map(rel => {
                  const title = index.byRel.get(rel)?.title ?? rel;
                  const on = currentRel === rel;
                  const hint = dropHint && dropHint !== 'zone' && dropHint.rel === rel ? dropHint : null;
                  return (
                    <div
                      key={rel}
                      data-pin={rel}
                      data-flip-key={rel}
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
                        PIN_ROW, 'group/pin cursor-pointer select-none pr-1',
                        on && PIN_ROW_ON,
                        dragging === rel && 'opacity-40',
                        hint && (hint.after ? 'shadow-[inset_0_-2px_0_var(--primary)]' : 'shadow-[inset_0_2px_0_var(--primary)]'),
                      )}
                    >
                      <span aria-hidden="true" className={cn('w-3.5 shrink-0 text-center text-xs', on ? 'text-foreground' : 'text-fg-4')}>#</span>
                      <button
                        type="button"
                        aria-current={on ? 'page' : undefined}
                        aria-controls="app-page-panel"
                        className="h-full min-w-0 flex-1 truncate text-left outline-hidden"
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
                        className="hidden size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground group-focus-within/pin:flex group-hover/pin:flex hover:bg-foreground/8 hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  );
                })}

                {pinned.length === 0 && indexReady && (
                  <div className="px-2 pt-0.5 pb-1.5 text-meta leading-normal text-muted-foreground">
                    {t('pinnedEmpty')}
                  </div>
                )}
              </div>
            </section>
          )}
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className={cn('px-2.5 py-2', ICON_INSET)}>
        <SidebarMenu className={RAIL_MENU}>
          {i18nAvailable && <LanguageMenuItem collapsed={collapsed} />}
          <SidebarMenuItem>
            <SidebarMenuButton tooltip={t('settings')} className="h-8" onClick={onOpenSettings}>
              <Settings className="size-3.5" />
              <span className="flex-1 truncate">{t('settings')}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      {/* 侧栏与内容之间那条缝：悬停出细线；拖动调宽、拖过头吸附收起，点一下收起 / 展开，双击回默认宽（键盘走上面的按钮或 ⌘B） */}
      {/* 只给鼠标：tabIndex -1、不进读屏树，免得和上面的按钮重名念两遍 */}
      <SidebarRail
        aria-hidden="true"
        title={collapsed ? t('expandSidebarShortcut') : t('resizeSidebarHint')}
        className="cursor-col-resize! touch-none active:after:bg-fg-4"
        {...rail}
      />
    </Sidebar>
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
  // 语言从 useTranslation 取（语言一变就重渲）：React Compiler 会记住渲染结果，渲染中读模块级的当前语言不会跟着变
  const { t, i18n } = useTranslation(['sidebar', 'common']);
  const current: UiLanguage = i18n.language === 'en' ? 'en' : 'zh';
  const target = current === 'zh' ? 'en' : 'zh';

  if (collapsed) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={t('switchLanguage', { lang: t(`common:language.${target}`) })}
          onClick={() => void setUiLanguage(target)}
        >
          <Globe className="size-3.5" />
          <span className="flex-1 truncate">{t('language')}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  // 侧栏拖窄后这一行放不下「Language」：行宽不到 12.5rem 就只留地球图标 + 分段开关（容器查询，跟着拖动实时变）
  return (
    <SidebarMenuItem className="@container/lang">
      <div className="flex h-8 w-full items-center gap-2 p-2 text-ui [&_svg]:size-3.5 [&_svg]:shrink-0">
        <Globe className="size-3.5" />
        <span className="min-w-0 flex-1 truncate @max-[12.5rem]/lang:hidden">{t('language')}</span>
        <div
          role="radiogroup"
          aria-label={t('language')}
          className="ml-auto flex shrink-0 items-center rounded-md border border-sidebar-border bg-sidebar-accent p-0.5"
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
                  'flex h-5 items-center rounded-xs border px-2 text-xs leading-none transition-colors focus-visible:outline-2 focus-visible:outline-ring',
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
