/**
 * AppSidebar — 左侧常驻主导航。
 *
 * 一级项三个：概览、订阅、主题（设置在底部）。下面一节「置顶主题」：小标题右边「+」新建主题，
 * 先是「待归类」（有没放进任何主题的资料才出现），再是用户手动固定的主题（见 topicPinsStore）。
 * 视觉照已验收的原型（侧边栏设计方案 · App.dc.html）：一级项与置顶主题同高同字号，置顶主题前面一个灰色「#」。
 *
 * 资料列表不在侧栏里挂一级入口了：主题首页右上角「资料」进全部资料，「待归类」直接进资料表的「未归类」筛选。
 * 订阅的分类、每日速递、管理源也都不在侧栏里：速递挪进概览，分类变成订阅页「来源」筛选的分组，管理源在订阅页右上角。
 *
 * 高亮：
 * - 订阅体系（列表 / 条目正文 / 管理源 / 发现）亮「订阅」；
 * - 停在已固定主题上亮那一行，停在资料表上亮「待归类」（筛的正好是未归类时）或「主题」；
 * - 其余工作台页面按栈里最近的 tab 亮「概览」或「主题」。
 *
 * 固定主题可以拖着换顺序；首页的主题卡按 TOPIC_DRAG_TYPE 拖进「置顶主题」这一节即固定。
 * 本文件的拖拽是 HTML5 拖放；发起拖动的元素不能是 <button>（WebKit 拖不起来）。
 *
 * 顶上先空出一条 34px 的拖拽带给 macOS overlay 标题栏的红绿灯：灯在 x≈12–66，
 * 所以折叠态的窄栏也得比 shadcn 默认的 3rem 宽（见 App.tsx 里覆盖的 --sidebar-width-icon）。
 * Windows 有原生标题栏，这一条只留一点点留白。
 *
 * 折叠态只留三个一级项的图标，「置顶主题」整节不渲染，红点降级成图标右上角的小点。降级是条件渲染不是 CSS 隐藏——
 * 两种形态同时挂在 DOM 里读屏会念两遍。
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { BookOpen, ChevronLeft, Globe, Hash, Inbox, LayoutGrid, Plus, Rss, Settings, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { currentUiLanguage, i18nAvailable, setUiLanguage } from '@/i18n';
import type { UiLanguage } from '@/i18n';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { isMac } from '@/lib/platform';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';
import { useInboxStore } from '@/stores/inboxStore';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { selectPinnedRels, pinTopic, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';

/** home = 概览（工作台首页），questions = 主题首页，feeds = 订阅 */
export type TabKey = 'home' | 'questions' | 'feeds';

/** 折叠态窄栏要放得下红绿灯（x≈12–66），比 shadcn 默认的 3rem 宽 */
export const SIDEBAR_WIDTH_ICON = '4.5rem';

/** 展开态宽度，照原型 .sb */
export const SIDEBAR_WIDTH = '236px';

/** 折叠态把一级项收成 32px 方块，靠左右内边距把它摆到窄栏正中（(72-32)/2 = 20px） */
const ICON_INSET = 'group-data-[collapsible=icon]:px-5';

/** 置顶主题 / 待归类一行：与一级项同高同字号；选中只加底色，不加粗 */
const PIN_ROW = 'flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] text-sidebar-foreground outline-hidden ring-sidebar-ring hover:bg-sidebar-accent focus-visible:ring-2';
const PIN_ROW_ON = 'bg-sidebar-accent';

/** 红点（.dot.red）；折叠态的 .pip 再加定位与一圈侧栏底色 */
const RED_DOT = 'size-1.5 shrink-0 rounded-full bg-red-500';
const PIP = 'pointer-events-none absolute top-[7px] right-[7px] ring-2 ring-sidebar';

type DropHint = { rel: string; after: boolean } | 'zone' | null;

export function AppSidebar({
  activeTab, topicsHomeActive = false, materialsActive = false, unclassifiedActive = false, currentRel = null,
  onOpenOverview, onOpenFeeds, onOpenTopicsHome, onOpenTopic, onOpenUnclassified, onNewTopic, onOpenSettings,
}: {
  /** 当前属于哪个一级项（详情页按栈里最近的 tab 算） */
  activeTab: TabKey;
  /** 正停在主题首页本身 */
  topicsHomeActive?: boolean;
  /** 停在资料表（或从资料表进的阅读壳）上 */
  materialsActive?: boolean;
  /** 资料表筛的正好是「未归类」：亮「待归类」 */
  unclassifiedActive?: boolean;
  /** 停在某个 wiki 页上时它的 rel；是已固定主题就亮那一行 */
  currentRel?: string | null;
  onOpenOverview: () => void;
  onOpenFeeds: () => void;
  onOpenTopicsHome: () => void;
  onOpenTopic: (rel: string) => void;
  /** 「待归类」：资料表筛到未归类 */
  onOpenUnclassified: () => void;
  /** 「置顶主题」右边的「+」：去主题首页开新建主题弹窗 */
  onNewTopic: () => void;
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
  const hasNewItems = useInboxStore(s => s.unseenTodayCount > 0);

  // 固定主题的种子：该根的索引第一次建好时种一次（store 里没有记录才真的种）
  const questionPages = index.byType.question;
  useEffect(() => {
    if (!root || indexedRoot !== root || loading || error) return;
    useTopicPinsStore.getState().seedIfAbsent(root, questionPages);
  }, [root, indexedRoot, loading, error, questionPages]);

  const indexReady = !root || indexedRoot === root;
  /** 没放进任何主题的资料；索引或书库还没就绪时一律当没有，免得「待归类」闪一下 */
  const unclassified = useMemo(() => {
    if (!booksLoaded || !root || indexedRoot !== root || loading) return [];
    const owned = buildBookTopicIndex(index);
    return books.filter(book => !owned.has(book.id));
  }, [books, booksLoaded, index, root, indexedRoot, loading]);
  const unclassifiedUnread = unclassified.some(book => book.firstOpenedAt == null);

  const pinned = useMemo(() => selectPinnedRels(pins, root, index), [pins, root, index]);
  const pinOn = currentRel !== null && pinned.includes(currentRel);
  const inboxOn = materialsActive && unclassifiedActive && unclassified.length > 0;

  const overviewOn = activeTab === 'home' && !pinOn && !materialsActive;
  const feedsOn = activeTab === 'feeds';
  const topicsOn = (activeTab === 'questions' || materialsActive) && !pinOn && !inboxOn;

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

  const mainItem = (label: string, Icon: typeof Rss, on: boolean, onClick: () => void, dot = false, dotLabel = '') => (
    <SidebarMenuItem>
      <div className="relative">
        <SidebarMenuButton
          tooltip={label}
          isActive={on}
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
            {mainItem(t('overview'), LayoutGrid, overviewOn, onOpenOverview)}
            {mainItem(t('feeds'), Rss, feedsOn, onOpenFeeds, hasNewItems, t('feedsHaveNewItems'))}
            {mainItem(t('topics'), Hash, topicsOn || (topicsHomeActive && !pinOn), onOpenTopicsHome)}
          </SidebarMenu>

          {!collapsed && (
            <section
              aria-label={t('pinnedTopics')}
              data-testid="pinned-section"
              data-drop-zone={dropHint === 'zone' || undefined}
              onDragOver={onZoneDragOver}
              onDragLeave={onZoneDragLeave}
              onDrop={onZoneDrop}
              className={cn('mt-4 rounded-md', dropHint === 'zone' && 'bg-primary/6 ring-1 ring-primary/30')}
            >
              <div className="flex h-6 items-center justify-between pr-1 pl-2">
                <span className="text-[11px] text-muted-foreground">{t('pinnedTopics')}</span>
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

              <div data-testid="pinned-topic-list" className="mt-0.5 flex flex-col gap-px">
                {unclassified.length > 0 && (
                  <button
                    type="button"
                    aria-current={inboxOn ? 'page' : undefined}
                    aria-controls="app-page-panel"
                    onClick={onOpenUnclassified}
                    className={cn(PIN_ROW, inboxOn && PIN_ROW_ON)}
                  >
                    <Inbox aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{t('unclassified')}</span>
                    {unclassifiedUnread && <span role="img" aria-label={t('unclassifiedHasUnread')} className={RED_DOT} />}
                  </button>
                )}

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
                        PIN_ROW, 'group/pin cursor-pointer select-none pr-1',
                        on && PIN_ROW_ON,
                        dragging === rel && 'opacity-40',
                        hint && (hint.after ? 'shadow-[inset_0_-2px_0_var(--primary)]' : 'shadow-[inset_0_2px_0_var(--primary)]'),
                      )}
                    >
                      <span aria-hidden="true" className={cn('w-3.5 shrink-0 text-center text-xs', on ? 'text-foreground' : 'text-muted-foreground/70')}>#</span>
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
                  <div className="px-2 pt-0.5 pb-1.5 text-[11px] leading-normal text-muted-foreground">
                    {t('pinnedEmpty')}
                  </div>
                )}
              </div>
            </section>
          )}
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
