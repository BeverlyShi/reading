/**
 * appContextService.ts — get_app_context 的 app 侧：把「用户此刻在 app 里看着什么」组装成 core 的 AppContext。
 *
 * app 没有全局的导航 store：当前屏是 App.tsx 里导航栈的栈顶，标签页在各个 WikiPageShell 自己的 reducer 里。
 * 所以用最小的「发布」机制——App 每次换屏把栈顶那一屏写进这里的模块级变量（publishAppView），
 * 主题工作区 / wiki 页把自己那套标签写进来（publishPageTabs）；MCP 调用来了再现取一次（captureAppContext）。
 * 不引入新的 store 库，也不让界面为了这件工具多渲染一次。
 *
 * 组装本身是纯函数（buildAppContext）：输入导航状态与几张查表，输出 AppContext，单测覆盖映射与省略。
 * 屏 → view：工作台首页 'home'、主题首页（全部主题的列表，没有「当前主题」）'other'、订阅 'feeds'、资料 'materials'、
 * 阅读壳 'reader'、订阅条目 'feed_item'、发现 'feed_manager'；wiki 页按索引里的类型分——主题页 'topic'，
 * 其余（含旧输出文档那一屏）'document'。侧栏高亮的 tab 不参与：主题 / 文档看页面本身就分得清，
 * 从哪个 tab 进来的不改变用户眼前是什么。
 * 拿不准的字段一律省略而不是填错（索引里查不到的页、书库里查不到的书、订阅里查不到的条目）。
 */

import {
  BOOK_KIND_LABEL, appContextPageKind, bookShortId, clipSelection, feedItemShortId,
  type AppContext, type AppContextView, type McpUiLanguage,
} from '@reading/core/tools';
import { currentUiLanguage } from '@/i18n';
import type { TabKey } from '@/components/AppSidebar';
import type { TabsState } from '@/components/wiki/pageTabs';
import { topicOf, type ReaderFrom } from '@/types/navigation';

/** App.tsx 导航栈里一屏的形状（AppView 的结构子集，App 那份类型是组件内私有的） */
export type PublishedView =
  | { page: 'tab'; tab: TabKey }
  | { page: 'materials' }
  | { page: 'reader'; bookId: string; from?: ReaderFrom }
  | { page: 'feedItem'; itemId: string }
  | { page: 'feedManager' }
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
  /** 当前宿主页的那套标签；宿主页不是当前 wiki 页（或窄屏没有标签）时为 null */
  tabs: PublishedTabs | null;
  uiLanguage: McpUiLanguage;
  capturedAt: string;
  selection: string | null | undefined;
  page: (rel: string) => { title: string; type: string } | undefined;
  book: (id: string) => { title: string } | undefined;
  feedItem: (id: string) => { title: string } | undefined;
  /** 订阅页正开着的速递日期（DigestWorkspace 发布）；不在看速递就是 null */
  digest?: string | null;
}

/** 工作区「原文」标签的哨兵 rel（同 components/wiki/DocCard 的 BOOK_TAB_PREFIX；那边是组件文件，这里不引它） */
const BOOK_TAB_PREFIX = 'book:';

function bookIdOfTabRel(rel: string): string | null {
  return rel.startsWith(BOOK_TAB_PREFIX) ? rel.slice(BOOK_TAB_PREFIX.length) || null : null;
}

let currentView: PublishedView | null = null;
let currentTabs: PublishedTabs | null = null;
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
 * 某个宿主页的标签变了时调（WikiPageShell）；state 为 null = 这套标签不在了（卸载 / 窄屏）。
 * 卸载时只清自己那一份：换页时新页的发布可能先于旧页的清理到达。
 */
export function publishPageTabs(mainRel: string, state: TabsState | null): void {
  if (!state) {
    if (currentTabs?.mainRel === mainRel) currentTabs = null;
    return;
  }
  const focused = state.panes.find(pane => pane.id === state.focusedPane) ?? state.panes[0];
  const focusedTab = focused?.tabs.find(tab => tab.id === focused.activeId) ?? null;
  currentTabs = {
    mainRel,
    tabs: state.panes.flatMap(pane => pane.tabs.map(tab => ({ rel: tab.rel, main: !!tab.main }))),
    focusedRel: focusedTab?.rel ?? null,
  };
}

/** 测试用：清掉发布过的状态 */
export function resetPublishedAppState(): void {
  currentView = null;
  currentTabs = null;
  currentDigest = null;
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

/** 把一个 rel 填进 page 或 book 字段（原文标签填 book，wiki 页填 page） */
function fillFocused(out: AppContext, rel: string, input: AppContextInput): void {
  const bookId = bookIdOfTabRel(rel);
  if (bookId) {
    const book = input.book(bookId);
    if (book) out.book = { title: book.title, short_id: bookShortId(bookId) };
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
  if (isTopic) out.topic = host.title;

  const tabs = input.tabs?.mainRel === rel ? input.tabs : null;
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
        const map: Record<TabKey, AppContextView> = { home: 'home', questions: 'other', feeds: 'feeds' };
        out.view = map[view.tab] ?? 'other';
        // 订阅页停在速递上：报哪一天，模型照着去 check_feeds read 读
        if (view.tab === 'feeds' && input.digest) {
          out.view = 'digest';
          out.digest = input.digest;
        }
        break;
      }
      case 'materials':
        out.view = 'materials';
        break;
      case 'reader': {
        out.view = 'reader';
        const book = input.book(view.bookId);
        if (book) out.book = { title: book.title, short_id: bookShortId(view.bookId) };
        const topicRel = topicOf(view.from);
        const topic = topicRel ? input.page(topicRel) : undefined;
        if (topic?.type === 'question') out.topic = topic.title;
        break;
      }
      case 'feedItem': {
        out.view = 'feed_item';
        const item = input.feedItem(view.itemId);
        if (item) out.feed_item = { title: item.title, short_id: feedItemShortId(view.itemId) };
        break;
      }
      case 'feedManager':
        out.view = 'feed_manager';
        break;
      case 'wiki':
      case 'outputDoc':
        fillWiki(out, view.rel, input);
        break;
      default:
        out.view = 'other';
    }
  }
  const selection = clipSelection(input.selection);
  if (selection) out.selection = selection;
  return out;
}

function readSelection(): string | null {
  try {
    return typeof window !== 'undefined' ? window.getSelection()?.toString() ?? null : null;
  } catch {
    return null;
  }
}

/** MCP 调用来时现取一次：发布过的导航状态 + 现成的 store（wiki 索引 / 书库 / 订阅条目） */
export async function captureAppContext(now: Date = new Date()): Promise<AppContext> {
  const [{ useWikiIndexStore }, { useBookStore }, { useInboxStore }] = await Promise.all([
    import('@/stores/wikiIndexStore'),
    import('@/stores/bookStore'),
    import('@/stores/inboxStore'),
  ]);
  const index = useWikiIndexStore.getState().index;
  const books = useBookStore.getState().books;
  const items = useInboxStore.getState().items;
  return buildAppContext({
    view: currentView,
    tabs: currentTabs,
    uiLanguage: currentUiLanguage(),
    capturedAt: now.toISOString(),
    selection: readSelection(),
    page: rel => index.byRel.get(rel),
    book: id => books.find(book => book.id === id),
    feedItem: id => items.find(item => item.id === id),
    digest: currentDigest,
  });
}
