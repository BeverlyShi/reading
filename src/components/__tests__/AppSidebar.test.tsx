/**
 * AppSidebar.test.tsx — 左侧主导航：「资料」红点、「主题」一行（点文字进主题首页、箭头只开合）、
 * 固定主题（点击 / 取消 / 拖入 / 排序）、高亮规则、订阅红点与折叠态降级、
 * 订阅子树（文件夹 / 源 / 发现、拖拽、右键、新建改名）。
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
import { FEED_DRAG_TYPE, TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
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
  selectedFeedId: null as string | null,
  selectedFolderId: null as string | null,
  inbox: {
    createFolder: vi.fn(),
    renameFolder: vi.fn(async (_id: string, _name: string) => {}),
    deleteFolder: vi.fn(async (_id: string) => 0),
    moveFeedToFolder: vi.fn(async (_feedId: string, _folderId: string | null) => {}),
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
    selectedFeedId: state.selectedFeedId, selectedFolderId: state.selectedFolderId,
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
  openUnclassified: vi.fn(),
  openTopic: vi.fn(),
  openFeeds: vi.fn(),
  openFeed: vi.fn(),
  openFeedFolder: vi.fn(),
  openFeedDiscover: vi.fn(),
  openSettings: vi.fn(),
};

function renderSidebar({
  activeTab = 'questions', open = true, topicsHomeActive = false, unclassifiedActive = false, currentRel = null,
  feedsView = null, readingFeedId = null,
}: {
  activeTab?: TabKey; open?: boolean; topicsHomeActive?: boolean; unclassifiedActive?: boolean; currentRel?: string | null;
  feedsView?: FeedsView | null; readingFeedId?: string | null;
} = {}) {
  return render(
    <SidebarProvider open={open} onOpenChange={vi.fn()}>
      <AppSidebar
        activeTab={activeTab}
        topicsHomeActive={topicsHomeActive}
        unclassifiedActive={unclassifiedActive}
        currentRel={currentRel}
        feedsView={feedsView}
        readingFeedId={readingFeedId}
        onOpenWorkbenchHome={handlers.openWorkbenchHome}
        onOpenTopicsHome={handlers.openTopicsHome}
        onOpenUnclassified={handlers.openUnclassified}
        onOpenTopic={handlers.openTopic}
        onOpenFeeds={handlers.openFeeds}
        onOpenFeed={handlers.openFeed}
        onOpenFeedFolder={handlers.openFeedFolder}
        onOpenFeedDiscover={handlers.openFeedDiscover}
        onOpenSettings={handlers.openSettings}
      />
    </SidebarProvider>,
  );
}

const topicsButton = () => screen.getByRole('button', { name: '工作台' });
const unclassifiedButton = () => screen.getByRole('button', { name: /^资料/ });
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
  state.selectedFeedId = null;
  state.selectedFolderId = null;
  useFeedSidebarStore.setState({ feedsOpen: true, closedFolderIds: [] });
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

    const button = unclassifiedButton();
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button).not.toHaveTextContent(/\d/);
    expect(screen.queryByText('未归类')).not.toBeInTheDocument();
    expect(screen.queryByText('已固定')).not.toBeInTheDocument();
  });

  it('有不属于任何主题的未读资料时亮红点', () => {
    state.books = [book('in-topic', null), book('fresh', null), book('read', 500)];
    renderSidebar();
    expect(within(unclassifiedButton()).getByRole('img', { name: '有未读资料' })).toHaveClass('bg-red-500');
  });

  it('未读的资料都在主题里时不亮红点', () => {
    state.books = [book('in-topic', null), book('read', 500)];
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

  it('在工作台首页亮父项，「主题」不亮', () => {
    renderSidebar({ activeTab: 'home' });
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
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

  it('在未归类列表上亮「资料」，父项不亮', () => {
    renderSidebar({ unclassifiedActive: true });
    expect(unclassifiedButton()).toHaveAttribute('aria-current', 'page');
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

  it('主题体系内的其他页面（含未固定的主题页）亮父项', () => {
    renderSidebar({ currentRel: rel('乙') });
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
    expect(pinButton('甲')).not.toHaveAttribute('aria-current');
    expect(unclassifiedButton()).not.toHaveAttribute('aria-current');
  });

  it('子列表收起后改亮父项，收起状态记下来', () => {
    renderSidebar({ unclassifiedActive: true });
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

  it('订阅那边亮「订阅」，主题一侧都不亮', () => {
    renderSidebar({ activeTab: 'feeds' });
    expect(screen.getByRole('button', { name: /^订阅/ })).toHaveAttribute('aria-current', 'page');
    expect(topicsButton()).not.toHaveAttribute('aria-current');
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
    renderSidebar({ open: false, unclassifiedActive: true });

    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '收起工作台子列表' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '资料里有未读' })).toHaveClass('absolute');
    expect(screen.getByRole('img', { name: '订阅有新条目' })).toHaveClass('absolute');
    expect(screen.queryByRole('img', { name: '有新条目' })).not.toBeInTheDocument();
    // 子项看不见，停在资料上改亮父项
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
  });

  it('都没有未读时没有小点', () => {
    state.books = [book('in-topic', null)];
    renderSidebar({ open: false });
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('点击', () => {
  it('工作台回工作台首页、资料进列表、订阅切 tab、设置开弹窗', () => {
    renderSidebar();

    fireEvent.click(topicsButton());
    expect(handlers.openWorkbenchHome).toHaveBeenCalledOnce();
    expect(handlers.openTopicsHome).not.toHaveBeenCalled();
    fireEvent.click(unclassifiedButton());
    expect(handlers.openUnclassified).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: /^订阅/ }));
    expect(handlers.openFeeds).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(handlers.openSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /资料库|书架/ })).not.toBeInTheDocument();
  });
});

describe('订阅子树', () => {
  const feedsButton = () => screen.getByRole('button', { name: /^订阅/ });
  const feedSubList = () => screen.getByTestId('feed-sub-list');
  const feedRow = (id: string) => document.querySelector<HTMLElement>(`[data-feed="${id}"]`)!;
  const folderBox = (id: string) => document.querySelector<HTMLElement>(`[data-feed-folder="${id}"]`)!;

  beforeEach(() => {
    state.folders = [folder('f1', '科技'), folder('f2', '空的', 1)];
    state.feeds = [
      feed('a', '少数派', { folderId: 'f1' }),
      feed('b', '阮一峰'),
      feed('c', '停掉的源', { enabled: false }),
      feed('d', '孤儿源', { folderId: 'gone' }),
      feed('e', '失败的源', { failCount: 3 }),
    ];
  });

  it('文件夹在前、未归类的源在后、最后是「发现更多源」；停用的源不显示，空文件夹有提示', () => {
    renderSidebar();
    const labels = within(feedSubList()).getAllByRole('button')
      .map(button => button.getAttribute('aria-label') ?? button.textContent);
    expect(labels).toEqual([
      '科技', '收起「科技」', '少数派',
      '空的', '收起「空的」',
      '阮一峰', '孤儿源', '失败的源',
      '发现更多源',
    ]);
    expect(screen.queryByText('停掉的源')).not.toBeInTheDocument();
    expect(within(folderBox('f2')).getByText('把源拖到这里')).toBeInTheDocument();
    expect(within(feedRow('e')).getByText('失败的源')).toHaveClass('text-destructive');
  });

  it('点父项看全部、点文件夹名看合并条目、点源、点发现', () => {
    renderSidebar();
    fireEvent.click(feedsButton());
    expect(handlers.openFeeds).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '科技' }));
    expect(handlers.openFeedFolder).toHaveBeenCalledWith('f1');
    fireEvent.click(feedRow('b'));
    expect(handlers.openFeed).toHaveBeenCalledWith('b');
    fireEvent.click(screen.getByRole('button', { name: '发现更多源' }));
    expect(handlers.openFeedDiscover).toHaveBeenCalledOnce();
  });

  it('箭头收起子树：子树不渲染、父项亮红点，记下来，不跳页', () => {
    state.unseenTodayCount = 1;
    renderSidebar();
    expect(within(feedsButton()).queryByRole('img', { name: '有新条目' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '收起订阅源' }));
    expect(screen.queryByTestId('feed-sub-list')).not.toBeInTheDocument();
    expect(within(feedsButton()).getByRole('img', { name: '有新条目' })).toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.feedsOpen')).toBe('false');
    expect(handlers.openFeeds).not.toHaveBeenCalled();
  });

  it('源有未看亮红点；文件夹收起时由文件夹替它亮，展开时文件夹不亮', () => {
    state.feedItems = [feedItem('x', 'a'), feedItem('y', 'b', 'seen')];
    renderSidebar();
    expect(screen.getByRole('img', { name: '少数派有未看内容' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '阮一峰有未看内容' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '科技有未看内容' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '收起「科技」' }));
    expect(feedRow('a')).toBeNull();
    expect(screen.getByRole('img', { name: '科技有未看内容' })).toBeInTheDocument();
    expect(useFeedSidebarStore.getState().closedFolderIds).toEqual(['f1']);
  });

  it('新建文件夹按钮：建好后展开子树并进入改名，回车提交', async () => {
    useFeedSidebarStore.setState({ feedsOpen: false });
    state.inbox.createFolder.mockImplementation(async () => {
      const created = folder('new', '未命名文件夹', 2);
      state.folders = [...state.folders, created];
      return created;
    });
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: '新建文件夹' }));
    const input = await screen.findByRole('textbox', { name: '文件夹名称' });
    expect(state.inbox.createFolder).toHaveBeenCalledOnce();
    expect(input).toHaveValue('未命名文件夹');
    expect(feedSubList()).toContainElement(input);

    fireEvent.change(input, { target: { value: '读书' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.inbox.renameFolder).toHaveBeenCalledWith('new', '读书');
    expect(screen.queryByRole('textbox', { name: '文件夹名称' })).not.toBeInTheDocument();
  });

  it('改名时 Esc 放弃、输入法组字中的回车不提交', async () => {
    state.inbox.createFolder.mockImplementation(async () => {
      const created = folder('new', '未命名文件夹', 2);
      state.folders = [...state.folders, created];
      return created;
    });
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: '新建文件夹' }));
    const input = await screen.findByRole('textbox', { name: '文件夹名称' });
    fireEvent.change(input, { target: { value: '读' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(input).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: '文件夹名称' })).not.toBeInTheDocument();
    expect(state.inbox.renameFolder).not.toHaveBeenCalled();
  });

  it('拖源到文件夹 = 放进去并展开；拖到「订阅」行 = 移出到未归类', () => {
    useFeedSidebarStore.setState({ closedFolderIds: ['f2'] });
    renderSidebar();

    fireEvent.dragStart(feedRow('b'));
    expect(feedRow('b')).toHaveClass('opacity-40');
    fireEvent.dragOver(folderBox('f2'), { dataTransfer: { types: [] } });
    expect(folderBox('f2')).toHaveAttribute('data-feed-drop', 'true');
    fireEvent.drop(folderBox('f2'), { dataTransfer: { types: [], getData: () => '' } });
    expect(state.inbox.moveFeedToFolder).toHaveBeenCalledWith('b', 'f2');
    expect(useFeedSidebarStore.getState().closedFolderIds).toEqual([]);
    expect(feedRow('b')).not.toHaveClass('opacity-40');

    fireEvent.drop(feedsButton(), { dataTransfer: { types: [FEED_DRAG_TYPE], getData: () => 'a' } });
    expect(state.inbox.moveFeedToFolder).toHaveBeenLastCalledWith('a', null);
  });

  it('订阅的落点不接主题拖拽，工作台那块也不接源拖拽', () => {
    renderSidebar();
    fireEvent.dragOver(folderBox('f1'), { dataTransfer: { types: [TOPIC_DRAG_TYPE] } });
    expect(folderBox('f1')).not.toHaveAttribute('data-feed-drop');
    fireEvent.drop(folderBox('f1'), { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => '' } });
    expect(state.inbox.moveFeedToFolder).not.toHaveBeenCalled();

    fireEvent.dragOver(subList(), { dataTransfer: { types: [FEED_DRAG_TYPE] } });
    expect(subList()).not.toHaveAttribute('data-drop-zone');
  });

  it('右键文件夹删除：只拆文件夹，toast 报回到未归类的源数', async () => {
    state.feeds = [...state.feeds, feed('z', '停用的成员', { folderId: 'f1', enabled: false })];
    state.inbox.deleteFolder.mockResolvedValue(2);
    renderSidebar();
    fireEvent.contextMenu(screen.getByRole('button', { name: '科技' }));
    expect(await screen.findByText('2 个源会回到未归类')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '删除文件夹' }));
    expect(state.inbox.deleteFolder).toHaveBeenCalledWith('f1');
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已删除文件夹「科技」，2 个源回到未归类'));
  });

  it('右键文件夹：没有未看时「全部标记已看」置灰', async () => {
    renderSidebar();
    fireEvent.contextMenu(screen.getByRole('button', { name: '科技' }));
    expect(await screen.findByRole('menuitem', { name: '全部标记已看' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('右键源「移动到…」：勾着当前所在，点别的文件夹就移过去', async () => {
    renderSidebar();
    fireEvent.contextMenu(feedRow('a'));
    fireEvent.click(await screen.findByRole('menuitem', { name: '移动到…' }));
    const target = await screen.findByRole('menuitem', { name: '空的' });
    expect(screen.getByRole('menuitem', { name: /科技/ })).toContainElement(screen.getByLabelText('当前所在'));
    fireEvent.click(target);
    expect(state.inbox.moveFeedToFolder).toHaveBeenCalledWith('a', 'f2');
  });

  describe('高亮', () => {
    const lit = () => [...document.querySelectorAll('[aria-current="page"]')].map(el => el.textContent);

    it('列表视图：选中源亮源、选中文件夹亮文件夹、全部亮父项', () => {
      state.selectedFeedId = 'b';
      const { unmount } = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(lit()).toEqual(['阮一峰']);
      unmount();

      state.selectedFeedId = null;
      state.selectedFolderId = 'f1';
      const second = renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(screen.getByRole('button', { name: '科技' })).toHaveAttribute('aria-current', 'page');
      expect(feedsButton()).not.toHaveAttribute('aria-current');
      second.unmount();

      state.selectedFolderId = null;
      renderSidebar({ activeTab: 'feeds', feedsView: 'list' });
      expect(feedsButton()).toHaveAttribute('aria-current', 'page');
    });

    it('读正文亮所属源；所在文件夹收起时亮文件夹；源停用了亮父项', () => {
      const first = renderSidebar({ activeTab: 'feeds', feedsView: 'item', readingFeedId: 'a' });
      expect(within(feedRow('a')).getByRole('button')).toHaveAttribute('aria-current', 'page');
      act(() => useFeedSidebarStore.getState().toggleFolder('f1'));
      expect(screen.getByRole('button', { name: '科技' })).toHaveAttribute('aria-current', 'page');
      first.unmount();

      renderSidebar({ activeTab: 'feeds', feedsView: 'item', readingFeedId: 'c' });
      expect(feedsButton()).toHaveAttribute('aria-current', 'page');
    });

    it('发现页亮「发现更多源」；子树收起时一律亮父项', () => {
      renderSidebar({ activeTab: 'feeds', feedsView: 'manager' });
      expect(screen.getByRole('button', { name: '发现更多源' })).toHaveAttribute('aria-current', 'page');
      expect(feedsButton()).not.toHaveAttribute('aria-current');

      act(() => useFeedSidebarStore.getState().setFeedsOpen(false));
      expect(feedsButton()).toHaveAttribute('aria-current', 'page');
    });
  });
});
