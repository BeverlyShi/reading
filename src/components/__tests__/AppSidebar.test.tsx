/**
 * AppSidebar.test.tsx — 左侧主导航：三个一级项（概览 / 订阅 / 主题）、「置顶主题」一节（「+」新建、「待归类」、
 * 固定主题的点击 / 取消 / 拖入 / 排序 / 种子）、高亮规则、红点与折叠态降级、语言切换。
 *
 * wiki 两个 store、bookStore 与 inboxStore 全部 mock 成纯数据；固定主题用真 store（它就是 localStorage 偏好），
 * toast 换成桩件看文案。
 */
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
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
vi.mock('@/stores/inboxStore', () => ({
  useInboxStore: (select: (s: { unseenTodayCount: number }) => unknown) => select({ unseenTodayCount: state.unseenTodayCount }),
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
  openOverview: vi.fn(),
  openFeeds: vi.fn(),
  openTopicsHome: vi.fn(),
  openTopic: vi.fn(),
  openUnclassified: vi.fn(),
  newTopic: vi.fn(),
  openSettings: vi.fn(),
};

function renderSidebar({
  activeTab = 'home', open = true, topicsHomeActive = false, materialsActive = false, unclassifiedActive = false,
  currentRel = null,
}: {
  activeTab?: TabKey; open?: boolean; topicsHomeActive?: boolean; materialsActive?: boolean; unclassifiedActive?: boolean;
  currentRel?: string | null;
} = {}) {
  return render(
    <SidebarProvider open={open} onOpenChange={vi.fn()}>
      <AppSidebar
        activeTab={activeTab}
        topicsHomeActive={topicsHomeActive}
        materialsActive={materialsActive}
        unclassifiedActive={unclassifiedActive}
        currentRel={currentRel}
        onOpenOverview={handlers.openOverview}
        onOpenFeeds={handlers.openFeeds}
        onOpenTopicsHome={handlers.openTopicsHome}
        onOpenTopic={handlers.openTopic}
        onOpenUnclassified={handlers.openUnclassified}
        onNewTopic={handlers.newTopic}
        onOpenSettings={handlers.openSettings}
      />
    </SidebarProvider>,
  );
}

const mainButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
const inboxButton = () => screen.queryByRole('button', { name: /^待归类/ });
const pinButton = (title: string) => screen.getByRole('button', { name: title });
const pinRow = (title: string) => document.querySelector<HTMLElement>(`[data-pin="${rel(title)}"]`)!;
const pinSection = () => screen.getByTestId('pinned-section');
const pins = () => useTopicPinsStore.getState().pins['/wiki'];
const current = () => document.querySelectorAll('[aria-current="page"]');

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
  useTopicPinsStore.setState({ pins: { '/wiki': [] } });
  vi.clearAllMocks();
});

describe('一级项', () => {
  it('依次是概览、订阅、主题，各自进对应页面；设置开弹窗', () => {
    renderSidebar();
    const labels = [...document.querySelectorAll('[data-sidebar="menu-button"]')].map(el => el.textContent?.trim());
    expect(labels.slice(0, 3)).toEqual(['概览', '订阅', '主题']);

    fireEvent.click(mainButton('概览'));
    fireEvent.click(mainButton('订阅'));
    fireEvent.click(mainButton('主题'));
    fireEvent.click(mainButton('设置'));
    expect(handlers.openOverview).toHaveBeenCalledOnce();
    expect(handlers.openFeeds).toHaveBeenCalledOnce();
    expect(handlers.openTopicsHome).toHaveBeenCalledOnce();
    expect(handlers.openSettings).toHaveBeenCalledOnce();
  });

  it('不再有工作台、资料、每日速递、订阅分类这些旧入口', () => {
    renderSidebar();
    for (const name of ['工作台', '资料', '每日速递', '全部条目', '管理源']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('订阅今天有没看的新条目时亮红点，没有就不亮', () => {
    state.unseenTodayCount = 2;
    const { unmount } = renderSidebar();
    expect(screen.getByRole('img', { name: '订阅有新条目' })).toBeInTheDocument();
    unmount();
    state.unseenTodayCount = 0;
    renderSidebar();
    expect(screen.queryByRole('img', { name: '订阅有新条目' })).not.toBeInTheDocument();
  });
});

describe('「置顶主题」一节', () => {
  it('小标题右边的「+」请求新建主题', () => {
    renderSidebar();
    expect(screen.getByText('置顶主题')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    expect(handlers.newTopic).toHaveBeenCalledOnce();
  });

  it('有没放进任何主题的资料才出「待归类」，排在置顶主题前面，点了进未归类', () => {
    state.books = [book('in-topic', 1), book('loose', 1)];
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('乙')] } });
    renderSidebar();

    const list = screen.getByTestId('pinned-topic-list');
    expect(list.firstElementChild).toBe(inboxButton());
    expect(screen.queryByRole('img', { name: '待归类里有未读资料' })).not.toBeInTheDocument();
    fireEvent.click(inboxButton()!);
    expect(handlers.openUnclassified).toHaveBeenCalledOnce();
  });

  it('资料都在主题里时没有「待归类」', () => {
    state.books = [book('in-topic', null)];
    renderSidebar();
    expect(inboxButton()).not.toBeInTheDocument();
  });

  it('待归类里有没打开过的资料时亮红点；书库或索引没就绪时不出这一行，重建索引期间照常显示', () => {
    state.books = [book('loose', null)];
    const { unmount } = renderSidebar();
    expect(screen.getByRole('img', { name: '待归类里有未读资料' })).toBeInTheDocument();
    unmount();

    state.booksLoaded = false;
    const second = renderSidebar();
    expect(inboxButton()).not.toBeInTheDocument();
    second.unmount();

    // 已建过的索引在重建期间沿用：这一行不消失，下面的置顶主题不跟着跳
    state.booksLoaded = true;
    state.loading = true;
    renderSidebar();
    expect(inboxButton()).toBeInTheDocument();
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

  it('外面拖进来的主题落到这一节上即固定，拖过时整块亮起', () => {
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲')] } });
    renderSidebar();

    fireEvent.dragOver(pinSection(), { dataTransfer: { types: [TOPIC_DRAG_TYPE] } });
    expect(pinSection()).toHaveAttribute('data-drop-zone', 'true');
    fireEvent.drop(pinSection(), { dataTransfer: { types: [TOPIC_DRAG_TYPE], getData: () => rel('乙') } });

    expect(pins()).toEqual([rel('甲'), rel('乙')]);
    expect(state.toast).toHaveBeenCalledWith('已把「乙」固定到侧栏', expect.anything());
    expect(pinSection()).not.toHaveAttribute('data-drop-zone');
  });

  it('不认识的拖拽类型不接', () => {
    renderSidebar();
    fireEvent.dragOver(pinSection(), { dataTransfer: { types: ['text/plain'] } });
    expect(pinSection()).not.toHaveAttribute('data-drop-zone');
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
    state.books = [book('loose', 1)];
  });

  it('在概览上亮「概览」', () => {
    renderSidebar({ activeTab: 'home' });
    expect(current()).toHaveLength(1);
    expect(mainButton('概览')).toHaveAttribute('aria-current', 'page');
  });

  it('订阅体系（列表 / 正文 / 管理源）亮「订阅」', () => {
    renderSidebar({ activeTab: 'feeds' });
    expect(current()).toHaveLength(1);
    expect(mainButton('订阅')).toHaveAttribute('aria-current', 'page');
  });

  it('主题首页与未固定的主题页亮「主题」', () => {
    const { unmount } = renderSidebar({ activeTab: 'questions', topicsHomeActive: true });
    expect(mainButton('主题')).toHaveAttribute('aria-current', 'page');
    unmount();
    renderSidebar({ activeTab: 'questions', currentRel: rel('乙') });
    expect(current()).toHaveLength(1);
    expect(mainButton('主题')).toHaveAttribute('aria-current', 'page');
  });

  it('停在已固定主题上只亮那一行（从概览进来的也一样）', () => {
    renderSidebar({ activeTab: 'home', currentRel: rel('甲') });
    expect(current()).toHaveLength(1);
    expect(pinButton('甲')).toHaveAttribute('aria-current', 'page');
  });

  it('资料表筛的是未归类时亮「待归类」，否则亮「主题」', () => {
    const { unmount } = renderSidebar({ activeTab: 'questions', materialsActive: true, unclassifiedActive: true });
    expect(current()).toHaveLength(1);
    expect(inboxButton()).toHaveAttribute('aria-current', 'page');
    unmount();
    renderSidebar({ activeTab: 'questions', materialsActive: true });
    expect(current()).toHaveLength(1);
    expect(mainButton('主题')).toHaveAttribute('aria-current', 'page');
  });
});

describe('折叠态', () => {
  it('只留三个一级项，置顶主题整节不渲染，红点降成图标右上角的小点', () => {
    state.unseenTodayCount = 1;
    useTopicPinsStore.setState({ pins: { '/wiki': [rel('甲')] } });
    state.books = [book('loose', null)];
    renderSidebar({ open: false });

    expect(screen.queryByTestId('pinned-section')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '甲' })).not.toBeInTheDocument();
    const pip = screen.getByRole('img', { name: '订阅有新条目' });
    expect(pip).toHaveClass('absolute');
  });
});

describe('语言切换', () => {
  it('设置上方是「语言」一行的中文 | EN 分段开关，点 EN 侧栏换成英文并记住', async () => {
    renderSidebar();
    const group = screen.getByRole('radiogroup', { name: '语言' });
    expect(group.closest('li')?.nextElementSibling).toContainElement(screen.getByRole('button', { name: '设置' }));
    expect(screen.getByRole('radio', { name: '中文' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('radio', { name: 'EN' }));
    expect(await screen.findByRole('button', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByText('ReadingWiki')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Language' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'EN' })).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem('ui_language')).toBe('en');
    localStorage.removeItem('ui_language');
  });
});
