/**
 * appContextService.ts — get_app_context 的 app 侧：把「用户此刻在 app 里看着什么」组装成 core 的 AppContext。
 *
 * app 没有全局的导航 store：当前屏是 App.tsx 里导航栈的栈顶，标签页在各个宿主自己的 reducer 里。
 * 所以用最小的「发布」机制——App 每次换屏把栈顶那一屏写进这里的模块级变量（publishAppView），
 * 每套标签（主题工作区 / wiki 页、速递、订阅条目）由 usePageTabs 按宿主 rel 各写一份（publishPageTabs）；
 * MCP 调用来了再现取一次（captureAppContext），组装时按当前屏挑对应宿主那份。
 * 不引入新的 store 库，也不让界面为了这件工具多渲染一次。
 *
 * 组装本身是纯函数（buildAppContext）：输入导航状态与几张查表，输出 AppContext，单测覆盖映射与省略。
 * 屏 → view：工作台首页 'home'、主题首页（全部主题的列表，没有「当前主题」）'other'、订阅 'feeds'、待整理列表 'materials'、
 * 阅读壳 'reader'、订阅条目 'feed_item'（整页，或订阅页里聚焦在条目标签上）；wiki 页按索引里的类型分——主题页 'topic'，
 * 其余（含旧输出文档那一屏）'document'。侧栏高亮的 tab 不参与：主题 / 文档看页面本身就分得清，
 * 从哪个 tab 进来的不改变用户眼前是什么。
 * 拿不准的字段一律省略而不是填错（索引里查不到的页、书库里查不到的书、订阅里查不到的条目）。
 */

import {
  BOOK_KIND_LABEL, appContextBook, appContextPageKind, clipSelection, feedItemShortId,
  type AppContext, type AppContextView, type McpUiLanguage,
} from '@reading/core/tools';
import { currentUiLanguage } from '@/i18n';
import type { TabKey } from '@/components/AppSidebar';
import type { TabsState } from '@/components/wiki/pageTabs';
import { topicOf, type ReaderFrom } from '@/types/navigation';
import { excerptRelForSource, topicDirOf } from '@/services/wiki/wikiLayout';

/** App.tsx 导航栈里一屏的形状（AppView 的结构子集，App 那份类型是组件内私有的） */
export type PublishedView =
  | { page: 'tab'; tab: TabKey }
  | { page: 'triage' }
  | { page: 'reader'; bookId: string; from?: ReaderFrom }
  | { page: 'feedItem'; itemId: string }
  | { page: 'wiki'; rel: string }
  | { page: 'outputDoc'; rel: string };

/** 一套标签的快照：宿主页 rel、全部标签（按栏、按顺序）、聚焦栏的当前标签 */
export interface PublishedTabs {
  mainRel: string;
  tabs: { rel: string; main: boolean }[];
  focusedRel: string | null;
}

/** 组装的输入：导航状态 + 查表（查不到返回 undefined，对应字段省略） */
export interface AppContextInput {
  view: PublishedView | null;
  /** 发布着的全部标签（每个宿主一份）；组装时按当前屏挑宿主对得上的那份，窄屏没有标签就不在里面 */
  tabs: PublishedTabs[];
  uiLanguage: McpUiLanguage;
  capturedAt: string;
  selection: string | null | undefined;
  page: (rel: string) => { title: string; type: string } | undefined;
  book: (id: string) => { title: string; relPath?: string | null } | undefined;
  feedItem: (id: string) => { title: string } | undefined;
  /** 正在看的速递日期（概览的速递卡片发布）；不在看速递就是 null */
  digest?: string | null;
  /** 选中文字给全文（内置助手的 get_app_context 带 full: true）；默认截到 SELECTION_MAX */
  fullSelection?: boolean;
  /** 主题页 rel → 主题文件夹（wiki 相对路径）；老布局没有文件夹返回 undefined */
  topicFolder?: (rel: string) => string | undefined;
  /** 主题名 → 主题介绍.md 里它那一行的简介；没写返回 undefined */
  topicIntro?: (title: string) => string | undefined;
}

/** 简介只取第一句：到第一个句末标点为止，太长截断 */
const TOPIC_INTRO_MAX = 200;
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = /^.+?(?:[。！？!?]|\.(?=\s|$))/.exec(flat);
  const sentence = m ? m[0] : flat;
  return Array.from(sentence).slice(0, TOPIC_INTRO_MAX).join('');
}

/** 工作区「原文」标签的哨兵 rel（同 components/wiki/DocCard 的 BOOK_TAB_PREFIX；那边是组件文件，这里不引它） */
const BOOK_TAB_PREFIX = 'book:';
/** 订阅页两套标签的宿主 rel 与条目标签前缀（同 InboxPage 的 ITEMS_TAB_REL / DIGEST_TAB_REL / feedTabRel） */
const FEED_ITEMS_HOST_REL = 'items';
const DIGEST_HOST_REL = 'digest';
const FEED_TAB_PREFIX = 'feed:';
/** 订阅条目在 open_tabs 里的类型说法 */
// i18n-exception: 报给模型的类型说法（同 core 的 BOOK_KIND_LABEL「资料」），不是界面文案
const FEED_ITEM_KIND_LABEL = '订阅文章';

function bookIdOfTabRel(rel: string): string | null {
  return rel.startsWith(BOOK_TAB_PREFIX) ? rel.slice(BOOK_TAB_PREFIX.length) || null : null;
}

function itemIdOfTabRel(rel: string): string | null {
  return rel.startsWith(FEED_TAB_PREFIX) ? rel.slice(FEED_TAB_PREFIX.length) || null : null;
}

let currentView: PublishedView | null = null;
/** 按宿主 rel 存的标签快照；owner 是发布方的身份，清理时只清自己发布的那份 */
const currentTabs = new Map<string, { tabs: PublishedTabs; owner?: object }>();
let currentDigest: string | null = null;

/**
 * 速递页的当前日期变了时调（DigestWorkspace）；null = 不在看速递了（卸载 / 没有焦点日期）。
 * 卸载时只清自己发布的那一天：换页时新的发布可能先于旧的清理到达。
 */
export function publishDigestDate(date: string | null, previous?: string | null): void {
  if (date) currentDigest = date;
  else if (!previous || currentDigest === previous) currentDigest = null;
}

/** App 换屏时调：导航栈栈顶那一屏 */
export function publishAppView(view: PublishedView): void {
  currentView = view;
}

/**
 * 某套标签变了时调（usePageTabs）；state 为 null = 这套标签不在了（卸载 / 窄屏）。
 * 各宿主各存一份，互不覆盖；卸载时只清自己那一份：同一宿主新挂的发布可能先于旧的清理到达，
 * 给了 owner 就只在那份仍是自己发布的时候才清。
 */
export function publishPageTabs(mainRel: string, state: TabsState | null, owner?: object): void {
  if (!state) {
    const entry = currentTabs.get(mainRel);
    if (entry && (!owner || !entry.owner || entry.owner === owner)) currentTabs.delete(mainRel);
    return;
  }
  const focused = state.panes.find(pane => pane.id === state.focusedPane) ?? state.panes[0];
  const focusedTab = focused?.tabs.find(tab => tab.id === focused.activeId) ?? null;
  currentTabs.set(mainRel, {
    owner,
    tabs: {
      mainRel,
      tabs: state.panes.flatMap(pane => pane.tabs.map(tab => ({ rel: tab.rel, main: !!tab.main }))),
      focusedRel: focusedTab?.rel ?? null,
    },
  });
}

/**
 * 用户眼前的 wiki 页（rel）：当前这一屏的焦点标签在前，再是同一屏别的标签（分栏另一边那页），最后是这一屏的宿主页。
 * 不在 wiki 页 / 文档页时为空。单元测评按它找当前是哪个学习单元（services/agent/assessmentBinding）
 */
export function visibleWikiRels(): string[] {
  const view = currentView;
  if (!view || (view.page !== 'wiki' && view.page !== 'outputDoc')) return [];
  const tabs = currentTabs.get(view.rel)?.tabs;
  const rels = [tabs?.focusedRel, ...(tabs?.tabs.map(tab => tab.rel) ?? []), view.rel];
  return [...new Set(rels.filter((rel): rel is string => !!rel && /\.md$/i.test(rel)))];
}

/** 测试用：清掉发布过的状态 */
export function resetPublishedAppState(): void {
  currentView = null;
  currentTabs.clear();
  currentDigest = null;
}

/** 当前资料那一项，外加摘录页（用户的高亮和笔记）：原文旁边的「<原文名> 摘录.md」在索引里才带 */
function bookWithExcerpts(id: string, book: { title: string; relPath?: string | null }, input: AppContextInput): NonNullable<AppContext['book']> {
  const out = appContextBook(id, book);
  if (book.relPath) {
    const excerpts = excerptRelForSource(book.relPath);
    if (input.page(excerpts)) out.excerpts = excerpts;
  }
  return out;
}

/** 一个标签（或一页）的标题与类型：原文标签查书库，其余查 wiki 索引；都查不到返回 null */
function describeRel(rel: string, input: AppContextInput): { title: string; kind: string } | null {
  const bookId = bookIdOfTabRel(rel);
  if (bookId) {
    const book = input.book(bookId);
    return book ? { title: book.title, kind: BOOK_KIND_LABEL } : null;
  }
  const page = input.page(rel);
  const kind = page ? appContextPageKind(page.type) : undefined;
  return page && kind ? { title: page.title, kind } : null;
}

/** 当前主题：名字 + 文件夹 + 一句话简介（查不到的省略） */
function fillTopic(out: AppContext, rel: string, title: string, input: AppContextInput): void {
  out.topic = title;
  const folder = input.topicFolder?.(rel);
  if (folder) out.topic_folder = folder;
  const intro = input.topicIntro?.(title);
  const sentence = intro ? firstSentence(intro) : '';
  if (sentence) out.topic_intro = sentence;
}

/** 把一个 rel 填进 page 或 book 字段（原文标签填 book，wiki 页填 page） */
function fillFocused(out: AppContext, rel: string, input: AppContextInput): void {
  const bookId = bookIdOfTabRel(rel);
  if (bookId) {
    const book = input.book(bookId);
    if (book) out.book = bookWithExcerpts(bookId, book, input);
    return;
  }
  const page = input.page(rel);
  const kind = page ? appContextPageKind(page.type) : undefined;
  if (page && kind) out.page = { title: page.title, kind, path: rel };
}

/**
 * wiki 页 / 文档那一屏：宿主页是主题就是 'topic'，否则是 'document'。
 * 聚焦的标签不是宿主页时，page / book 填聚焦的那一个（用户眼前的是它）；open_tabs 列出全部标签，
 * 主题工作区不画主标签，所以宿主页是主题时不列它。
 */
function fillWiki(out: AppContext, rel: string, input: AppContextInput): void {
  const host = input.page(rel);
  if (!host) {
    out.view = 'other';
    return;
  }
  const isTopic = host.type === 'question';
  out.view = isTopic ? 'topic' : 'document';
  if (isTopic) fillTopic(out, rel, host.title, input);

  const tabs = input.tabs.find(entry => entry.mainRel === rel) ?? null;
  const focusedRel = tabs?.focusedRel ?? rel;
  if (focusedRel !== rel || !isTopic) fillFocused(out, focusedRel, input);

  if (tabs) {
    const listed = tabs.tabs
      .filter(tab => !(isTopic && tab.main))
      .map(tab => describeRel(tab.rel, input))
      .filter((tab): tab is { title: string; kind: string } => tab !== null);
    if (listed.length) out.open_tabs = listed;
  }
}

function fillFeedItem(out: AppContext, itemId: string, input: AppContextInput): void {
  const item = input.feedItem(itemId);
  if (item) out.feed_item = { title: item.title, short_id: feedItemShortId(itemId) };
}

/**
 * 订阅页那一屏：条目列表与速递是同一屏里互斥挂着的两个工作区，各有一套标签（宿主 'items' / 'digest'）。
 * 聚焦在条目标签（`feed:<id>`）上 → 'feed_item'；速递聚焦在某一天 → 'digest'；停在列表 / 速递目录上 → 'feeds'。
 * open_tabs 列出开着的条目标签（查不到标题的跳过）。
 */
function fillFeeds(out: AppContext, input: AppContextInput): void {
  out.view = 'feeds';
  const tabs = input.tabs.find(entry => entry.mainRel === FEED_ITEMS_HOST_REL)
    ?? input.tabs.find(entry => entry.mainRel === DIGEST_HOST_REL);
  const focusedItemId = tabs?.focusedRel ? itemIdOfTabRel(tabs.focusedRel) : null;
  if (focusedItemId) {
    out.view = 'feed_item';
    fillFeedItem(out, focusedItemId, input);
  } else if (input.digest) {
    // 订阅页停在速递上：报哪一天，模型照着去 check_feeds read 读
    out.view = 'digest';
    out.digest = input.digest;
  }
  if (tabs) {
    const listed = tabs.tabs
      .map(tab => itemIdOfTabRel(tab.rel))
      .map(itemId => (itemId ? input.feedItem(itemId) : undefined))
      .filter((item): item is { title: string } => !!item)
      .map(item => ({ title: item.title, kind: FEED_ITEM_KIND_LABEL }));
    if (listed.length) out.open_tabs = listed;
  }
}

/** 组装 AppContext（纯函数） */
export function buildAppContext(input: AppContextInput): AppContext {
  const out: AppContext = {
    app_running: true,
    captured_at: input.capturedAt,
    ui_language: input.uiLanguage,
  };
  const { view } = input;
  if (view) {
    switch (view.page) {
      case 'tab': {
        if (view.tab === 'feeds') {
          fillFeeds(out, input);
          break;
        }
        const map: Record<TabKey, AppContextView> = { home: 'home', questions: 'other', feeds: 'feeds' };
        out.view = map[view.tab] ?? 'other';
        // 概览左栏就是每日速递：报正在看哪一天，模型照着去 check_feeds read 读
        if (view.tab === 'home' && input.digest) out.digest = input.digest;
        break;
      }
      case 'triage':
        out.view = 'materials';
        break;
      case 'reader': {
        out.view = 'reader';
        const book = input.book(view.bookId);
        if (book) out.book = bookWithExcerpts(view.bookId, book, input);
        const topicRel = topicOf(view.from);
        const topic = topicRel ? input.page(topicRel) : undefined;
        if (topicRel && topic?.type === 'question') fillTopic(out, topicRel, topic.title, input);
        break;
      }
      case 'feedItem': {
        out.view = 'feed_item';
        fillFeedItem(out, view.itemId, input);
        break;
      }
      case 'wiki':
      case 'outputDoc':
        fillWiki(out, view.rel, input);
        break;
      default:
        out.view = 'other';
    }
  }
  const selection = input.fullSelection ? input.selection?.trim() || undefined : clipSelection(input.selection);
  if (selection) out.selection = selection;
  return out;
}

/** 节点在不在内置助手的面板里（面板根带 .ag-root） */
function inAgentPanel(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  return !!el?.closest('.ag-root');
}

function readSelection(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const sel = window.getSelection();
    if (!sel) return null;
    // 助手面板里选中的（自己发过的话、助手的回复）不是「用户在 app 里选中的内容」，不报
    if (inAgentPanel(sel.anchorNode) || inAgentPanel(sel.focusNode)) return null;
    return sel.toString();
  } catch {
    return null;
  }
}

/**
 * 订阅条目的标题查表：先看 store，store 里没有的（列表分批加载、条目在已加载范围外）按 id 去库里补查；
 * 库里也查不到（或查询失败）就不进表，对应字段省略。
 */
async function resolveFeedItems(
  ids: string[],
  items: { id: string; title: string }[],
): Promise<Map<string, { title: string }>> {
  const found = new Map<string, { title: string }>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const item = items.find(entry => entry.id === id);
    if (item) found.set(id, { title: item.title });
    else missing.push(id);
  }
  if (missing.length) {
    try {
      const { findItemsByIdPrefix } = await import('@/services/feed/feedRepo');
      const rows = await Promise.all(missing.map(id => findItemsByIdPrefix(id)));
      rows.forEach((matches, i) => {
        const item = matches.find(entry => entry.id === missing[i]);
        if (item) found.set(item.id, { title: item.title });
      });
    } catch {
      // 补查失败就当查不到，不让整次 get_app_context 失败
    }
  }
  return found;
}

/** 主题名 → 主题介绍.md 里它那一行的简介；读不到（没设 wiki、文件不在、读失败）当作都没写 */
async function readTopicIntros(): Promise<(title: string) => string | undefined> {
  try {
    const [{ useWikiStore }, { readTopicIntro, introOf }] = await Promise.all([
      import('@/stores/wikiStore'),
      import('@/services/topics/topicIntro'),
    ]);
    const root = useWikiStore.getState().root;
    const text = root ? await readTopicIntro(root) : null;
    return title => (text ? introOf(text, title) ?? undefined : undefined);
  } catch {
    return () => undefined;
  }
}

/**
 * MCP 调用来时现取一次：发布过的导航状态 + 现成的 store（wiki 索引 / 书库 / 订阅条目）+ 主题介绍.md。
 * fullSelection：内置助手要选中文字的全文（get_app_context 带 full: true）；外部 Claude 照旧截到 2000 字
 */
export async function captureAppContext(now: Date = new Date(), opts: { fullSelection?: boolean } = {}): Promise<AppContext> {
  const [{ useWikiIndexStore }, { useBookStore }, { useInboxStore }] = await Promise.all([
    import('@/stores/wikiIndexStore'),
    import('@/stores/bookStore'),
    import('@/stores/inboxStore'),
  ]);
  const index = useWikiIndexStore.getState().index;
  const books = useBookStore.getState().books;
  const tabs = [...currentTabs.values()].map(entry => entry.tabs);
  const itemIds = tabs.flatMap(entry => entry.tabs.map(tab => itemIdOfTabRel(tab.rel)))
    .filter((id): id is string => !!id);
  if (currentView?.page === 'feedItem') itemIds.push(currentView.itemId);
  const [feedItems, topicIntro] = await Promise.all([
    resolveFeedItems(itemIds, useInboxStore.getState().items),
    readTopicIntros(),
  ]);
  return buildAppContext({
    view: currentView,
    tabs,
    uiLanguage: currentUiLanguage(),
    capturedAt: now.toISOString(),
    selection: readSelection(),
    page: rel => index.byRel.get(rel),
    book: id => books.find(book => book.id === id),
    feedItem: id => feedItems.get(id),
    digest: currentDigest,
    fullSelection: opts.fullSelection,
    topicFolder: rel => (index.topicDirs?.size ? topicDirOf(rel, index.topicDirs) ?? undefined : undefined),
    topicIntro,
  });
}
