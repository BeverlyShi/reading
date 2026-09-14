/**
 * AppSidebar.test.tsx — 左侧主导航：未归类计数与红点、固定主题（点击 / 取消 / 拖入 / 排序）、
 * 高亮规则、订阅红点与折叠态降级。
 *
 * wiki 两个 store、bookStore 与 inboxStore 全部 mock 成纯数据；固定主题用真 store
 * （它就是个 localStorage 偏好），toast 换成桩件看文案。
 */
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { SidebarProvider } from '@/components/ui/sidebar';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { AppSidebar, type TabKey } from '../AppSidebar';

const state = vi.hoisted(() => ({
  books: [] as Book[],
  booksLoaded: true,
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  loading: false,
  error: null as string | null,
  index: { byType: { question: [] as unknown[] }, byRel: new Map<string, unknown>(), readFailures: [] as string[] },
  unseenTodayCount: 0,
  toast: vi.fn(),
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
vi.mock('@/stores/inboxStore', () => ({
  useInboxStore: (select: (s: { unseenTodayCount: number }) => unknown) =>
    select({ unseenTodayCount: state.unseenTodayCount }),
}));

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

const handlers = {
  openTopicsHome: vi.fn(),
  openUnclassified: vi.fn(),
  openTopic: vi.fn(),
  openFeeds: vi.fn(),
  openSettings: vi.fn(),
};

function renderSidebar({ activeTab = 'questions', open = true, unclassifiedActive = false, currentRel = null }: {
  activeTab?: TabKey; open?: boolean; unclassifiedActive?: boolean; currentRel?: string | null;
} = {}) {
  return render(
    <SidebarProvider open={open} onOpenChange={vi.fn()}>
      <AppSidebar
        activeTab={activeTab}
        unclassifiedActive={unclassifiedActive}
        currentRel={currentRel}
        onOpenTopicsHome={handlers.openTopicsHome}
        onOpenUnclassified={handlers.openUnclassified}
        onOpenTopic={handlers.openTopic}
        onOpenFeeds={handlers.openFeeds}
        onOpenSettings={handlers.openSettings}
      />
    </SidebarProvider>,
  );
}

const topicsButton = () => screen.getByRole('button', { name: '主题' });
const unclassifiedButton = () => screen.getByRole('button', { name: /^未归类/ });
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
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  setTopics([topic('甲', ['in-topic']), topic('乙'), topic('丙')]);
  useTopicPinsStore.setState({ pins: { '/wiki': [] }, topicsOpen: true });
  vi.clearAllMocks();
});

describe('未归类', () => {
  it('报不属于任何主题的资料数，有未读时计数左边亮红点', () => {
    state.books = [book('in-topic', null), book('fresh', null), book('read', 500)];
    renderSidebar();

    const button = unclassifiedButton();
    expect(within(button).getByText('2')).toBeInTheDocument();
    const dot = within(button).getByRole('img', { name: '有未读资料' });
    expect(dot).toHaveClass('bg-red-500');
    expect(dot.compareDocumentPosition(within(button).getByText('2')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('未读的资料都在主题里时不亮红点', () => {
    state.books = [book('in-topic', null), book('read', 500)];
    renderSidebar();

    expect(within(unclassifiedButton()).getByText('1')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '有未读资料' })).not.toBeInTheDocument();
  });

  it('书库还没成功加载过一次时不报数也不亮红点', () => {
    state.books = [book('fresh', null)];
    state.booksLoaded = false;
    renderSidebar();

    expect(unclassifiedButton()).toHaveTextContent(/^未归类$/);
    expect(screen.queryByRole('img', { name: '有未读资料' })).not.toBeInTheDocument();
  });

  it('索引还没对上当前根时不报数', () => {
    state.books = [book('fresh', null)];
    state.indexedRoot = '/old';
    renderSidebar();

    expect(unclassifiedButton()).toHaveTextContent(/^未归类$/);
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
    expect(screen.getByText('已固定')).toBeInTheDocument();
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

  it('拖到收起的「主题」父项上也固定，并把子列表展开', () => {
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: '收起主题子列表' }));
    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();

    fireEvent.drop(topicsButton(), { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => rel('丙') } });
    expect(pins()).toEqual([rel('丙')]);
    expect(pinButton('丙')).toBeInTheDocument();
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('true');
    expect(handlers.openTopicsHome).not.toHaveBeenCalled();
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

  it('在未归类列表上亮「未归类」，父项不亮', () => {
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

  it('主题体系内的其他页面（含未固定的主题页）亮父项', () => {
    renderSidebar({ currentRel: rel('乙') });
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
    expect(pinButton('甲')).not.toHaveAttribute('aria-current');
    expect(unclassifiedButton()).not.toHaveAttribute('aria-current');
  });

  it('子列表收起后改亮父项，收起状态记下来', () => {
    renderSidebar({ unclassifiedActive: true });
    fireEvent.click(screen.getByRole('button', { name: '收起主题子列表' }));
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
    expect(localStorage.getItem('wenji.sidebar.topicsOpen')).toBe('false');
    expect(handlers.openTopicsHome).not.toHaveBeenCalled();
  });

  it('收起状态从 store 读：别处收起或展开，侧栏跟着变', () => {
    useTopicPinsStore.setState({ topicsOpen: false });
    renderSidebar();
    expect(screen.queryByTestId('topic-sub-list')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开主题子列表' })).toHaveAttribute('aria-expanded', 'false');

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
  it('今天有没看的新条目时亮', () => {
    state.unseenTodayCount = 3;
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
    expect(screen.queryByRole('button', { name: '收起主题子列表' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '未归类里有未读资料' })).toHaveClass('absolute');
    expect(screen.getByRole('img', { name: '订阅有新条目' })).toHaveClass('absolute');
    expect(screen.queryByRole('img', { name: '有新条目' })).not.toBeInTheDocument();
    // 子项看不见，停在未归类上改亮父项
    expect(topicsButton()).toHaveAttribute('aria-current', 'page');
  });

  it('都没有未读时没有小点', () => {
    state.books = [book('in-topic', null)];
    renderSidebar({ open: false });
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('点击', () => {
  it('主题回首页、未归类进列表、订阅切 tab、设置开弹窗', () => {
    renderSidebar();

    fireEvent.click(topicsButton());
    expect(handlers.openTopicsHome).toHaveBeenCalledOnce();
    fireEvent.click(unclassifiedButton());
    expect(handlers.openUnclassified).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: /^订阅/ }));
    expect(handlers.openFeeds).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(handlers.openSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /资料库|书架/ })).not.toBeInTheDocument();
  });
});
