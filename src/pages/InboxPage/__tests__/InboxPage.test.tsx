/**
 * InboxPage.test.tsx — 订阅页：页头「动态 | 管理订阅」切换（宽度、换视图清勾选、管理订阅点源名回动态）、
 * 动态（一行一条混排、未看 / 已看样式与摘要、meta 行、搜索 / 状态 / 订阅源筛选、空态、正文翻篇范围、「当前全部已看」及撤销、
 * 悬停操作区与收录菜单开着常显、已看 / 未看切换、删除、勾选框显隐与 Shift 连选、消息浮条标记已看 / 收录 / 删除及撤销、
 * 「收录 ⌄」两条路径与撤销、已收录到「X」随归属变化）；
 * 管理订阅（暂时的订阅源表格：页头、列、成行与空态、筛选 / 排序 / 展开 / 打开、只筛一个源时的「管理这个订阅源」⋯ 与取消订阅后移出筛选）、
 * 订阅源筛选（选项范围与分组、多选、徽标、清除 / 重置 / 换范围清空、失效的源剔掉）、拉取失败 chip、失效范围退回全部；
 * 表格勾选（Shift 连选、表头全选 / 横杠、换筛选清空）、底部浮条、行 ⋯ 菜单、所在主题 chip、取消订阅直接生效 + 撤销（单个 / 多个）、
 * 在主题页添加订阅源带上主题。批量动作本身（乐观更新与撤销）在 tests/feed/feedBulkActions.test.ts。
 *
 * 真渲染 InboxPage / 两种表格 / 工具条 / 收录控件；inboxStore 换成一份同形的小 zustand store（范围与筛选的写法照真 store），
 * 放进主题弹窗、添加订阅源弹窗、发现与正文两档打桩。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { defaultFilters } from '@/services/feed/feedTable';
import { useInboxStore } from '@/stores/inboxStore';
import { InboxPage } from '../index';

const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  saveWithOrigin: vi.fn(),
  unsave: vi.fn(async () => {}),
  refreshNow: vi.fn(async () => {}),
  loadBooks: vi.fn(async () => {}),
  removeBook: vi.fn(async (_id: string) => {}),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  addFolderId: undefined as string | null | undefined,
  actions: {
    markFeedsSeen: vi.fn(async (): Promise<string[] | null> => []),
    setFeedsFolder: vi.fn(async () => true),
    setFeedsEnabled: vi.fn(async () => true),
    setItemsStatus: vi.fn(async () => true),
    createFolder: vi.fn(async (name: string) => ({ id: `new-${name}`, name, sortOrder: 9, createdAt: 0 })),
    deleteFolder: vi.fn(async () => 0),
    deleteFeeds: vi.fn(async () => {}),
    deleteFeed: vi.fn(async () => {}),
    unsubscribeFeeds: vi.fn((_ids: string[]) => state.undoUnsubscribe),
    updateFeed: vi.fn(async () => {}),
  },
  undoUnsubscribe: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/inboxStore', async () => {
  const { create } = await import('zustand');
  const { defaultFilters: defaults } = await import('@/services/feed/feedTable');
  type Filters = ReturnType<typeof defaults>;
  type Store = {
    feeds: Feed[]; folders: FeedFolder[]; items: FeedItem[]; loading: boolean;
    scope: { kind: 'all' } | { kind: 'folder'; folderId: string | null };
    feedView: 'stream' | 'manage';
    filters: Filters; sort: { key: 'time' | 'name'; dir: 'asc' | 'desc' };
    setScope: (scope: Store['scope']) => void; setFilters: (patch: Partial<Filters>) => void;
    resetFilters: () => void; setSort: (sort: Store['sort']) => void;
  } & Record<string, unknown>;
  const useInboxStore = create<Store>((set, get) => ({
    feeds: [], folders: [], items: [], loading: false,
    scope: { kind: 'all' }, feedView: 'stream', filters: defaults(), sort: { key: 'time', dir: 'desc' },
    setFeedView: (feedView: 'stream' | 'manage', patch?: Partial<Filters>) =>
      set(patch ? { feedView, filters: { ...get().filters, ...patch } } : { feedView }),
    setScope: scope => set({ scope, filters: { ...get().filters, q: '', folderIds: [], feedIds: [] } }),
    setFilters: patch => set({ filters: { ...get().filters, ...patch } }),
    resetFilters: () => set({ filters: defaults() }),
    setSort: sort => set({ sort }),
    refreshNow: state.refreshNow,
    saveWithOrigin: state.saveWithOrigin,
    unsave: state.unsave,
    markFeedSeen: vi.fn(),
    ...state.actions,
  }));
  return {
    useInboxStore,
    UNSUBSCRIBE_UNDO_MS: 6000,
    unseenFeedIds: (items: FeedItem[]) => new Set(items.filter(i => i.status === 'unseen').map(i => i.feedId)),
  };
});
vi.mock('@/stores/bookStore', () => ({
  useBookStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ books: [] }),
    { getState: () => ({ loadBooks: state.loadBooks, removeBook: state.removeBook }) },
  ),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ index: state.index }),
    { getState: () => ({ index: state.index }) },
  ),
}));
vi.mock('@/components/topics/AssignTopicsDialog', () => ({
  AssignTopicsDialog: ({ bookIds }: { bookIds: string[] | null }) =>
    (bookIds ? <div role="dialog" aria-label="放进主题">{bookIds.join(',')}</div> : null),
}));
vi.mock('../AddSourceDialog', () => ({
  AddSourceDialog: ({ open, folderId }: { open: boolean; folderId?: string | null }) => {
    if (open) state.addFolderId = folderId;
    return open ? <div role="dialog" aria-label="添加来源" /> : null;
  },
}));
vi.mock('../FeedManagerPane', async importOriginal => ({
  ...(await importOriginal<typeof import('../FeedManagerPane')>()),
  FeedManagerPane: () => <div>发现</div>,
}));
vi.mock('../FeedItemReaderPane', () => ({
  FeedItemReaderPane: ({ prevId, nextId }: { prevId: string | null; nextId: string | null }) =>
    <div>条目正文 上一篇:{prevId ?? '无'} 下一篇:{nextId ?? '无'}</div>,
}));

const NOW = new Date(2026, 8, 13, 15, 0);
const at = (month: number, date: number, h: number, m: number) => new Date(2026, month, date, h, m).getTime();

const feed = (id: string, title: string, patch: Partial<Feed> = {}): Feed => ({
  id, title, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
  ...patch,
});
const item = (id: string, feedId: string, publishedAt: number, patch: Partial<FeedItem> = {}): FeedItem => ({
  id, feedId, guid: id, title: `标题${id}`, link: `https://www.${feedId}.example.com/${id}`, summary: null,
  contentHtml: null, publishedAt, fetchedAt: publishedAt, status: 'seen', savedBookId: null, ...patch,
});
const topic = (rel: string, title: string, bookIds: string[]) => ({ rel, title, bookIds, linkNames: [] as string[] });
const makeIndex = (pages: ReturnType<typeof topic>[]) =>
  ({ byType: { question: pages }, byRel: new Map(pages.map(p => [p.rel, p])) }) as unknown as WikiIndex;

const handlers = {
  onOpenItem: vi.fn(), onOpenManager: vi.fn(), onOpenInbox: vi.fn(), onOpenBook: vi.fn(), onOpenSavedBook: vi.fn(),
};
const renderPage = () => render(<InboxPage view="list" {...handlers} />);
/** 消息表格里的一行（也用于订阅源表格展开出来的消息行） */
const row = (id: string) => document.querySelector<HTMLElement>(`[data-feed-item="${id}"]`)!;
/** 表格里一个订阅源的行组 */
const sourceRow = (id: string) => document.querySelector<HTMLElement>(`[data-feed-row="${id}"]`)!;
const sourceIds = () => [...document.querySelectorAll<HTMLElement>('[data-feed-row]')].map(el => el.dataset.feedRow);
const store = () => useInboxStore.getState();
/** 筛了订阅源（消息模式）的筛选 */
const msgFilters = (feedIds: string[], patch: Partial<ReturnType<typeof defaultFilters>> = {}) =>
  ({ ...defaultFilters(), feedIds, ...patch });
/** 工具条上的「订阅源」筛选按钮（订阅源表格的表头也有一个「订阅源」排序按钮） */
const sourceFilter = () =>
  screen.getAllByRole('button', { name: /^订阅源/ }).find(button => !button.closest('[role="table"]'))!;
const itemIds = () => [...document.querySelectorAll<HTMLElement>('[data-feed-item]')].map(el => el.dataset.feedItem);
const setStore = (patch: Partial<ReturnType<typeof store>>) => act(() => useInboxStore.setState(patch));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  useInboxStore.setState({
    feeds: [
      feed('a', '少数派', { folderId: 'f1' }),
      feed('b', '阮一峰'),
      feed('c', '停掉的', { enabled: false }),
    ],
    folders: [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }],
    items: [
      item('old', 'b', at(0, 3, 8, 0)),
      item('today', 'a', at(8, 13, 9, 5), { status: 'unseen' }),
      item('today2', 'a', at(8, 13, 8, 0)),
      item('yesterday', 'b', at(8, 12, 23, 59)),
      item('ign', 'a', at(8, 13, 10, 0), { status: 'ignored' }),
    ],
    scope: { kind: 'all' },
    // 多数用例测管理订阅（暂时的订阅源表格）；动态的用例各自换成 stream
    feedView: 'manage',
    filters: defaultFilters(),
    sort: { key: 'time', dir: 'desc' },
    loading: false,
  });
  state.index = makeIndex([]);
  state.saveWithOrigin.mockImplementation(async (id: string) => ({ bookId: `book-${id}`, created: true, prevStatus: 'unseen' }));
});
afterEach(() => { vi.useRealTimers(); });

describe('订阅源表格 · 页头与列', () => {
  it('全部页：面包屑「订阅 / 概览」，只留刷新（没有「全部标记已看」），有「添加订阅源」；不报任何计数', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('概览');
    expect(screen.getByRole('button', { name: /刷新/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全部标记已看' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    expect(state.refreshNow).toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);

    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(screen.getByRole('dialog', { name: '添加来源' })).toBeInTheDocument();
  });

  it('全部页有「所在主题」列与主题筛选；主题页没有，面包屑「订阅 / 主题名」，点「订阅」回全部', () => {
    const { unmount } = renderPage();
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(
      ['', '订阅源', '所在主题', '消息', '更新时间', '收录状态', ''],
    );
    expect(screen.getByRole('button', { name: /^主题/ })).toBeInTheDocument();
    unmount();

    setStore({ scope: { kind: 'folder', folderId: 'f1' } });
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('博客');
    expect(screen.queryByRole('columnheader', { name: '所在主题' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^主题/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '订阅' }));
    expect(store().scope).toEqual({ kind: 'all' });
  });

  it('默认今天：只列今天有消息的源；行里是图标 + 名称 + 红点、所在主题、最新一条（蓝点）、今天 HH:MM', () => {
    renderPage();
    expect(sourceIds()).toEqual(['a']);
    const a = within(sourceRow('a'));
    expect(a.getByRole('button', { name: '少数派' })).toBeInTheDocument();
    expect(a.getByRole('img', { name: '少数派有未看内容' })).toBeInTheDocument();
    expect(a.getByText('博客')).toBeInTheDocument();
    expect(a.getByRole('button', { name: '标题today' })).toBeInTheDocument();
    expect(a.getByRole('img', { name: '未看' })).toBeInTheDocument();
    expect(a.getByText('今天 09:05')).toBeInTheDocument();
    expect(sourceRow('a')).not.toHaveTextContent('标题ign');
  });

  it('全部时间：没有消息的源也列出（灰字），暂停的源带「已暂停」，未分类的源所在主题是「未分类」', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
    expect(within(sourceRow('c')).getByText('这段时间没有消息')).toBeInTheDocument();
    expect(within(sourceRow('c')).getByText('已暂停')).toBeInTheDocument();
    expect(within(sourceRow('b')).getByText('未分类')).toBeInTheDocument();
    expect(within(sourceRow('b')).getByText('昨天 23:59')).toBeInTheDocument();
  });
});

describe('订阅源表格 · 交互', () => {
  it('命中多条才有展开箭头；展开列出其余消息，点了开正文', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    const toggle = within(sourceRow('a')).getByRole('button', { name: '展开这段时间的全部消息' });
    expect(within(sourceRow('c')).getByRole('button', { name: '展开这段时间的全部消息' })).toHaveClass('invisible');
    expect(screen.queryByText('标题today2')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: '标题today2' }));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today2');
  });

  it('点消息标题开正文；点源名 = 回动态、订阅源筛选换成只有它（替换不追加），范围与面包屑不变', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all', feedIds: ['a', 'b'] } });
    renderPage();
    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '标题today' }));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today');

    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '少数派' }));
    expect(store().filters.feedIds).toEqual(['a']);
    expect(store().feedView).toBe('stream');
    expect(store().scope).toEqual({ kind: 'all' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('概览');
    expect(itemIds()).toEqual(['today', 'today2']);
  });

  it('排序：默认更新时间降序；点表头升序；点「订阅源」按名称', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
    const timeHeader = screen.getByRole('columnheader', { name: /更新时间/ });
    expect(timeHeader).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(within(timeHeader).getByRole('button'));
    expect(sourceIds()).toEqual(['b', 'a', 'c']);
    fireEvent.click(within(screen.getByRole('columnheader', { name: /订阅源/ })).getByRole('button'));
    expect(store().sort).toEqual({ key: 'name', dir: 'asc' });
    expect(sourceIds()).toEqual(['b', 'a', 'c']);
  });

  it('搜索命中源名或消息标题', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '阮' } });
    expect(sourceIds()).toEqual(['b']);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: 'today2' } });
    expect(sourceIds()).toEqual(['a']);
    expect(within(sourceRow('a')).getByRole('button', { name: '标题today2' })).toBeInTheDocument();
  });

  it('时间预设：徽标跟着变，非默认时出「重置」，重置回今天', async () => {
    renderPage();
    const timeButton = screen.getByRole('button', { name: /^时间/ });
    expect(timeButton).toHaveTextContent('今天');
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();
    fireEvent.click(timeButton);
    fireEvent.click(await screen.findByRole('button', { name: '全部时间' }));
    expect(store().filters.time).toBe('all');
    expect(screen.getByRole('button', { name: /^时间/ })).toHaveTextContent('全部时间');
    expect(sourceIds()).toEqual(['a', 'b', 'c']);

    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(store().filters).toEqual(defaultFilters());
  });

  it('日历：点一天只看那天（弹层不关），再点一天看两天之间（关弹层）', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^时间/ }));
    await screen.findByRole('button', { name: '全部时间' });
    const dayButton = (date: number) => screen.getByRole('button', { name: new RegExp(`^2026年9月${date}日`) });
    fireEvent.click(dayButton(12));
    const d12 = new Date(2026, 8, 12).getTime();
    expect(store().filters.time).toEqual({ from: d12, to: d12 });
    expect(sourceIds()).toEqual(['b']);
    expect(screen.getByRole('button', { name: '全部时间' })).toBeInTheDocument();

    fireEvent.click(dayButton(10));
    expect(store().filters.time).toEqual({ from: new Date(2026, 8, 10).getTime(), to: d12 });
    await waitFor(() => expect(screen.queryByRole('button', { name: '全部时间' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^时间/ })).toHaveTextContent('9月10日 – 9月12日');
  });

  it('状态：选「未看」只看未看，徽标显示', async () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^状态/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '未看' }));
    expect(store().filters.status).toBe('unseen');
    expect(screen.getByRole('button', { name: /^状态/ })).toHaveTextContent('未看');
    expect(sourceIds()).toEqual(['a']);
  });

  it('主题多选（全部页）：勾「未分类」只看没归进主题的源', async () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^主题/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '未分类' }));
    expect(store().filters.folderIds).toEqual([null]);
    expect(sourceIds()).toEqual(['b', 'c']);
    expect(screen.getByRole('button', { name: /^主题/ })).toHaveTextContent('未分类');
  });

  it('空态：默认今天没有更新 → 「看最近 7 天」；其他筛选下没有结果 → 「重置筛选」', () => {
    setStore({ items: [item('old', 'b', at(8, 10, 8, 0))] });
    renderPage();
    expect(screen.getByText('今天还没有更新')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '看最近 7 天' }));
    expect(store().filters.time).toBe('last7');
    expect(sourceIds()).toEqual(['b']);

    setStore({ filters: { ...defaultFilters(), status: 'unseen' } });
    expect(screen.getByText('没有符合条件的内容')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }));
    expect(store().filters).toEqual(defaultFilters());
  });

  it('没有任何订阅源：沿用「还没有订阅源 / 发现更多源」', () => {
    setStore({ feeds: [], items: [] });
    renderPage();
    expect(screen.getByText('还没有订阅源。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '发现更多源' }));
    expect(handlers.onOpenManager).toHaveBeenCalled();
  });

  it('收录列：未收录的最新一条给安静款「收录 ⌄」（悬停才出），点了收录不开正文', async () => {
    renderPage();
    const button = within(sourceRow('a')).getByRole('button', { name: '收录' });
    expect(button.closest('[data-variant]')).toHaveAttribute('data-variant', 'quiet');
    expect(button.closest('[data-variant]')).toHaveClass('opacity-0', 'group-hover:opacity-100');
    fireEvent.click(button);
    await waitFor(() => expect(state.saveWithOrigin).toHaveBeenCalledWith('today'));
    expect(handlers.onOpenItem).not.toHaveBeenCalled();
  });

  it('范围指向的主题已不存在就退回全部；列表还没加载时不动', () => {
    setStore({ scope: { kind: 'folder', folderId: 'gone' } });
    const first = renderPage();
    expect(store().scope).toEqual({ kind: 'all' });
    first.unmount();

    setStore({ scope: { kind: 'folder', folderId: 'x' }, feeds: [], folders: [] });
    renderPage();
    expect(store().scope).toEqual({ kind: 'folder', folderId: 'x' });
  });

  it('发现页容器与订阅表格页同宽（1120px），外层给浮条定位', () => {
    render(<InboxPage view="manager" {...handlers} />);
    expect(screen.getByText('发现').parentElement).toHaveClass('max-w-[1120px]');
    expect(screen.getByText('发现').parentElement!.parentElement).toHaveClass('relative');
  });
});

describe('动态 · 页头与视图切换', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream' }); });

  it('面包屑 + 仅图标的刷新 +「动态 | 管理订阅」；动态 800px 宽、管理订阅 1120px；工具条没有主题筛选和添加订阅源；不报任何计数', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('概览');
    const refresh = screen.getByRole('button', { name: '刷新' });
    expect(refresh).toHaveAttribute('title', '刷新');
    expect(refresh).toHaveTextContent('');
    fireEvent.click(refresh);
    expect(state.refreshNow).toHaveBeenCalled();

    const tabs = within(screen.getByRole('tablist', { name: '订阅视图' })).getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(['动态', '管理订阅']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
    expect(document.querySelector('.max-w-\\[800px\\]')).toContainElement(screen.getByRole('tablist'));

    expect(screen.getByRole('textbox', { name: '搜索' })).toHaveAttribute('placeholder', '搜索标题、摘要或订阅源…');
    expect(screen.queryByRole('button', { name: /^主题/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '添加订阅源' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '当前全部已看' })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);

    fireEvent.click(tabs[1]);
    expect(store().feedView).toBe('manage');
    expect(screen.getByRole('tab', { name: '管理订阅' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('table', { name: '订阅源' })).toBeInTheDocument();
    expect(document.querySelector('.max-w-\\[1120px\\]')).toContainElement(screen.getByRole('tablist'));
  });

  it('换视图清掉勾选', () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('checkbox', { name: '选择标题today' }));
    expect(screen.getByRole('toolbar', { name: '批量操作' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '管理订阅' }));
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '动态' }));
    expect(within(row('today')).getByRole('checkbox', { name: '选择标题today' })).toHaveAttribute('aria-checked', 'false');
  });

  it('管理订阅里点源名 = 回动态只看这个源', () => {
    setStore({ feedView: 'manage', filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '少数派' }));
    expect(store().feedView).toBe('stream');
    expect(store().filters.feedIds).toEqual(['a']);
    expect(itemIds()).toEqual(['today', 'today2']);
  });
});

describe('动态 · 列表', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream' }); });

  const title = (id: string) => within(row(id)).getByRole('button', { name: `标题${id}` });

  it('一行一条、不分组，新 → 旧，多个源混排；ignored 不出现；默认只看今天', () => {
    const { unmount } = renderPage();
    expect(itemIds()).toEqual(['today', 'today2']);
    unmount();
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    expect(itemIds()).toEqual(['today', 'today2', 'yesterday', 'old']);
  });

  it('未看：蓝点 + 加粗；已看：变淡；有摘要才出两行摘要', () => {
    setStore({
      items: [
        item('today', 'a', at(8, 13, 9, 5), { status: 'unseen', summary: '一段摘要' }),
        item('today2', 'a', at(8, 13, 8, 0)),
      ],
    });
    renderPage();
    expect(within(row('today')).getByRole('img', { name: '未看' })).toBeInTheDocument();
    expect(title('today')).toHaveClass('font-semibold', 'text-foreground');
    expect(within(row('today2')).queryByRole('img', { name: '未看' })).not.toBeInTheDocument();
    expect(title('today2')).toHaveClass('text-muted-foreground');
    expect(within(row('today')).getByText('一段摘要')).toHaveClass('line-clamp-2');
    expect(row('today2').querySelector('p')).toBeNull();
    fireEvent.click(title('today'));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today');
  });

  it('meta 行：源名 · 主题（只在概览）· 时间（今天 / 昨天 HH:mm / M月D日）；点源名 = 订阅源筛选只留它', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    const { unmount } = renderPage();
    expect(row('today')).toHaveTextContent('少数派·博客·今天 09:05');
    expect(row('yesterday')).toHaveTextContent('阮一峰·未分类·昨天 23:59');
    expect(row('old')).toHaveTextContent('阮一峰·未分类·1月3日');
    fireEvent.click(within(row('yesterday')).getByRole('button', { name: '阮一峰' }));
    expect(store().filters.feedIds).toEqual(['b']);
    expect(store().feedView).toBe('stream');
    expect(itemIds()).toEqual(['yesterday', 'old']);
    unmount();

    setStore({ scope: { kind: 'folder', folderId: 'f1' }, filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    expect(row('today')).toHaveTextContent('少数派·今天 09:05');
    expect(row('today')).not.toHaveTextContent('博客');
  });

  it('筛选：搜索命中标题 / 摘要 / 源名；状态「未看」；订阅源多选；主题筛选不认（侧栏管范围）', () => {
    setStore({
      filters: { ...defaultFilters(), time: 'all', folderIds: ['f1'] },
      items: [...store().items.filter(i => i.id !== 'old'), item('old', 'b', at(0, 3, 8, 0), { summary: '藏在摘要里' })],
    });
    renderPage();
    expect(itemIds()).toEqual(['today', 'today2', 'yesterday', 'old']);
    const search = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(search, { target: { value: 'today2' } });
    expect(itemIds()).toEqual(['today2']);
    fireEvent.change(search, { target: { value: '摘要' } });
    expect(itemIds()).toEqual(['old']);
    fireEvent.change(search, { target: { value: '少数' } });
    expect(itemIds()).toEqual(['today', 'today2']);
    act(() => store().setFilters({ q: '', status: 'unseen' }));
    expect(itemIds()).toEqual(['today']);
    act(() => store().setFilters({ status: 'all', feedIds: ['b'] }));
    expect(itemIds()).toEqual(['yesterday', 'old']);
    expect(sourceFilter()).toHaveTextContent('阮一峰');
  });

  it('空态：今天且没有别的筛选 →「今天还没有新消息」+「看最近 7 天」；否则「没有符合条件的消息」+「重置筛选」', () => {
    setStore({ items: [item('old', 'b', at(8, 10, 8, 0))] });
    renderPage();
    expect(screen.getByText('今天还没有新消息')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '看最近 7 天' }));
    expect(store().filters.time).toBe('last7');
    expect(itemIds()).toEqual(['old']);

    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '没有这个' } });
    expect(screen.getByText('没有符合条件的消息')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }));
    expect(store().filters).toEqual(defaultFilters());
    expect(store().feedView).toBe('stream');
  });

  it('正文翻篇的范围 = 动态列表的可见顺序（不看状态筛选）', () => {
    setStore({ filters: msgFilters(['a', 'b'], { time: 'all', status: 'unseen' }) });
    const { unmount } = render(<InboxPage view="item" itemId="today2" {...handlers} />);
    expect(screen.getByText(/条目正文/)).toHaveTextContent('上一篇:today 下一篇:yesterday');
    unmount();

    setStore({ filters: msgFilters(['b'], { time: 'all' }) });
    render(<InboxPage view="item" itemId="yesterday" {...handlers} />);
    expect(screen.getByText(/条目正文/)).toHaveTextContent('上一篇:无 下一篇:old');
  });
});

describe('动态 · 当前全部已看', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream' }); });

  const lastToast = () => {
    const [message, options] = state.toast.mock.calls[state.toast.mock.calls.length - 1] as [string, { action?: { label: string; onClick: () => void } } | undefined];
    return { message, undo: options?.action?.onClick };
  };

  it('只标当前看得见的未看，toast 带撤销（恢复成未看）', async () => {
    setStore({ items: [...store().items, item('y-unseen', 'b', at(8, 12, 8, 0), { status: 'unseen' })] });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '当前全部已看' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today'], 'seen'));
    expect(lastToast().message).toBe('已标记为已看');
    lastToast().undo!();
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenLastCalledWith(['today'], 'unseen'));
  });

  it('列表里没有未看就禁用', () => {
    setStore({ filters: { ...defaultFilters(), status: 'seen' } });
    renderPage();
    expect(screen.getByRole('button', { name: '当前全部已看' })).toBeDisabled();
  });
});

describe('动态 · 行操作与勾选', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: { ...defaultFilters(), time: 'all' } }); });

  const actions = (id: string) => row(id).querySelector<HTMLElement>('[data-row-actions]')!;
  const box = (id: string) => within(row(id)).getByRole('checkbox', { name: `选择标题${id}` });
  const bar = () => screen.queryByRole('toolbar', { name: '批量操作' });
  const lastToast = () => {
    const [message, options] = state.toast.mock.calls[state.toast.mock.calls.length - 1] as [string, { action?: { label: string; onClick: () => void } } | undefined];
    return { message, undo: options?.action?.onClick };
  };

  it('操作区平时隐藏（点不中），悬停 / 键盘焦点 / 无悬停设备时出现；收录菜单开着时常显', async () => {
    renderPage();
    expect(row('today')).toHaveClass('group');
    expect(actions('today')).toHaveClass(
      'opacity-0', 'pointer-events-none',
      'group-hover:opacity-100', 'group-hover:pointer-events-auto',
      'group-focus-within:opacity-100', 'group-focus-within:pointer-events-auto',
      '[@media(hover:none)]:opacity-100', '[@media(hover:none)]:pointer-events-auto',
    );
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录到…' }));
    await screen.findByRole('menuitem', { name: '收录到主题…' });
    expect(actions('today')).toHaveClass('opacity-100');
    expect(actions('today')).not.toHaveClass('opacity-0');
  });

  it('已看 / 未看切换：未看的「标记已看」，看过的「标记未看」', async () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '标记已看' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today'], 'seen'));
    fireEvent.click(within(row('today2')).getByRole('button', { name: '标记未看' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today2'], 'unseen'));
  });

  it('删除：置 ignored，toast 带撤销', async () => {
    renderPage();
    fireEvent.click(within(row('today2')).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today2'], 'ignored'));
    expect(lastToast().message).toBe('已删除 1 条，不会再出现在订阅里');
    lastToast().undo!();
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenLastCalledWith(['today2'], 'seen'));
  });

  it('勾选框平时隐藏、悬停才出；勾上任何一行后全部常显；Shift 连选；浮条', () => {
    renderPage();
    const wrap = (id: string) => box(id).parentElement!;
    expect(wrap('today')).toHaveClass('opacity-0', 'group-hover:opacity-100');
    expect(bar()).not.toBeInTheDocument();

    fireEvent.click(box('today'));
    for (const id of ['today', 'today2', 'yesterday', 'old']) expect(wrap(id)).not.toHaveClass('opacity-0');
    expect(bar()).toHaveTextContent('已选 1 条');

    fireEvent.click(box('yesterday'), { shiftKey: true });
    expect(box('today2')).toHaveAttribute('aria-checked', 'true');
    expect(box('old')).toHaveAttribute('aria-checked', 'false');
    expect(bar()).toHaveTextContent('已选 3 条');

    fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
    expect(bar()).not.toBeInTheDocument();
    expect(wrap('today')).toHaveClass('opacity-0');
  });

  it('浮条「删除」：选中的都置 ignored；撤销把各条恢复成删除前的状态；做完清掉选择', async () => {
    renderPage();
    fireEvent.click(box('today'));
    fireEvent.click(box('today2'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today', 'today2'], 'ignored'));
    expect(bar()).not.toBeInTheDocument();
    expect(lastToast().message).toBe('已删除 2 条，不会再出现在订阅里');
    lastToast().undo!();
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today2'], 'seen'));
    expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today'], 'unseen');
  });

  it('浮条「标记已看」：只改其中没看过的，toast 带撤销（恢复成未看）', async () => {
    renderPage();
    fireEvent.click(box('today'));
    fireEvent.click(box('today2'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '标记已看' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today'], 'seen'));
    expect(lastToast().message).toBe('已标记为已看');
    lastToast().undo!();
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenLastCalledWith(['today'], 'unseen'));
  });

  it('浮条「收录」：逐条收到资料库（已收录的跳过），toast「已收录到资料库」带撤销', async () => {
    setStore({ items: [...store().items, item('s', 'a', at(8, 13, 7, 0), { status: 'saved', savedBookId: 'b1' })] });
    renderPage();
    fireEvent.click(box('today'));
    fireEvent.click(box('s'), { shiftKey: true });
    expect(bar()).toHaveTextContent('已选 3 条');
    fireEvent.click(within(bar()!).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已收录到资料库', expect.anything()));
    expect(state.saveWithOrigin.mock.calls.map(call => call[0])).toEqual(['today', 'today2']);
    expect(state.loadBooks).toHaveBeenCalled();
    expect(bar()).not.toBeInTheDocument();

    lastToast().undo!();
    await waitFor(() => expect(state.unsave).toHaveBeenCalledTimes(2));
    expect(state.removeBook.mock.calls.map(call => call[0])).toEqual(['book-today', 'book-today2']);
  });

  it('浮条「收录」：都是早先已有的资料就不给撤销；全失败只报错', async () => {
    state.saveWithOrigin.mockResolvedValue({ bookId: 'old', created: false, prevStatus: 'seen' });
    const { unmount } = renderPage();
    fireEvent.click(box('today'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已收录到资料库', undefined));
    unmount();

    vi.clearAllMocks();
    state.saveWithOrigin.mockRejectedValue(new Error('坏了'));
    renderPage();
    fireEvent.click(box('today'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith('收录失败，请重试'));
    expect(state.toast).not.toHaveBeenCalled();
  });
});

describe('管理订阅 · 只筛一个订阅源', () => {
  beforeEach(() => { useInboxStore.setState({ filters: msgFilters(['a']) }); });

  it('订阅源表格只列这个源；工具条照旧（主题筛选、添加订阅源都在），徽标报源名、旁边「管理这个订阅源」⋯；暂停的源带「已暂停」', () => {
    const { unmount } = renderPage();
    expect(sourceIds()).toEqual(['a']);
    expect(screen.getByRole('button', { name: /^主题/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加订阅源' })).toBeInTheDocument();
    expect(sourceFilter()).toHaveTextContent('少数派');
    expect(screen.getByRole('button', { name: '管理这个订阅源' })).toHaveAttribute('title', '管理这个订阅源');
    expect(screen.queryByText('已暂停')).not.toBeInTheDocument();
    unmount();

    setStore({ filters: msgFilters(['c'], { time: 'all' }) });
    renderPage();
    expect(screen.getAllByText('已暂停').length).toBeGreaterThan(0);
  });

  it('「管理这个订阅源」⋯：与表格行同一份菜单；重命名走小弹窗；取消订阅直接生效（带撤销），它从筛选里剔掉、回到订阅源表格', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '管理这个订阅源' }));
    expect((await screen.findAllByRole('menuitem')).map(el => el.textContent))
      .toEqual(['标记已看', '移动到…', '暂停更新', '拉取频率', '重命名', '取消订阅']);
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }));
    const input = await screen.findByRole('textbox', { name: '订阅源名称' });
    expect(input).toHaveValue('少数派');
    fireEvent.change(input, { target: { value: ' SSPAI ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.actions.updateFeed).toHaveBeenCalledWith('a', { title: 'SSPAI' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '订阅源名称' })).not.toBeInTheDocument());

    state.actions.unsubscribeFeeds.mockImplementationOnce(() => {
      useInboxStore.setState(s => ({ feeds: s.feeds.filter(f => f.id !== 'a') }));
      return state.undoUnsubscribe;
    });
    fireEvent.click(screen.getByRole('button', { name: '管理这个订阅源' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '取消订阅' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(state.actions.unsubscribeFeeds).toHaveBeenCalledWith(['a']);
    expect(state.toast).toHaveBeenCalledWith('已取消订阅《少数派》', {
      duration: 6000, action: { label: '撤销', onClick: state.undoUnsubscribe },
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: '管理这个订阅源' })).not.toBeInTheDocument());
    expect(screen.getByRole('table', { name: '订阅源' })).toBeInTheDocument();
  });
});

describe('订阅源筛选', () => {
  beforeEach(() => { useInboxStore.setState({ filters: { ...defaultFilters(), time: 'all' } }); });

  const openSourceFilter = () => fireEvent.click(sourceFilter());
  const sourceBox = (name: string) => screen.findByRole('checkbox', { name });
  const groupNames = () => screen.queryAllByRole('group').map(g => g.getAttribute('aria-label'));

  it('全部页：按主题分组列出全部源（未分类最后），放在主题筛选之后', async () => {
    renderPage();
    const buttons = screen.getAllByRole('button').map(b => b.textContent);
    expect(buttons.indexOf('订阅源')).toBeGreaterThan(buttons.indexOf('主题'));
    openSourceFilter();
    await sourceBox('少数派');
    expect(groupNames()).toEqual(['博客', '未分类']);
    expect(within(screen.getByRole('group', { name: '未分类' })).getAllByRole('checkbox').map(el => el.closest('label')!.textContent))
      .toEqual(['阮阮一峰', '停停掉的']);
  });

  it('全部页有主题筛选时只列这些主题下的源；主题页只列本主题的源、不分组', async () => {
    setStore({ filters: { ...defaultFilters(), time: 'all', folderIds: [null] } });
    const { unmount } = renderPage();
    openSourceFilter();
    await sourceBox('阮一峰');
    expect(groupNames()).toEqual(['未分类']);
    expect(screen.queryByRole('checkbox', { name: '少数派' })).not.toBeInTheDocument();
    unmount();

    setStore({ scope: { kind: 'folder', folderId: 'f1' }, filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    openSourceFilter();
    await sourceBox('少数派');
    expect(screen.queryByRole('checkbox', { name: '阮一峰' })).not.toBeInTheDocument();
    expect(screen.getByRole('group')).not.toHaveAttribute('aria-label');
    expect(screen.queryByText('博客', { selector: 'div' })).not.toBeInTheDocument();
  });

  it('多选：徽标 1–2 个报源名，多于 2 个报「多个订阅源」；「清除筛选」清空回订阅源表格', async () => {
    renderPage();
    openSourceFilter();
    fireEvent.click(await sourceBox('少数派'));
    expect(store().filters.feedIds).toEqual(['a']);
    fireEvent.click(await sourceBox('阮一峰'));
    expect(store().filters.feedIds).toEqual(['a', 'b']);
    expect(sourceFilter()).toHaveTextContent('订阅源少数派阮一峰');
    fireEvent.click(await sourceBox('停掉的'));
    expect(sourceFilter()).toHaveTextContent('订阅源多个订阅源');
    fireEvent.click(await sourceBox('阮一峰'));
    expect(store().filters.feedIds).toEqual(['a', 'c']);

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(store().filters.feedIds).toEqual([]);
    expect(screen.getByRole('table', { name: '订阅源' })).toBeInTheDocument();
  });

  it('「重置」与换范围都清掉订阅源筛选', () => {
    setStore({ filters: msgFilters(['a']) });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(store().filters).toEqual(defaultFilters());

    act(() => store().setFilters({ feedIds: ['b'], q: 'x' }));
    act(() => store().setScope({ kind: 'folder', folderId: null }));
    expect(store().filters.feedIds).toEqual([]);
    expect(store().filters.q).toBe('');
  });

  it('不在当前范围里的源自动剔掉（只在算的时候剔，不写回 store）：全剔光就是订阅源表格、没有「重置」', () => {
    setStore({ filters: msgFilters(['gone']) });
    const { unmount } = renderPage();
    expect(screen.getByRole('table', { name: '订阅源' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();
    expect(store().filters.feedIds).toEqual(['gone']);
    unmount();

    // 主题页里筛着别的主题的源：剔掉那个，留下本主题的
    setStore({ scope: { kind: 'folder', folderId: 'f1' }, filters: msgFilters(['b', 'a'], { time: 'all' }) });
    renderPage();
    expect(sourceIds()).toEqual(['a']);
    expect(sourceFilter()).toHaveTextContent('订阅源少数派');
    expect(screen.getByRole('button', { name: '管理这个订阅源' })).toBeInTheDocument();
  });
});

describe('拉取失败 chip', () => {
  const failing = () => setStore({
    feeds: [
      feed('a', '少数派', { folderId: 'f1', failCount: 3, lastError: 'HTTP 403' }),
      feed('b', '阮一峰', { failCount: 2, lastError: 'HTTP 500' }),
    ],
  });

  it('订阅源表格：连续失败 ≥3 次才在源名旁报「拉取失败」（彩点 + 灰字），聚焦看到最近的错误', async () => {
    failing();
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    const chip = within(sourceRow('a')).getByText('拉取失败');
    expect(chip).toHaveClass('text-muted-foreground');
    expect(chip.querySelector('.bg-destructive')).not.toBeNull();
    expect(within(sourceRow('b')).queryByText('拉取失败')).not.toBeInTheDocument();
    act(() => chip.focus());
    expect(await screen.findByText('HTTP 403')).toBeInTheDocument();
  });

  it('只筛一个源：工具条上「管理这个订阅源」旁同一枚 chip', () => {
    failing();
    setStore({ filters: msgFilters(['a']) });
    const { unmount } = renderPage();
    expect(screen.getAllByText('拉取失败')).toHaveLength(2);
    unmount();
    setStore({ filters: msgFilters(['b']) });
    renderPage();
    expect(screen.queryByText('拉取失败')).not.toBeInTheDocument();
  });
});

describe('动态 · 收录 ⌄', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: msgFilters(['a']) }); });

  it('主按钮收录到未归类：不开正文，toast 带撤销，撤销删资料并还原条目状态', async () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    expect(state.saveWithOrigin).toHaveBeenCalledWith('today');
    expect(state.loadBooks).toHaveBeenCalled();
    expect(handlers.onOpenItem).not.toHaveBeenCalled();

    const [message, options] = state.toast.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe('已收录到「未归类」');
    expect(options.action.label).toBe('撤销');
    options.action.onClick();
    await waitFor(() => expect(state.unsave).toHaveBeenCalledWith('today', 'unseen'));
    expect(state.removeBook).toHaveBeenCalledWith('book-today');
  });

  it('认下的是早先已有的资料：不给撤销', async () => {
    state.saveWithOrigin.mockResolvedValue({ bookId: 'book-old', created: false, prevStatus: 'seen' });
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    expect(state.toast.mock.calls[0]).toEqual(['已收录到「未归类」', undefined]);
  });

  it('期间已放进主题的不撤：报错且不删资料', async () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    state.index = makeIndex([topic('questions/甲.md', '甲', ['book-today'])]);
    (state.toast.mock.calls[0][1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(state.toast.error).toHaveBeenCalled());
    expect(state.removeBook).not.toHaveBeenCalled();
    expect(state.unsave).not.toHaveBeenCalled();
  });

  it('菜单：收录到未归类（默认）/ 收录到主题…；后者先收录再打开放进主题弹窗', async () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录到…' }));
    const defaultItem = await screen.findByRole('menuitem', { name: /收录到未归类/ });
    expect(defaultItem).toHaveTextContent('默认');
    fireEvent.click(screen.getByRole('menuitem', { name: '收录到主题…' }));
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toHaveTextContent('book-today');
    expect(state.saveWithOrigin).toHaveBeenCalledWith('today');
    expect(state.toast).not.toHaveBeenCalled();
    expect(handlers.onOpenItem).not.toHaveBeenCalled();
  });
});

describe('动态 · 收录按钮的样式与显隐', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: msgFilters(['a']) }); });

  const split = (id: string) => within(row(id)).getByRole('button', { name: '收录' }).closest<HTMLElement>('[data-variant]')!;
  const actions = (id: string) => row(id).querySelector<HTMLElement>('[data-row-actions]')!;

  it('未收录：安静款分裂按钮，放在悬停才出的操作区里', () => {
    renderPage();
    const wrapper = split('today');
    expect(wrapper).toHaveAttribute('data-variant', 'quiet');
    expect(actions('today')).toContainElement(wrapper);
    for (const button of within(wrapper).getAllByRole('button')) {
      expect(button).toHaveClass('bg-primary/10', 'text-primary', 'hover:bg-primary/15', 'h-7', 'text-xs');
      expect(button).not.toHaveClass('bg-primary');
    }
    expect(within(wrapper).getByRole('button', { name: '收录到…' })).toHaveClass('border-l-primary/20');
  });

  it('正在收录期间操作区常显', async () => {
    let resolve!: (value: unknown) => void;
    state.saveWithOrigin.mockImplementation(() => new Promise(r => { resolve = r; }));
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录' }));
    expect(within(row('today')).getByRole('button', { name: '收录中…' })).toBeInTheDocument();
    expect(actions('today')).toHaveClass('opacity-100');
    expect(actions('today')).not.toHaveClass('opacity-0');
    resolve({ bookId: 'book-today', created: true, prevStatus: 'unseen' });
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
  });

  it('已收录：不给收录按钮；「已收录到」在 meta 行常驻，不带悬停显隐', () => {
    useInboxStore.setState({ items: [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })] });
    renderPage();
    const tag = within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag.closest('.opacity-0')).toBeNull();
    expect(row('s').querySelector('[data-variant]')).toBeNull();
  });
});

describe('动态 · 已收录到「X」', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: msgFilters(['a']) }); });

  it('按归属实时显示：未归类 / 单个主题（前 10 字）/ 多个主题；点了开整屏阅读', () => {
    useInboxStore.setState({ items: [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })] });
    const { rerender } = renderPage();
    const tag = () => within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag()).toHaveTextContent('已收录到「未归类」');

    state.index = makeIndex([topic('questions/长.md', '一二三四五六七八九十十一', ['b1'])]);
    rerender(<InboxPage view="list" {...handlers} />);
    expect(tag()).toHaveTextContent('已收录到「一二三四五六七八九十…」');

    state.index = makeIndex([
      topic('questions/长.md', '一二三四五六七八九十十一', ['b1']),
      topic('questions/短.md', '短主题', ['b1']),
    ]);
    rerender(<InboxPage view="list" {...handlers} />);
    expect(tag()).toHaveTextContent('已收录到「一二三四五六七八九十…」 等 2 个主题');

    fireEvent.click(tag());
    expect(handlers.onOpenBook).toHaveBeenCalledWith('b1');
    expect(handlers.onOpenItem).not.toHaveBeenCalled();
  });
});

describe('订阅源表格 · 勾选与浮条', () => {
  beforeEach(() => { useInboxStore.setState({ filters: { ...defaultFilters(), time: 'all' } }); });

  const rowBox = (id: string) => within(sourceRow(id)).getByRole('checkbox', { name: /^选择/ });
  const headBox = () => screen.getByRole('checkbox', { name: '全选' });
  const bar = () => screen.queryByRole('toolbar', { name: '批量操作' });

  it('勾选框常显；Shift+点击按可见顺序连选一段；浮条报「已选 N 个订阅源」', () => {
    renderPage();
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
    expect(bar()).not.toBeInTheDocument();
    fireEvent.click(rowBox('a'));
    expect(rowBox('a')).toHaveAttribute('aria-checked', 'true');
    expect(bar()).toHaveTextContent('已选 1 个订阅源');

    fireEvent.click(rowBox('c'), { shiftKey: true });
    expect(['a', 'b', 'c'].map(id => rowBox(id).getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);
    expect(bar()).toHaveTextContent('已选 3 个订阅源');

    fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
    expect(bar()).not.toBeInTheDocument();
  });

  it('表头勾选框：部分选中显示横杠，点了全选当前可见行；再点全不选', () => {
    renderPage();
    fireEvent.click(rowBox('b'));
    expect(headBox()).toHaveAttribute('data-indeterminate');
    fireEvent.click(headBox());
    expect(bar()).toHaveTextContent('已选 3 个订阅源');
    expect(headBox()).toHaveAttribute('aria-checked', 'true');
    expect(headBox()).not.toHaveAttribute('data-indeterminate');
    fireEvent.click(headBox());
    expect(bar()).not.toBeInTheDocument();
  });

  it('展开出来的消息行没有勾选框', () => {
    renderPage();
    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '展开这段时间的全部消息' }));
    const child = document.querySelector<HTMLElement>('[data-feed-item="today2"]')!;
    expect(within(child).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('改筛选、换范围都清掉选择', () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '少' } });
    expect(bar()).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '' } });
    fireEvent.click(rowBox('b'));
    act(() => store().setScope({ kind: 'folder', folderId: null }));
    expect(bar()).not.toBeInTheDocument();
  });

  it('浮条「标记已看」：这些源的全部未看（不看时间筛选），做完清掉选择', async () => {
    renderPage();
    fireEvent.click(headBox());
    fireEvent.click(within(bar()!).getByRole('button', { name: '标记已看' }));
    await waitFor(() => expect(state.actions.markFeedsSeen).toHaveBeenCalledWith(['a', 'b', 'c']));
    expect(bar()).not.toBeInTheDocument();
  });

  it('浮条「暂停更新」；选的全都已暂停时换成「恢复更新」', async () => {
    renderPage();
    fireEvent.click(rowBox('c'));
    expect(within(bar()!).getByRole('button', { name: '恢复更新' })).toBeInTheDocument();
    fireEvent.click(rowBox('a'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '暂停更新' }));
    await waitFor(() => expect(state.actions.setFeedsEnabled).toHaveBeenCalledWith(['a', 'c'], false));
  });

  it('浮条「移动到…」：主题选择器，选了就把选中的源一起移过去', async () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    fireEvent.click(rowBox('b'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '移动到…' }));
    // 两个源不在同一个主题：谁都不打勾
    expect(screen.getByRole('option', { name: '博客' })).toHaveAttribute('data-checked', 'false');
    fireEvent.click(screen.getByRole('option', { name: '未分类' }));
    await waitFor(() => expect(state.actions.setFeedsFolder).toHaveBeenCalledWith(['a', 'b'], null));
    expect(bar()).not.toBeInTheDocument();
  });

  it('浮条「取消订阅」：不弹确认，直接取消、toast 带撤销，并清掉选择', async () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    fireEvent.click(rowBox('b'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '取消订阅' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(state.actions.unsubscribeFeeds).toHaveBeenCalledWith(['a', 'b']);
    expect(state.toast).toHaveBeenCalledWith('已取消订阅 2 个订阅源', {
      duration: 6000, action: { label: '撤销', onClick: state.undoUnsubscribe },
    });
    expect(state.actions.deleteFeeds).not.toHaveBeenCalled();
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });
});

describe('订阅源表格 · 行 ⋯ 与所在主题', () => {
  beforeEach(() => { useInboxStore.setState({ filters: { ...defaultFilters(), time: 'all' } }); });

  const openMenu = async (title: string, id: string) => {
    fireEvent.click(within(sourceRow(id)).getByRole('button', { name: `更多操作：${title}` }));
    return screen.findAllByRole('menuitem');
  };
  const menuNames = (items: HTMLElement[]) => items.map(item => item.textContent);

  it('菜单项：有未看才有「标记已看」；暂停的源是「恢复更新」', async () => {
    renderPage();
    expect(menuNames(await openMenu('少数派', 'a'))).toEqual(['标记已看', '移动到…', '暂停更新', '拉取频率', '重命名', '取消订阅']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(menuNames(await openMenu('停掉的', 'c'))).toEqual(['移动到…', '恢复更新', '拉取频率', '重命名', '取消订阅']);
  });

  it('标记已看 / 恢复更新走同一套批量动作', async () => {
    renderPage();
    await openMenu('少数派', 'a');
    fireEvent.click(screen.getByRole('menuitem', { name: '标记已看' }));
    await waitFor(() => expect(state.actions.markFeedsSeen).toHaveBeenCalledWith(['a']));
    await openMenu('停掉的', 'c');
    fireEvent.click(screen.getByRole('menuitem', { name: '恢复更新' }));
    await waitFor(() => expect(state.actions.setFeedsEnabled).toHaveBeenCalledWith(['c'], true));
  });

  it('拉取频率：子菜单四档，当前档打勾，选了落库', async () => {
    renderPage();
    await openMenu('少数派', 'a');
    fireEvent.click(screen.getByRole('menuitem', { name: '拉取频率' }));
    const options = await screen.findAllByRole('menuitemradio');
    expect(options.map(o => o.textContent)).toEqual(['15 分钟', '1 小时', '6 小时', '1 天']);
    expect(screen.getByRole('menuitemradio', { name: '1 小时' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: '6 小时' }));
    await waitFor(() => expect(state.actions.updateFeed).toHaveBeenCalledWith('a', { intervalMin: 360 }));
  });

  it('移动到…：菜单关掉后弹出主题选择器，选了就移', async () => {
    renderPage();
    await openMenu('少数派', 'a');
    fireEvent.click(screen.getByRole('menuitem', { name: '移动到…' }));
    const input = await screen.findByRole('textbox', { name: '搜索或新建主题' });
    expect(screen.getByRole('option', { name: '博客' })).toHaveAttribute('data-checked', 'true');
    fireEvent.change(input, { target: { value: '未分类' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(state.actions.setFeedsFolder).toHaveBeenCalledWith(['a'], null));
  });

  it('重命名：源名就地换成输入框，回车落库（trim 后为空不改）', async () => {
    renderPage();
    await openMenu('少数派', 'a');
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }));
    const input = await within(sourceRow('a')).findByRole('textbox', { name: '订阅源名称：少数派' });
    fireEvent.change(input, { target: { value: '  SSPAI ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.actions.updateFeed).toHaveBeenCalledWith('a', { title: 'SSPAI' });
    await waitFor(() => expect(within(sourceRow('a')).queryByRole('textbox')).not.toBeInTheDocument());
  });

  it('取消订阅（单个）：不弹确认，直接取消这一个，toast 带撤销', async () => {
    renderPage();
    await openMenu('少数派', 'a');
    fireEvent.click(screen.getByRole('menuitem', { name: '取消订阅' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(state.actions.unsubscribeFeeds).toHaveBeenCalledWith(['a']);
    expect(state.toast).toHaveBeenCalledWith('已取消订阅《少数派》', {
      duration: 6000, action: { label: '撤销', onClick: state.undoUnsubscribe },
    });
    expect(state.actions.deleteFeed).not.toHaveBeenCalled();
  });

  it('所在主题 chip（只在全部页）：点开选择器，新建主题并移入', async () => {
    renderPage();
    fireEvent.click(within(sourceRow('b')).getByRole('button', { name: '所在主题：未分类，点击切换' }));
    const input = await screen.findByRole('textbox', { name: '搜索或新建主题' });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: '科技' } });
    fireEvent.click(screen.getByRole('option', { name: '新建主题「科技」' }));
    await waitFor(() => expect(state.actions.setFeedsFolder).toHaveBeenCalledWith(['b'], 'new-科技'));
    expect(state.actions.createFolder).toHaveBeenCalledWith('科技');
    expect(state.toast).toHaveBeenCalledWith('已新建主题「科技」，并把订阅源移了进去', expect.anything());
  });
});

describe('添加订阅源落到哪个主题', () => {
  it('主题页里添加 → 带上这个主题；全部页 / 未分类页 → 未分类', () => {
    setStore({ scope: { kind: 'folder', folderId: 'f1' } });
    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addFolderId).toBe('f1');
    unmount();

    setStore({ scope: { kind: 'folder', folderId: null } });
    const second = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addFolderId).toBeNull();
    second.unmount();

    setStore({ scope: { kind: 'all' } });
    const third = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addFolderId).toBeNull();
    third.unmount();

    // 消息模式也有
    setStore({ scope: { kind: 'folder', folderId: 'f1' }, filters: msgFilters(['a']) });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addFolderId).toBe('f1');
  });
});
