/**
 * AppSidebar.test.tsx — 左侧主导航：分组名只开合 /「概览」进页、「资料」红点、「主题」一行（点文字进主题首页、箭头只开合）、
 * 固定主题（点击 / 取消 / 拖入 / 排序）、高亮规则、订阅红点与折叠态降级、
 * 订阅子树（主题 / 未分类 / 发现、右键、新建改名）。
 *
 * wiki 两个 store、bookStore 与 inboxStore 全部 mock 成纯数据；固定主题与订阅子树开合用真 store
 * （它们就是 localStorage 偏好），toast 换成桩件看文案。
 */
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import { SidebarProvider } from '@/components/ui/sidebar';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import type { FeedScope } from '@/services/feed/feedTable';
import type { FeedView } from '@/stores/inboxStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useFeedSidebarStore } from '@/stores/feedSidebarStore';
import { AppSidebar, type FeedsView, type TabKey } from '../AppSidebar';

const state = vi.hoisted(() => ({
  books: [] as Book[],
  booksLoaded: true,
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  loading: false,
  error: null as string | null,
  index: { byType: { question: [] as unknown[] }, byRel: new Map<string, unknown>(), readFailures: [] as string[] },
  unseenTodayCount: 0,
  feeds: [] as Feed[],
  folders: [] as FeedFolder[],
  feedItems: [] as FeedItem[],
  scope: { kind: 'all' } as FeedScope,
  feedView: 'digest' as FeedView,
  filterFeedIds: [] as string[],
  inbox: {
    createFolder: vi.fn(),
    renameFolder: vi.fn(async (_id: string, _name: string) => {}),
    deleteFolder: vi.fn(async (_id: string) => 0),
    markFolderSeen: vi.fn(async (_id: string) => {}),
  },
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: { books: Book[]; loaded: boolean }) => unknown) =>
    select({ books: state.books, loaded: state.booksLoaded }),
}));
vi.mock('@/stores/inboxStore', () => {
  const snapshot = () => ({
    unseenTodayCount: state.unseenTodayCount,
    feeds: state.feeds, folders: state.folders, items: state.feedItems,
    scope: state.scope, feedView: state.feedView, filters: { feedIds: state.filterFeedIds },
    ...state.inbox,
  });
  return {
    useInboxStore: Object.assign((select: (s: ReturnType<typeof snapshot>) => unknown) => select(snapshot()), { getState: snapshot }),
    unseenFeedIds: (items: FeedItem[]) => new Set(items.filter(i => i.status === 'unseen').map(i => i.feedId)),
  };
});

const book = (id: string, firstOpenedAt: number | null): Book => ({
  id, filePath: `/${id}.epub`, title: id, author: '作者', language: 'zh',
  format: 'epub', createdAt: 100, firstOpenedAt,
});

const rel = (title: string) => `questions/${title}.md`;

function topic(title: string, bookIds: string[] = [], status: QuestionStatus = '未解答', mtimeMs: number | null = null): WikiPage {
  return { rel: rel(title), type: 'question', title, status, mtimeMs, bookIds, linkNames: [] } as unknown as WikiPage;
}

function setTopics(pages: WikiPage[]) {
  state.index = {
    byType: { question: pages },
    byRel: new Map(pages.map(page => [page.rel, page])),
    readFailures: [],
  };
}

const feed = (id: string, title: string, patch: Partial<Feed> = {}): Feed => ({
  id, title, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
  ...patch,
});
const folder = (id: string, name: string, sortOrder = 0): FeedFolder => ({ id, name, sortOrder, createdAt: 0 });
const feedItem = (id: string, feedId: string, status: FeedItem['status'] = 'unseen'): FeedItem => ({
  id, feedId, guid: id, title: id, link: null, summary: null, contentHtml: null,
  publishedAt: 0, fetchedAt: 0, status, savedBookId: null,
});

const handlers = {
  openWorkbenchHome: vi.fn(),
  openTopicsHome: vi.fn(),
  openMaterials: vi.fn(),
  openTopic: vi.fn(),
  openFeeds: vi.fn(),
  openFeedView: vi.fn(),
  openFeedFolder: vi.fn(),
  openSettings: vi.fn(),
};

function renderSidebar({
  activeTab = 'questions', open = true, topicsHomeActive = false, materialsActive = false, currentRel = null,
  feedsView = null,
}: {
  activeTab?: TabKey; open?: boolean; topicsHomeActive?: boolean; materialsActive?: boolean; currentRel?: string | null;
  feedsView?: FeedsView | null;
} = {}) {
  return render(
    <SidebarProvider open={open} onOpenChange={vi.fn()}>
      <AppSidebar
        activeTab={activeTab}
        topicsHomeActive={topicsHomeActive}
        materialsActive={materialsActive}
        currentRel={currentRel}
        feedsView={feedsView}
        onOpenWorkbenchHome={handlers.openWorkbenchHome}
        onOpenTopicsHome={handlers.openTopicsHome}
        onOpenMaterials={handlers.openMaterials}
        onOpenTopic={handlers.openTopic}
        onOpenFeeds={handlers.openFeeds}
        onOpenFeedView={handlers.openFeedView}
        onOpenFeedFolder={handlers.openFeedFolder}
        onOpenSettings={handlers.openSettings}
      />
    </SidebarProvider>,
  );
}

const topicsButton = () => screen.getByRole('button', { name: '工作台' });
/** 「工作台 › 概览」 */
const topicsOverview = () => within(subList()).getByRole('button', { name: '概览' });
const materialsButton = () => screen.getByRole('button', { name: /^资料/ });
const pinSectionButton = () => screen.getByRole('button', { name: '主题' });
/** 「主题」一行右侧的开合箭头 */
const pinToggle = () => screen.getByRole('button', { name: /常用主题$/ });
const pinButton = (title: string) => screen.getByRole('button', { name: title });
const pinRow = (title: string) => document.querySelector<HTMLElement>(`[data-pin="${rel(title)}"]`)!;
const subList = () => screen.getByTestId('topic-sub-list');
const pins = () => useTopicPinsStore.getState().pins['/wiki'];

/** jsdom 的拖拽事件不带 clientY、元素也没有尺寸：把行高桩成 20，按给定的 y 触发 */
function dragAt(kind: 'dragOver' | 'drop', target: HTMLElement, clientY: number, getData = () => '') {
  const row = target.closest<HTMLElement>('[data-pin]');
  if (row) row.getBoundingClientRect = () => ({ top: 0, height: 20 }) as DOMRect;
  const event = createEvent[kind](target, { dataTransfer: { types: [], getData } });
  Object.defineProperty(event, 'clientY', { value: clientY });
  fireEvent(target, event);
}

beforeEach(() => {
  localStorage.clear();
  state.books = [];
  state.booksLoaded = true;
  state.unseenTodayCount = 0;
  state.feeds = [];
  state.folders = [];
  state.feedItems = [];
  state.scope = { kind: 'all' };
  state.feedView = 'digest';
  state.filterFeedIds = [];
  useFeedSidebarStore.setState({ feedsOpen: true, itemsOpen: true });
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  setTopics([topic('甲', ['in-topic']), topic('乙'), topic('丙')]);
  useTopicPinsStore.setState({ pins: { '/wiki': [] }, topicsOpen: true, pinnedOpen: true });
  vi.clearAllMocks();
});

describe('资料', () => {
  it('子项叫「资料」、带图标、不报数，没有「已固定」小标题', () => {
    state.books = [book('in-topic', null), book('fresh', null), book('read', 500)];
    renderSidebar();

    const button = materialsButton();
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button).not.toHaveTextContent(/\d/);
    expect(screen.queryByText('未归类')).not.toBeInTheDocument();
    expect(screen.queryByText('已固定')).not.toBeInTheDocument();
  });

  it('有未读资料就亮红点，在不在主题里都算', () => {
    state.books = [book('in-topic', null), book('read', 500)];
    renderSidebar();
    expect(within(materialsButton()).getByRole('img', { name: '有未读资料' })).toHaveClass('bg-red-500');
  });

  it('资料都读过时不亮红点', () => {
    state.books = [book('in-topic', 400), book('read', 500)];
    renderSidebar();
    expect(screen.queryByRole('img', { name: '有未读资料' })).not.toBeInTheDocument();
  });

  it('书库还没成功加载过一次时不亮红点', () => {
    state.books = [book('fresh', null)];
    state.booksLoaded = false;
    renderSidebar();
    expect(screen.queryByRole('img', { name: '有未读资料' })).not.toBeInTheDocument();
  });
});

describe('「主题」一节', () => {
  it('点「主题」文字进主题首页，不动开合', () => {
    renderSidebar();
    fireEvent.click(pinSectionButton());
    expect(handlers.openTopicsHome).toHaveBeenCalledOnce();
    expect(handlers.openWorkbenchHome).not.toHaveBeenCalled();
    expect(pinToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('pinned-topic-list')).toBeInTheDocument();
  });

  it('右侧箭头收起 / 展开，展开时列出已固定主题，状态记下来，不跳页', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲'), rel('乙')] } });
    renderSidebar();

    expect(pinToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(pinToggle()).toHaveAccessibleName('收起常用主题');
    expect(within(screen.getByTestId('pinned-topic-list')).getByRole('button', { name: '甲' })).toBeInTheDocument();

    fireEvent.click(pinToggle());
    expect(pinToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(pinToggle()).toHaveAccessibleName('展开常用主题');
    expect(screen.queryByTestId('pinned-topic-list')).not.toBeInTheDocument();
    expect(document.querySelector('[data-pin]')).toBeNull();
    expect(localStorage.getItem('wenji.sidebar.pinnedOpen')).toBe('false');

    fireEvent.click(pinToggle());
    expect([...document.querySelectorAll('[data-pin]')].map(el => el.getAttribute('data-pin'))).toEqual([rel('甲'), rel('乙')]);
    expect(handlers.openTopicsHome).not.toHaveBeenCalled();
    expect(handlers.openWorkbenchHome).not.toHaveBeenCalled();
    expect(handlers.openTopic).not.toHaveBeenCalled();
  });

  it('两枚箭头同一个写法：无边框、灰色、悬停变深', () => {
    renderSidebar();
    for (const button of [pinToggle(), screen.getByRole('button', { name: '收起工作台子列表' })]) {
      expect(button).toHaveClass('text-muted-foreground', 'hover:text-foreground');
      expect(button.className).not.toMatch(/\bborder\b/);
    }
  });

  it('收起时拖主题进来固定，会把这一节展开', () => {
    useTopicPinsStore.setState({ pinnedOpen: false });
    renderSidebar();
    fireEvent.drop(subList(), { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => rel('乙') } });
    expect(pinButton('乙')).toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.pinnedOpen')).toBe('true');
  });
});

describe('固定主题', () => {
  it('按存下的顺序渲染，过滤掉已不存在的主题，点击打开', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('丙'), rel('已删掉'), rel('甲')] } });
    renderSidebar();

    const rows = [...document.querySelectorAll('[data-pin]')].map(el => el.getAttribute('data-pin'));
    expect(rows).toEqual([rel('丙'), rel('甲')]);
    fireEvent.click(pinButton('丙'));
    expect(handlers.openTopic).toHaveBeenCalledWith(rel('丙'));
    expect(screen.queryByText(/把主题卡拖到这里/)).not.toBeInTheDocument();
  });

  it('没有固定时显示空态提示', () => {
    renderSidebar();
    expect(screen.getByText('在主题的「⋯」里选「固定到侧栏」，或把主题卡拖到这里')).toBeInTheDocument();
  });

  it('× 取消固定：不打开主题，弹 toast', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲'), rel('乙')] } });
    renderSidebar();

    fireEvent.click(screen.getByRole('button', { name: '取消固定「甲」' }));
    expect(pins()).toEqual([rel('乙')]);
    expect(handlers.openTopic).not.toHaveBeenCalled();
    expect(state.toast).toHaveBeenCalledWith('已从侧栏取消固定，主题本身不受影响', expect.anything());
    expect(screen.queryByRole('button', { name: '甲' })).not.toBeInTheDocument();
  });

  it('外面拖进来的主题落到子列表上即固定，拖过时整块亮起', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲')] } });
    renderSidebar();

    fireEvent.dragOver(subList(), { dataTransfer: { types: [TOPIC_DRAG_TYPE] } });
    expect(subList()).toHaveAttribute('data-drop-zone', 'true');
    expect(subList()).toHaveClass('border-l-primary');
    fireEvent.drop(subList(), { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => rel('乙') } });

    expect(pins()).toEqual([rel('甲'), rel('乙')]);
    expect(state.toast).toHaveBeenCalledWith('已把「乙」固定到侧栏', expect.anything());
    expect(subList()).not.toHaveAttribute('data-drop-zone');
  });

  it('拖到收起的「工作台」父项上也固定，并把子列表展开', () => {
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: '收起工作台子列表' }));
    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();

    fireEvent.drop(topicsButton(), { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => rel('丙') } });
    expect(pins()).toEqual([rel('丙')]);
    expect(pinButton('丙')).toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('true');
    expect(handlers.openWorkbenchHome).not.toHaveBeenCalled();
  });

  it('不认识的拖拽类型不接', () => {
    renderSidebar();
    fireEvent.dragOver(subList(), { dataTransfer: { types: ['text/plain'] } });
    expect(subList()).not.toHaveAttribute('data-drop-zone');
  });

  it('侧栏里拖动排序：落在某一行的下半区插到它后面，已固定的不再弹 toast', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲'), rel('乙'), rel('丙')] } });
    renderSidebar();

    fireEvent.dragStart(pinRow('甲'));
    expect(pinRow('甲')).toHaveClass('opacity-40');
    dragAt('dragOver', pinButton('丙'), 15);
    expect(pinRow('丙')).toHaveClass('shadow-[inset_0_-2px_0_var(--primary)]');
    dragAt('drop', pinButton('丙'), 15);

    expect(pins()).toEqual([rel('乙'), rel('丙'), rel('甲')]);
    expect(state.toast).not.toHaveBeenCalled();
    expect(pinRow('甲')).not.toHaveClass('opacity-40');
  });

  it('上半区插到前面', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲'), rel('乙'), rel('丙')] } });
    renderSidebar();

    fireEvent.dragStart(pinRow('丙'));
    dragAt('dragOver', pinButton('甲'), 5);
    expect(pinRow('甲')).toHaveClass('shadow-[inset_0_2px_0_var(--primary)]');
    dragAt('drop', pinButton('甲'), 5);
    expect(pins()).toEqual([rel('丙'), rel('甲'), rel('乙')]);
  });

  it('根第一次就绪且没有记录时，种下最近编辑的研究中主题', () => {
    useTopicPinsStore.setState({ pins: {} });
    setTopics([
      topic('旧的', [], '部分回答', 1),
      topic('新的', [], '部分回答', 9),
      topic('没开始', [], '未解答', 99),
    ]);
    renderSidebar();

    expect(pins()).toEqual([rel('新的'), rel('旧的')]);
    expect([...document.querySelectorAll('[data-pin]')].map(el => el.getAttribute('data-pin'))).toEqual([rel('新的'), rel('旧的')]);
  });

  it('索引还在加载时不种', () => {
    useTopicPinsStore.setState({ pins: {} });
    setTopics([topic('新的', [], '部分回答', 9)]);
    state.loading = true;
    renderSidebar();
    expect(useTopicPinsStore.getState().pins).toEqual({});
  });
});

describe('高亮', () => {
  beforeEach(() => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲')] } });
  });

  it('在工作台首页亮「概览」，父项与「主题」不亮', () => {
    renderSidebar({ activeTab: 'home' });
    expect(topicsOverview()).toHaveAttribute('aria-current', 'page');
    expect(topicsOverview()).toHaveClass('bg-sidebar-accent');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
    expect(pinSectionButton()).not.toHaveAttribute('aria-current');
  });

  it('在主题首页亮「主题」，父项不亮；子列表收起或折成窄栏时改亮父项', () => {
    const { unmount } = renderSidebar({ topicsHomeActive: true });
    expect(pinSectionButton()).toHaveAttribute('aria-current', 'page');
    expect(pinSectionButton()).toHaveClass('bg-sidebar-accent');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByRole('button', { name: '收起工作台子列表' }));
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
    unmount();

    useTopicPinsStore.setState({ topicsOpen: true });
    renderSidebar({ open: false, topicsHomeActive: true });
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
  });

  it('在资料列表上亮「资料」，父项不亮', () => {
    renderSidebar({ materialsActive: true });
    expect(materialsButton()).toHaveAttribute('aria-current', 'page');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
  });

  it('在已固定主题上亮那一行', () => {
    renderSidebar({ currentRel: rel('甲') });
    expect(pinButton('甲')).toHaveAttribute('aria-current', 'page');
    expect(pinRow('甲')).toHaveClass('bg-sidebar-accent');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
  });

  it('「主题」一节收起时停在已固定主题上，亮「主题」这一行', () => {
    useTopicPinsStore.setState({ pinnedOpen: false });
    renderSidebar({ currentRel: rel('甲') });
    expect(pinSectionButton()).toHaveAttribute('aria-current', 'page');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
  });

  it('主题体系内的其他页面（含未固定的主题页）亮「概览」', () => {
    renderSidebar({ currentRel: rel('乙') });
    expect(topicsOverview()).toHaveAttribute('aria-current', 'page');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
    expect(pinButton('甲')).not.toHaveAttribute('aria-current');
    expect(materialsButton()).not.toHaveAttribute('aria-current');
  });

  it('子列表收起后改亮父项，收起状态记下来', () => {
    renderSidebar({ materialsActive: true });
    fireEvent.click(screen.getByRole('button', { name: '收起工作台子列表' }));
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('false');
    expect(handlers.openWorkbenchHome).not.toHaveBeenCalled();
  });

  it('收起状态从 store 读：别处收起或展开，侧栏跟着变', () => {
    useTopicPinsStore.setState({ topicsOpen: false });
    renderSidebar();
    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开工作台子列表' })).toHaveAttribute('aria-expanded', 'false');

    act(() => useTopicPinsStore.getState().setTopicsOpen(true));
    expect(subList()).toBeInTheDocument();
  });

  it('订阅那边亮「订阅 › 每日速递」，主题一侧都不亮', () => {
    renderSidebar({ activeTab: 'feeds' });
    expect(screen.getByRole('button', { name: '每日速递' })).toHaveAttribute('aria-current', 'page');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
    expect(topicsOverview()).not.toHaveAttribute('aria-current');
  });
});

describe('订阅红点', () => {
  it('今天有没看的新条目时亮（子树收起时）', () => {
    state.unseenTodayCount = 3;
    useFeedSidebarStore.setState({ feedsOpen: false });
    renderSidebar();
    expect(within(screen.getByRole('button', { name: /^订阅/ })).getByRole('img', { name: '有新条目' })).toBeInTheDocument();
  });

  it('没有新条目不亮；资料未读不再算到订阅上', () => {
    state.books = [book('fresh', null)];
    renderSidebar();
    expect(screen.queryByRole('img', { name: '有新条目' })).not.toBeInTheDocument();
  });
});

describe('折叠态', () => {
  it('子列表不渲染，红点降成图标右上角的小点', () => {
    state.books = [book('fresh', null)];
    state.unseenTodayCount = 1;
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲')] } });
    renderSidebar({ open: false, materialsActive: true });

    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '收起工作台子列表' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '资料里有未读' })).toHaveClass('absolute');
    expect(screen.getByRole('img', { name: '订阅有新条目' })).toHaveClass('absolute');
    expect(screen.queryByRole('img', { name: '有新条目' })).not.toBeInTheDocument();
    // 子项看不见，停在资料上改亮父项
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
  });

  it('都没有未读时没有小点', () => {
    state.books = [book('in-topic', 400)];
    renderSidebar({ open: false });
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('点击', () => {
  it('概览回工作台首页、资料进列表、每日速递切 tab、设置开弹窗', () => {
    renderSidebar();

    fireEvent.click(topicsOverview());
    expect(handlers.openWorkbenchHome).toHaveBeenCalledOnce();
    expect(handlers.openTopicsHome).not.toHaveBeenCalled();
    fireEvent.click(materialsButton());
    expect(handlers.openMaterials).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '每日速递' }));
    expect(handlers.openFeedView).toHaveBeenCalledWith('digest');
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(handlers.openSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /资料库|书架/ })).not.toBeInTheDocument();
  });

  it('展开态点分组名（整行）只开合，同箭头，不跳页、不高亮', () => {
    renderSidebar({ activeTab: 'home' });

    expect(topicsButton()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(topicsButton());
    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();
    expect(topicsButton()).toHaveAttribute('aria-expanded', 'false');
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('false');
    fireEvent.click(topicsButton());
    expect(subList()).toBeInTheDocument();
    expect(topicsButton()).not.toHaveAttribute('aria-current');

    const feedsButton = screen.getByRole('button', { name: /^订阅/ });
    fireEvent.click(feedsButton);
    expect(screen.queryByTestId('feed-sub-list')).not.toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.feedsOpen')).toBe('false');
    fireEvent.click(feedsButton);
    expect(screen.getByTestId('feed-sub-list')).toBeInTheDocument();

    expect(handlers.openWorkbenchHome).not.toHaveBeenCalled();
    expect(handlers.openFeeds).not.toHaveBeenCalled();
  });

  it('折成窄栏时点分组图标直接进概览', () => {
    renderSidebar({ open: false });
    fireEvent.click(topicsButton());
    expect(handlers.openWorkbenchHome).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: /^订阅/ }));
    expect(handlers.openFeeds).toHaveBeenCalledOnce();
    expect(topicsButton()).not.toHaveAttribute('aria-expanded');
  });
});

describe('订阅子树', () => {
  const feedsButton = () => screen.getByRole('button', { name: /^订阅/ });
  const feedSubList = () => screen.getByTestId('feed-sub-list');
  const viewItem = (name: '每日速递' | '全部条目' | '管理源') => within(feedSubList()).getByRole('button', { name: new RegExp(`^${name}`) });
  const folderButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

  beforeEach(() => {
    state.folders = [folder('f1', '科技'), folder('f2', '空的', 1)];
    state.feeds = [
      feed('a', '少数派', { folderId: 'f1' }),
      feed('b', '阮一峰'),
      feed('c', '停掉的源', { enabled: false, folderId: 'f2' }),
      feed('d', '孤儿源', { folderId: 'gone' }),
    ];
  });

  it('每日速递 → 全部条目（下挂分类，再是「未分类」）→ 管理源；不列单个源、不再有概览与发现更多源', () => {
    renderSidebar();
    const labels = within(feedSubList()).getAllByRole('button')
      .map(button => button.getAttribute('aria-label') ?? button.textContent);
    expect(labels).toEqual(['每日速递', '全部条目', '新建分类', '收起订阅分类', '科技', '空的', '未分类', '管理源']);
    expect(within(screen.getByTestId('feed-folder-list')).getAllByRole('button').map(b => b.textContent))
      .toEqual(['科技', '空的', '未分类']);
    expect(screen.queryByText('少数派')).not.toBeInTheDocument();
    expect(screen.queryByText('发现更多源')).not.toBeInTheDocument();
  });

  it('「全部条目」的箭头只收起分类列表：分类有未看时红点合到「全部条目」上，记下来，不跳页', () => {
    state.feedItems = [feedItem('x', 'a')];
    renderSidebar();
    expect(within(viewItem('全部条目')).queryByRole('img', { name: '有未看条目' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '收起订阅分类' }));
    expect(screen.queryByTestId('feed-folder-list')).not.toBeInTheDocument();
    expect(within(viewItem('全部条目')).getByRole('img', { name: '有未看条目' })).toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.feedItemsOpen')).toBe('false');
    expect(handlers.openFeedView).not.toHaveBeenCalled();
    expect(handlers.openFeedFolder).not.toHaveBeenCalled();
  });

  it('没有没归进主题的源时不出「未分类」（指向已删主题的源算未分类）', () => {
    state.feeds = [feed('a', '少数派', { folderId: 'f1' })];
    const { unmount } = renderSidebar();
    expect(within(feedSubList()).queryByText('未分类')).not.toBeInTheDocument();
    unmount();

    state.feeds = [feed('a', '少数派', { folderId: 'gone' })];
    renderSidebar();
    expect(within(feedSubList()).getByText('未分类')).toBeInTheDocument();
  });

  it('三个视图项各开对应视图、点分类 = 该分类（「未分类」传 null）', () => {
    renderSidebar();
    fireEvent.click(viewItem('每日速递'));
    expect(handlers.openFeedView).toHaveBeenLastCalledWith('digest');
    fireEvent.click(viewItem('全部条目'));
    expect(handlers.openFeedView).toHaveBeenLastCalledWith('stream');
    fireEvent.click(viewItem('管理源'));
    expect(handlers.openFeedView).toHaveBeenLastCalledWith('manage');
    fireEvent.click(folderButton('科技'));
    expect(handlers.openFeedFolder).toHaveBeenCalledWith('f1');
    fireEvent.click(folderButton('未分类'));
    expect(handlers.openFeedFolder).toHaveBeenLastCalledWith(null);
  });

  it('箭头收起子树：子树不渲染、父项亮红点，记下来，不跳页', () => {
    state.unseenTodayCount = 1;
    renderSidebar();
    expect(within(feedsButton()).queryByRole('img', { name: '有新条目' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '收起订阅' }));
    expect(screen.queryByTestId('feed-sub-list')).not.toBeInTheDocument();
    expect(within(feedsButton()).getByRole('img', { name: '有新条目' })).toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.feedsOpen')).toBe('false');
    expect(handlers.openFeeds).not.toHaveBeenCalled();
  });

  it('主题里任一源有未看就亮红点（暂停的源也算），未分类同理', () => {
    state.feedItems = [feedItem('x', 'c'), feedItem('y', 'a', 'seen'), feedItem('z', 'd')];
    renderSidebar();
    expect(screen.getByRole('img', { name: '空的有未看内容' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '科技有未看内容' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '未分类有未看内容' })).toBeInTheDocument();
  });

  it('「全部条目」上的新建分类：建好后展开分类列表并进入改名，回车提交', async () => {
    useFeedSidebarStore.setState({ itemsOpen: false });
    state.inbox.createFolder.mockImplementation(async () => {
      const created = folder('new', '未命名主题', 2);
      state.folders = [...state.folders, created];
      return created;
    });
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: '新建分类' }));
    const input = await screen.findByRole('textbox', { name: '分类名称' });
    expect(state.inbox.createFolder).toHaveBeenCalledOnce();
    expect(input).toHaveValue('未命名主题');
    expect(screen.getByTestId('feed-folder-list')).toContainElement(input);

    fireEvent.change(input, { target: { value: '读书' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.inbox.renameFolder).toHaveBeenCalledWith('new', '读书');
    expect(screen.queryByRole('textbox', { name: '分类名称' })).not.toBeInTheDocument();
  });

  it('改名时 Esc 放弃、输入法组字中的回车不提交', async () => {
    state.inbox.createFolder.mockImplementation(async () => {
      const created = folder('new', '未命名主题', 2);
      state.folders = [...state.folders, created];
      return created;
    });
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: '新建分类' }));
    const input = await screen.findByRole('textbox', { name: '分类名称' });
    fireEvent.change(input, { target: { value: '读' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(input).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: '分类名称' })).not.toBeInTheDocument();
    expect(state.inbox.renameFolder).not.toHaveBeenCalled();
  });

  it('右键「订阅」只有新建主题', async () => {
    renderSidebar();
    fireEvent.contextMenu(feedsButton());
    expect(await screen.findByRole('menuitem', { name: '新建分类' })).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
  });

  it('右键主题删除：只拆主题，说明源回「未分类」，不报数', async () => {
    renderSidebar();
    fireEvent.contextMenu(folderButton('科技'));
    expect(await screen.findByText('其中的订阅源会回到「未分类」')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '删除分类' }));
    expect(state.inbox.deleteFolder).toHaveBeenCalledWith('f1');
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已删除分类「科技」，其中的订阅源回到「未分类」'));
  });

  it('右键主题：没有未看时「全部标记已看」置灰', async () => {
    renderSidebar();
    fireEvent.contextMenu(folderButton('科技'));
    expect(await screen.findByRole('menuitem', { name: '全部标记已看' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('「未分类」没有右键菜单', () => {
    renderSidebar();
    fireEvent.contextMenu(folderButton('未分类'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('订阅的子树不接主题拖拽', () => {
    renderSidebar();
    const box = document.querySelector<HTMLElement>('[data-feed-folder="f1"]')!;
    fireEvent.dragOver(box, { dataTransfer: { types: [TOPIC_DRAG_TYPE] } });
    fireEvent.drop(box, { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => rel('甲') } });
    expect(useTopicPinsStore.getState().pins['/wiki']).toEqual([]);
  });

  describe('高亮', () => {
    const lit = () => [...document.querySelectorAll('[aria-current="page"]')].map(el => el.textContent);

    it('列表：分类范围亮分类（分类列表收起时亮「全部条目」），全部范围按视图亮三项之一', () => {
      state.scope = { kind: 'folder', folderId: 'f1' };
      const first = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['科技']);
      first.unmount();

      state.scope = { kind: 'folder', folderId: null };
      const second = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['未分类']);
      second.unmount();

      state.scope = { kind: 'folder', folderId: 'f1' };
      useFeedSidebarStore.setState({ itemsOpen: false });
      const third = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['全部条目']);
      third.unmount();
      useFeedSidebarStore.setState({ itemsOpen: true });

      state.scope = { kind: 'all' };
      for (const [feedView, name] of [['digest', '每日速递'], ['stream', '全部条目'], ['manage', '管理源']] as const) {
        state.feedView = feedView;
        const r = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
        expect(lit()).toEqual([name]);
        expect(feedsButton()).not.toHaveAttribute('aria-current');
        r.unmount();
      }
    });

    it('全部条目的订阅源筛选正好是一个分类（不多不少）时亮那个分类，否则亮「全部条目」', () => {
      state.feedView = 'stream';
      state.filterFeedIds = ['a'];
      const first = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['科技']);
      first.unmount();

      state.filterFeedIds = ['d', 'b'];
      const second = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['未分类']);
      second.unmount();

      state.filterFeedIds = ['a', 'b'];
      renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['全部条目']);
    });

    it('读正文：留在点开它的那一项上（分类 / 全部条目 / 每日速递）', () => {
      state.feedView = 'stream';
      state.filterFeedIds = ['a'];
      const first = renderSidebar({ activeTab: 'feeds', feedsView: 'item' });
      expect(lit()).toEqual(['科技']);
      first.unmount();

      state.filterFeedIds = [];
      const second = renderSidebar({ activeTab: 'feeds', feedsView: 'item' });
      expect(viewItem('全部条目')).toHaveAttribute('aria-current', 'page');
      second.unmount();

      state.feedView = 'digest';
      renderSidebar({ activeTab: 'feeds', feedsView: 'item' });
      expect(lit()).toEqual(['每日速递']);
    });

    it('发现页亮「管理源」；子树收起时一律亮父项', () => {
      renderSidebar({ activeTab: 'feeds', feedsView: 'manager' });
      expect(viewItem('管理源')).toHaveAttribute('aria-current', 'page');
      expect(feedsButton()).not.toHaveAttribute('aria-current');

      act(() => useFeedSidebarStore.getState().setFeedsOpen(false));
      expect(feedsButton()).toHaveAttribute('aria-current', 'page');
    });
  });
});

describe('语言切换', () => {
  it('设置上方是「语言」一行的中文 | EN 分段开关，点 EN 侧栏换成英文并记住', async () => {
    renderSidebar();
    const group = screen.getByRole('radiogroup', { name: '语言' });
    expect(group.closest('li')?.nextElementSibling).toContainElement(screen.getByRole('button', { name: '设置' }));
    expect(screen.getByRole('radio', { name: '中文' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('radio', { name: 'EN' }));
    expect(await screen.findByRole('button', { name: 'Workspace' })).toBeInTheDocument();
    expect(screen.getByText('ReadingWiki')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Language' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'EN' })).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem('ui_language')).toBe('en');
    localStorage.removeItem('ui_language');
  });
});
