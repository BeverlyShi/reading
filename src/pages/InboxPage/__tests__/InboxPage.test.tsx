/**
 * InboxPage.test.tsx — 订阅页：页头面包屑按视图（每日速递 / 全部条目 / 管理源；分类只有条目，视图由侧栏切换，宽度、换视图清勾选、管理订阅点源名回动态）、
 * 动态（一行一条混排、未看 / 已看样式与摘要、meta 行、搜索 / 状态 / 订阅源筛选、空态、正文翻篇范围、「当前全部已看」及撤销、
 * 悬停操作区与收录菜单开着常显、已看 / 未看切换（已收录的没有）、取消订阅这条的源、单源页「‹ 源名」与返回、勾选框显隐与 Shift 连选、消息浮条标记已看 / 收录 / 删除及撤销、
 * 「收录 ⌄」两条路径与撤销、已收录到「X」随归属变化）、订阅源筛选（选项范围与分组、多选、徽标、清除 / 重置 / 换范围清空、失效的源剔掉）；
 * 管理订阅（列出范围内全部源、不受动态筛选影响、列与最近更新 / 状态说法、排序、空态、点源名回动态只看它；工具条搜索源名 / 主题 /
 * 状态 / 重置；拉取失败的重试三态；勾选与浮条移动 / 暂停 / 取消订阅、主题选择器里改名；行 ⋯ 菜单、所在主题 chip）、
 * 管理源页头「‹ 管理源」与 Esc / ⌘[ 返回、「添加订阅源」开面板；失效范围退回全部；动态分批渲染（首批、滚到底追加、换筛选重置、从正文返回恢复、
 * 「当前全部已看」够得着没画出来的）与「返回顶部」。批量动作本身（乐观更新与撤销）在 tests/feed/feedBulkActions.test.ts。
 *
 * 真渲染 InboxPage / 列表与表格 / 工具条 / 收录控件；inboxStore 换成一份同形的小 zustand store（范围与筛选的写法照真 store），
 * 放进主题弹窗、添加订阅源面板与正文两档打桩。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { defaultFilters, defaultManageFilters } from '@/services/feed/feedTable';
import { useInboxStore } from '@/stores/inboxStore';
import { useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { InboxPage } from '../index';
import { PAGE_SIZE, resetStreamListMemory } from '../FeedStreamList';

const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  saveWithOrigin: vi.fn(),
  retryFeed: vi.fn(async (_id: string): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
  unsave: vi.fn(async () => {}),
  refreshNow: vi.fn(async () => {}),
  loadBooks: vi.fn(async () => {}),
  removeBook: vi.fn(async (_id: string) => {}),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  addOpened: false,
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
    renameFolder: vi.fn(async () => {}),
  },
  undoUnsubscribe: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/inboxStore', async () => {
  const { create } = await import('zustand');
  const { defaultFilters: defaults, defaultManageFilters: manageDefaults } = await import('@/services/feed/feedTable');
  type Filters = ReturnType<typeof defaults>;
  type ManageFilters = ReturnType<typeof manageDefaults>;
  type Store = {
    feeds: Feed[]; folders: FeedFolder[]; items: FeedItem[]; loading: boolean;
    scope: { kind: 'all' } | { kind: 'folder'; folderId: string | null };
    feedView: 'digest' | 'stream' | 'manage';
    filters: Filters; manageFilters: ManageFilters; manageSort: { key: 'time' | 'name'; dir: 'asc' | 'desc' };
    setScope: (scope: Store['scope']) => void; setFilters: (patch: Partial<Filters>) => void;
    resetFilters: () => void; setManageFilters: (patch: Partial<ManageFilters>) => void;
    resetManageFilters: () => void; setManageSort: (sort: Store['manageSort']) => void;
  } & Record<string, unknown>;
  const useInboxStore = create<Store>((set, get) => ({
    feeds: [], folders: [], items: [], loading: false,
    scope: { kind: 'all' }, feedView: 'stream', filters: defaults(),
    manageFilters: manageDefaults(), manageSort: { key: 'time', dir: 'desc' },
    setFeedView: (feedView: 'digest' | 'stream' | 'manage', patch?: Partial<Filters>) =>
      set(patch ? { feedView, filters: { ...get().filters, ...patch } } : { feedView }),
    setScope: scope => set({
      scope,
      filters: { ...get().filters, q: '', folderIds: [], feedIds: [] },
      manageFilters: { ...get().manageFilters, q: '', folderIds: [] },
    }),
    setFilters: patch => set({ filters: { ...get().filters, ...patch } }),
    resetFilters: () => set({ filters: defaults() }),
    setManageFilters: patch => set({ manageFilters: { ...get().manageFilters, ...patch } }),
    resetManageFilters: () => set({ manageFilters: manageDefaults() }),
    setManageSort: manageSort => set({ manageSort }),
    retryFeed: state.retryFeed,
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
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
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
vi.mock('../AddSourcePanel', () => ({
  AddSourcePanel: ({ open }: { open: boolean }) => {
    if (open) state.addOpened = true;
    return open ? <div role="dialog" aria-label="添加订阅源面板" /> : null;
  },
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
  onOpenItem: vi.fn(), onImportUrl: vi.fn(), onOpenInbox: vi.fn(), onOpenBook: vi.fn(), onOpenSavedBook: vi.fn(), onOpenPage: vi.fn(),
};
const renderPage = () => render(<InboxPage view="list" {...handlers} />);
/** 动态列表里的一条 */
const row = (id: string) => document.querySelector<HTMLElement>(`[data-feed-item="${id}"]`)!;
/** 管理订阅表格里一个订阅源的行 */
const sourceRow = (id: string) => document.querySelector<HTMLElement>(`[data-feed-row="${id}"]`)!;
const sourceIds = () => [...document.querySelectorAll<HTMLElement>('[data-feed-row]')].map(el => el.dataset.feedRow);
const store = () => useInboxStore.getState();
/** 动态里筛了订阅源的筛选 */
const msgFilters = (feedIds: string[], patch: Partial<ReturnType<typeof defaultFilters>> = {}) =>
  ({ ...defaultFilters(), feedIds, ...patch });
/** 动态工具条上的「来源」筛选按钮 */
const sourceFilter = () => screen.getByRole('button', { name: /^来源/ });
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
    // 多数用例测管理订阅；动态的用例各自换成 stream
    feedView: 'manage',
    filters: defaultFilters(),
    manageFilters: defaultManageFilters(),
    manageSort: { key: 'time', dir: 'desc' },
    loading: false,
  });
  state.index = makeIndex([]);
  state.addOpened = false;
  state.saveWithOrigin.mockImplementation(async (id: string) => ({ bookId: `book-${id}`, created: true, prevStatus: 'unseen' }));
});
afterEach(() => { vi.useRealTimers(); });

describe('管理订阅 · 表格', () => {
  it('管理源：页头「‹ 管理源」+ 刷新 + 一个「添加订阅源」（没有「发现更多源」）；列；列出全部源（没有消息的也在），不报任何计数', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('管理源');
    expect(screen.queryByRole('button', { name: '发现更多源' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(state.refreshNow).toHaveBeenCalled();
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(
      ['', '订阅源', '所在分类', '最近更新', '状态', ''],
    );
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);

    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(screen.getByRole('dialog', { name: '添加订阅源面板' })).toBeInTheDocument();
  });

  it('行：头像 + 名字 + 未看小蓝点、所在主题 chip、最近更新（相对时间，悬停看日期；没有消息「还没有消息」；≥30 天灰）、状态', () => {
    setStore({ items: [...store().items, item('c-old', 'c', at(7, 1, 8, 0))] });
    renderPage();
    const a = within(sourceRow('a'));
    expect(a.getByRole('button', { name: '少数派' })).toHaveAttribute('title', '在动态里只看这个源');
    expect(a.getByRole('img', { name: '少数派有未看内容' })).toHaveClass('bg-primary');
    expect(within(sourceRow('b')).queryByRole('img', { name: /有未看内容/ })).not.toBeInTheDocument();
    expect(a.getByRole('button', { name: '所在分类：博客，点击切换' })).toBeInTheDocument();
    expect(within(sourceRow('b')).getByRole('button', { name: '所在分类：未分类，点击切换' })).toBeInTheDocument();
    // ignored 的那条（10:00）不算
    expect(a.getByText('5 小时前')).toHaveAttribute('title', '最近一条发布于 9月13日');
    expect(a.getByText('5 小时前')).not.toHaveAttribute('data-stale');
    expect(within(sourceRow('b')).getByText('15 小时前')).toBeInTheDocument();
    expect(within(sourceRow('c')).getByText('1 个月前')).toHaveAttribute('data-stale', 'true');
    expect(a.getByText('正常')).toBeInTheDocument();
    expect(within(sourceRow('c')).getByText('已暂停')).toBeInTheDocument();

    setStore({ items: store().items.filter(i => i.feedId !== 'c') });
    expect(within(sourceRow('c')).getByText('还没有消息')).not.toHaveAttribute('title');
  });

  it('不受动态筛选影响：动态筛着「未看」+ 只看少数派，管理订阅照样列全部源', () => {
    setStore({ filters: msgFilters(['a'], { status: 'unseen', q: '标题' }) });
    renderPage();
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
    expect(screen.queryByRole('button', { name: /^时间/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();
  });

  it('分类范围只有条目：feedView 存着管理源也出条目列表', () => {
    setStore({ scope: { kind: 'folder', folderId: 'f1' } });
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('订阅');
    expect(screen.queryByRole('table', { name: '订阅源' })).not.toBeInTheDocument();
    expect(itemIds()).toEqual(['today', 'today2']);
  });

  it('全部条目没有面包屑：只给读屏一个「订阅」标题，筛哪个分类都不变；只筛一个源时才出「‹ 源名」', () => {
    setStore({ feedView: 'stream', filters: msgFilters(['c', 'b'], { time: 'all' }) });
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('订阅');
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('sr-only');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    setStore({ filters: msgFilters([], { time: 'all' }) });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('订阅');
    setStore({ filters: msgFilters(['a'], { time: 'all' }) });
    expect(screen.getAllByRole('heading', { level: 1 }).map(h => h.textContent)).toEqual(['订阅', '少数派']);
  });

  it('点源名 = 回动态、订阅源筛选只留它、时间放到「全部」，范围不变，进这个源的单源页', () => {
    setStore({ filters: msgFilters(['b'], { status: 'unseen' }) });
    renderPage();
    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '少数派' }));
    expect(store().feedView).toBe('stream');
    expect(store().filters).toMatchObject({ feedIds: ['a'], time: 'all' });
    expect(store().scope).toEqual({ kind: 'all' });
    expect(screen.getByRole('heading', { name: '少数派' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回订阅' })).toBeInTheDocument();
  });

  it('排序：默认最近更新降序；点表头升序（没有消息的垫底）；点「订阅源」按名字，再点换方向', () => {
    renderPage();
    const timeHeader = screen.getByRole('columnheader', { name: /最近更新/ });
    expect(timeHeader).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(within(timeHeader).getByRole('button'));
    expect(store().manageSort).toEqual({ key: 'time', dir: 'asc' });
    expect(sourceIds()).toEqual(['b', 'a', 'c']);
    const nameHeader = screen.getByRole('columnheader', { name: /订阅源/ });
    fireEvent.click(within(nameHeader).getByRole('button'));
    expect(store().manageSort).toEqual({ key: 'name', dir: 'asc' });
    expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    expect(sourceIds()).toEqual(['b', 'a', 'c']);
    fireEvent.click(within(nameHeader).getByRole('button'));
    expect(sourceIds()).toEqual(['c', 'a', 'b']);
    // 动态的筛选没被动过
    expect(store().filters).toEqual(defaultFilters());
  });

  it('空态：筛光了 →「没有符合条件的订阅源」+「重置筛选」；空分类（只有条目）只说一句', () => {
    const { unmount } = renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: 'zzz' } });
    expect(screen.getByText('没有符合条件的订阅源')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }));
    expect(store().manageFilters).toEqual(defaultManageFilters());
    unmount();

    setStore({
      folders: [...store().folders, { id: 'f2', name: '空的', sortOrder: 1, createdAt: 0 }],
      scope: { kind: 'folder', folderId: 'f2' },
    });
    renderPage();
    expect(screen.getByText('这里还没有消息')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重置筛选' })).not.toBeInTheDocument();
  });
});

describe('管理订阅 · 工具条', () => {
  it('只有搜索 / 主题（概览）/ 状态 / 重置 + 添加订阅源；没有时间与订阅源筛选', () => {
    renderPage();
    expect(screen.getByRole('textbox', { name: '搜索' })).toHaveAttribute('placeholder', '搜索订阅源');
    expect(screen.getByRole('button', { name: /^分类/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^状态/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^时间/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^订阅源/ }).every(b => b.closest('[role="table"]'))).toBe(true);
  });

  it('搜索只认源名（大小写不敏感），不搜消息标题；非默认时出「重置」', () => {
    renderPage();
    const search = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(search, { target: { value: '阮' } });
    expect(sourceIds()).toEqual(['b']);
    expect(store().manageFilters.q).toBe('阮');
    expect(store().filters.q).toBe('');
    fireEvent.change(search, { target: { value: '标题today' } });
    expect(sourceIds()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(store().manageFilters).toEqual(defaultManageFilters());
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
  });

  it('主题多选（概览）：勾「未分类」只看没归进主题的源，徽标显示', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^分类/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '未分类' }));
    expect(store().manageFilters.folderIds).toEqual([null]);
    expect(sourceIds()).toEqual(['b', 'c']);
    expect(screen.getByRole('button', { name: /^分类/ })).toHaveTextContent('未分类');
  });

  it('状态：正常 / 已暂停 / 拉取失败单选，再点同一个取消', async () => {
    setStore({ feeds: [...store().feeds, feed('d', '挂掉的', { failCount: 3, lastError: 'HTTP 404' })] });
    renderPage();
    const open = () => fireEvent.click(screen.getByRole('button', { name: /^状态/ }));
    open();
    for (const name of ['正常', '已暂停', '拉取失败']) expect(await screen.findByRole('checkbox', { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '已暂停' }));
    expect(store().manageFilters.health).toBe('paused');
    expect(sourceIds()).toEqual(['c']);
    expect(screen.getByRole('button', { name: /^状态/ })).toHaveTextContent('已暂停');

    open();
    fireEvent.click(await screen.findByRole('checkbox', { name: '拉取失败' }));
    expect(sourceIds()).toEqual(['d']);
    open();
    fireEvent.click(await screen.findByRole('checkbox', { name: '拉取失败' }));
    expect(store().manageFilters.health).toBeNull();
    expect(sourceIds()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('管理订阅 · 状态与重试', () => {
  beforeEach(() => {
    useInboxStore.setState({
      feeds: [
        feed('a', '少数派', { folderId: 'f1', failCount: 3, lastError: 'HTTP 403' }),
        feed('b', '阮一峰', { failCount: 2, lastError: 'HTTP 500' }),
        feed('c', '停掉的', { enabled: false, failCount: 5, lastError: 'HTTP 410' }),
      ],
    });
  });
  afterEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });

  const retryButton = (title: string) => screen.queryByRole('button', { name: `重试拉取：${title}` });
  /** retryFeed 的结果由用例手动放行 */
  const deferRetry = () => {
    let resolve!: (result: { ok: boolean; error?: string }) => void;
    state.retryFeed.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    return (result: { ok: boolean; error?: string }) => resolve(result);
  };

  it('连续失败 ≥3 次才报「拉取失败」（彩点 + 灰字，悬停看原因）并带重试；暂停优先于失败；偶发失败仍是「正常」', () => {
    renderPage();
    const failing = within(sourceRow('a')).getByText('拉取失败');
    expect(failing).toHaveClass('text-muted-foreground');
    expect(failing).toHaveAttribute('title', 'HTTP 403');
    expect(failing.querySelector('.bg-destructive')).not.toBeNull();
    expect(retryButton('少数派')).toBeInTheDocument();
    expect(within(sourceRow('b')).getByText('正常')).toBeInTheDocument();
    expect(within(sourceRow('c')).getByText('已暂停')).toBeInTheDocument();
    expect(retryButton('停掉的')).not.toBeInTheDocument();
  });

  it('重试成功：正在重试…（不能重复点）→「重试成功」+ toast → 约 3 秒后回「正常」', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const finish = deferRetry();
    renderPage();
    fireEvent.click(retryButton('少数派')!);
    expect(state.retryFeed).toHaveBeenCalledWith('a');
    expect(within(sourceRow('a')).getByText('正在重试…')).toBeInTheDocument();
    expect(retryButton('少数派')).not.toBeInTheDocument();

    await act(async () => {
      useInboxStore.setState(s => ({ feeds: s.feeds.map(f => (f.id === 'a' ? { ...f, failCount: 0, lastError: null } : f)) }));
      finish({ ok: true });
    });
    expect(within(sourceRow('a')).getByText('重试成功')).toBeInTheDocument();
    expect(state.toast).toHaveBeenCalledWith('《少数派》重试成功，已拉到最新消息');

    act(() => { vi.advanceTimersByTime(3000); });
    expect(within(sourceRow('a')).getByText('正常')).toBeInTheDocument();
    expect(within(sourceRow('a')).queryByText('重试成功')).not.toBeInTheDocument();
  });

  it('重试失败：「重试失败」，重试图标留着可再点，悬停看新的原因，toast 带原因', async () => {
    const finish = deferRetry();
    renderPage();
    fireEvent.click(retryButton('少数派')!);
    await act(async () => {
      useInboxStore.setState(s => ({ feeds: s.feeds.map(f => (f.id === 'a' ? { ...f, failCount: 4, lastError: 'HTTP 502' } : f)) }));
      finish({ ok: false, error: 'HTTP 502' });
    });
    const label = within(sourceRow('a')).getByText('重试失败');
    expect(label).toHaveAttribute('title', 'HTTP 502');
    expect(state.toast.error).toHaveBeenCalledWith('《少数派》重试失败：HTTP 502');
    expect(retryButton('少数派')).toBeInTheDocument();

    fireEvent.click(retryButton('少数派')!);
    expect(state.retryFeed).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(within(sourceRow('a')).getByText('重试成功')).toBeInTheDocument());
  });
});

describe('订阅页 · 其他', () => {
  it('没有任何订阅源：「还没有订阅源」+「添加订阅源」开面板', () => {
    setStore({ feeds: [], items: [] });
    renderPage();
    expect(screen.getByText('还没有订阅源。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addOpened).toBe(true);
    expect(screen.getByRole('dialog', { name: '添加订阅源面板' })).toBeInTheDocument();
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
});

describe('条目 · 页头与视图', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream' }); });

  it('全部条目没有面包屑，工具条就是第一行：右边「当前全部已看」「管理订阅源」+ 仅图标的刷新；条目与管理源都整宽贴左；工具条没有分类筛选和添加订阅源；不报任何计数', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('sr-only');
    const refresh = screen.getByRole('button', { name: '刷新' });
    expect(refresh).toHaveAttribute('title', '刷新');
    expect(refresh).toHaveTextContent('');
    fireEvent.click(refresh);
    expect(state.refreshNow).toHaveBeenCalled();

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    const streamBox = refresh.closest('.px-6');
    expect(streamBox).toContainElement(screen.getByRole('button', { name: '当前全部已看' }));
    expect(streamBox).not.toHaveClass('mx-auto');
    expect(streamBox!.className).not.toMatch(/max-w-/);

    expect(screen.getByRole('textbox', { name: '搜索' })).toHaveAttribute('placeholder', '搜索标题、摘要或订阅源…');
    expect(screen.queryByRole('button', { name: /^分类/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '添加订阅源' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '当前全部已看' })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);

    fireEvent.click(screen.getByRole('button', { name: '管理订阅源' }));
    expect(store().feedView).toBe('manage');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('管理源');
    expect(screen.getByRole('table', { name: '订阅源' })).toBeInTheDocument();
    // 页头 ‹ 回全部条目
    fireEvent.click(screen.getByRole('button', { name: '返回订阅' }));
    expect(store().feedView).toBe('stream');
    setStore({ feedView: 'manage' });
    const manageBox = screen.getByRole('button', { name: '刷新' }).closest('.px-6');
    expect(manageBox).toContainElement(screen.getByRole('table', { name: '订阅源' }));
    expect(manageBox).not.toHaveClass('mx-auto');
    expect(manageBox!.className).not.toMatch(/max-w-/);
  });

  it('换视图清掉勾选', () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('checkbox', { name: '选择标题today' }));
    expect(screen.getByRole('toolbar', { name: '批量操作' })).toBeInTheDocument();
    setStore({ feedView: 'manage' });
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();
    setStore({ feedView: 'stream' });
    expect(within(row('today')).getByRole('checkbox', { name: '选择标题today' })).toHaveAttribute('aria-checked', 'false');
  });

  it('管理订阅里点源名 = 回动态只看这个源（时间放到全部）', () => {
    setStore({ feedView: 'manage' });
    renderPage();
    fireEvent.click(within(sourceRow('b')).getByRole('button', { name: '阮一峰' }));
    expect(store().feedView).toBe('stream');
    expect(store().filters.feedIds).toEqual(['b']);
    expect(itemIds()).toEqual(['yesterday', 'old']);
  });
});

describe('动态 · 列表', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream' }); });

  const title = (id: string) => within(row(id)).getByRole('button', { name: `标题${id}` });

  it('一行一条、新 → 旧，多个源混排；ignored 不出现；默认看全部时间', () => {
    const { unmount } = renderPage();
    expect(itemIds()).toEqual(['today', 'today2', 'yesterday', 'old']);
    expect(screen.getByRole('button', { name: /^时间/ })).toHaveTextContent('全部时间');
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();
    unmount();
    setStore({ filters: { ...defaultFilters(), time: 'today' } });
    renderPage();
    expect(itemIds()).toEqual(['today', 'today2']);
  });

  it('已看 / 未看只靠左列蓝点区分（字重颜色不变）；标题 / 摘要两行封顶、来源行一行截断；有摘要才出摘要', () => {
    setStore({
      items: [
        item('today', 'a', at(8, 13, 9, 5), { status: 'unseen', summary: '一段摘要' }),
        item('today2', 'a', at(8, 13, 8, 0)),
      ],
    });
    renderPage();
    const gutter = (id: string) => row(id).querySelector<HTMLElement>('[data-row-gutter]')!;
    // 蓝点在左侧固定列里（和勾选框同一列），已看这列只剩勾选框
    expect(gutter('today')).toHaveClass('w-[22px]', 'h-5', 'shrink-0');
    expect(gutter('today')).toContainElement(within(row('today')).getByRole('img', { name: '未看' }));
    expect(within(row('today2')).queryByRole('img', { name: '未看' })).not.toBeInTheDocument();
    for (const id of ['today', 'today2']) {
      expect(title(id)).toHaveClass('text-ui', 'leading-5', 'font-semibold', 'text-foreground');
      expect(title(id)).not.toHaveClass('text-muted-foreground', 'font-medium');
      expect(title(id).firstElementChild).toHaveClass('line-clamp-2');
      // 标题行始终让出右上角操作组的宽度
      expect(title(id).parentElement).toHaveClass('pr-[160px]');
      // 来源行一行、放不下截断
      expect(within(row(id)).getByRole('button', { name: '少数派' }).parentElement).toHaveClass('whitespace-nowrap', 'overflow-hidden');
    }
    const summary = within(row('today')).getByText('一段摘要');
    expect(summary).toHaveClass('line-clamp-2', 'text-muted-foreground');
    expect(summary).not.toHaveClass('text-fg-4');
    expect(row('today2').querySelector('p')).toBeNull();
    // 点一行 = 整页读这一条，留在条目这条线上（不跳去每日速递）
    fireEvent.click(title('today'));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today');
    expect(useFeedTabRequestStore.getState().request).toBeNull();
    expect(store().feedView).toBe('stream');
  });

  it('时间线：按天分段，日期头 = 大号日数字 + 今天 / 昨天 / 月份 + 灰字；左列只报钟点；来源行不报分类、不报时间', () => {
    setStore({ filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    const sections = [...document.querySelectorAll<HTMLElement>('section[data-day]')];
    expect(sections.map(sec => sec.getAttribute('aria-label'))).toEqual(['9月13日', '9月12日', '1月3日']);
    expect(sections.map(sec => [...sec.querySelectorAll<HTMLElement>('[data-feed-item]')].map(el => el.dataset.feedItem)))
      .toEqual([['today', 'today2'], ['yesterday'], ['old']]);
    const header = (i: number) => sections[i].querySelector<HTMLElement>('[data-day-header]')!;
    expect(header(0)).toHaveClass('sticky', 'top-0');
    // 大号日数字 · 读屏日期 · 主标题 · 灰字副标题（有未看的那天后面跟「这天全部已看」）
    expect(header(0)).toHaveTextContent(/^139月13日今天9月 · 周日/);
    expect(header(1)).toHaveTextContent(/^129月12日昨天9月 · 周六/);
    expect(header(2)).toHaveTextContent(/^31月3日1月周六/);
    expect(screen.getByRole('heading', { name: '9月13日' })).toBeInTheDocument();
    // 左列钟点；来源行只有源名，分类和时间都不再出现
    expect(row('today').querySelector('[data-row-time]')).toHaveTextContent('09:05');
    expect(row('old').querySelector('[data-row-time]')).toHaveTextContent('08:00');
    expect(within(row('today')).getByRole('button', { name: '少数派' }).parentElement).toHaveTextContent(/^.?少数派$/);
    expect(row('today')).not.toHaveTextContent('博客');
    expect(row('yesterday')).not.toHaveTextContent('未分类');
    fireEvent.click(within(row('yesterday')).getByRole('button', { name: '阮一峰' }));
    expect(store().filters.feedIds).toEqual(['b']);
    expect(store().feedView).toBe('stream');
    expect(itemIds()).toEqual(['yesterday', 'old']);
  });

  it('日期头「这天全部已看」：只在这天有未看时出现，只标这一天的未看', async () => {
    setStore({
      filters: { ...defaultFilters(), time: 'all' },
      items: [
        item('today', 'a', at(8, 13, 9, 5), { status: 'unseen' }),
        item('today2', 'a', at(8, 13, 8, 0), { status: 'unseen' }),
        item('yesterday', 'b', at(8, 12, 23, 59)),
      ],
    });
    renderPage();
    expect(screen.queryByRole('button', { name: '把 9月12日 的条目全部标为已看' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '把 9月13日 的条目全部标为已看' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today', 'today2'], 'seen'));
  });

  it('外刊一期：封面位 + 「EPUB 外刊整期」，不显示文件大小；点标题照常打开', () => {
    setStore({
      filters: { ...defaultFilters(), time: 'all' },
      items: [
        item('issue', 'a', at(8, 13, 9, 5), {
          title: 'The New Yorker 2026.09.14',
          link: 'https://raw.githubusercontent.com/hehonghui/awesome-english-ebooks/master/02_new_yorker/2026.09.14/new_yorker.2026.09.14.epub',
          summary: 'EPUB · 6.1 MB',
        }),
        item('today2', 'a', at(8, 13, 8, 0), { summary: 'EPUB · 普通文章的摘要照常显示' }),
      ],
    });
    renderPage();
    expect(row('issue')).toHaveTextContent('EPUB外刊整期');
    expect(row('issue')).not.toHaveTextContent('MB');
    expect(row('today2')).toHaveTextContent('普通文章的摘要照常显示');
    fireEvent.click(within(row('issue')).getByRole('button', { name: 'The New Yorker 2026.09.14' }));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('issue');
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

  it('空态：没有筛选 → 只说「这里还没有消息」、不带按钮；筛过 →「没有符合条件的消息」+「重置筛选」', () => {
    setStore({ items: [] });
    const { unmount } = renderPage();
    expect(screen.getByText('这里还没有消息')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重置筛选' })).not.toBeInTheDocument();
    expect(screen.queryByText('今天还没有新消息')).not.toBeInTheDocument();
    unmount();

    setStore({ items: [item('old', 'b', at(8, 10, 8, 0))] });
    renderPage();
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

  it('只标筛选结果里的未看，toast 带撤销（恢复成未看）', async () => {
    setStore({
      items: [...store().items, item('y-unseen', 'b', at(8, 12, 8, 0), { status: 'unseen' })],
      filters: { ...defaultFilters(), time: 'today' },
    });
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
    expect(row('today')).toHaveClass('group', 'relative');
    // 绝对定位在右上角，不占标题那一行的排版
    expect(actions('today')).toHaveClass('absolute', 'top-3', 'right-2');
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

  it('悬停「取消订阅」= 取消订阅这一条的源，toast 带撤销；单条不再有「删除」', () => {
    renderPage();
    expect(within(row('today2')).queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    const unsub = within(row('today2')).getByRole('button', { name: '取消订阅：少数派' });
    expect(unsub).toHaveTextContent('取消订阅');
    fireEvent.click(unsub);
    expect(state.actions.unsubscribeFeeds).toHaveBeenCalledWith(['a']);
    expect(lastToast().message).toBe('已取消订阅《少数派》');
    lastToast().undo!();
    expect(state.undoUnsubscribe).toHaveBeenCalled();
  });

  it('单源页：只看一个源时第一行「‹ 源名」，‹ 与 Esc 都只清来源筛选、回全部更新', () => {
    renderPage();
    expect(screen.queryByRole('button', { name: '返回订阅' })).not.toBeInTheDocument();
    fireEvent.click(within(row('today')).getByRole('button', { name: '少数派' }));
    expect(store().filters.feedIds).toEqual(['a']);
    expect(screen.getByRole('heading', { name: '少数派' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回订阅' }));
    expect(store().filters.feedIds).toEqual([]);
    expect(screen.queryByRole('heading', { name: '少数派' })).not.toBeInTheDocument();

    fireEvent.click(within(row('today')).getByRole('button', { name: '少数派' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(store().filters.feedIds).toEqual([]);
  });

  it('勾选框和蓝点同在左列：平时蓝点、悬停 / 聚焦换勾选框；勾上任何一行后全部常显勾选框、蓝点让位；Shift 连选；浮条', async () => {
    renderPage();
    const wrap = (id: string) => box(id).parentElement!;
    const dotWrap = (id: string) => within(row(id)).getByRole('img', { name: '未看' }).parentElement!;
    expect(wrap('today').parentElement).toHaveAttribute('data-row-gutter');
    expect(dotWrap('today').parentElement).toBe(wrap('today').parentElement);
    expect(wrap('today')).toHaveClass('opacity-0', 'group-hover:opacity-100', 'group-focus-within:opacity-100');
    expect(dotWrap('today')).toHaveClass('group-hover:opacity-0', 'group-focus-within:opacity-0');
    expect(dotWrap('today')).not.toHaveClass('opacity-0');
    expect(bar()).not.toBeInTheDocument();

    fireEvent.click(box('today'));
    for (const id of ['today', 'today2', 'yesterday', 'old']) expect(wrap(id)).not.toHaveClass('opacity-0');
    expect(dotWrap('today')).toHaveClass('opacity-0');
    expect(bar()).toBeInTheDocument();
    expect(bar()).not.toHaveTextContent(/已选|\d/);

    fireEvent.click(box('yesterday'), { shiftKey: true });
    expect(box('today2')).toHaveAttribute('aria-checked', 'true');
    expect(box('old')).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
    expect(wrap('today')).toHaveClass('opacity-0');
    expect(dotWrap('today')).not.toHaveClass('opacity-0');
  });

  it('浮条「删除」：选中的都置 ignored；撤销把各条恢复成删除前的状态；做完清掉选择', async () => {
    renderPage();
    fireEvent.click(box('today'));
    fireEvent.click(box('today2'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(['today', 'today2'], 'ignored'));
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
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
    expect(box('today2')).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(bar()!).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已收录到资料库', expect.anything()));
    expect(state.saveWithOrigin.mock.calls.map(call => call[0])).toEqual(['today', 'today2']);
    expect(state.loadBooks).toHaveBeenCalled();
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());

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

describe('动态 · 订阅源筛选', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: { ...defaultFilters(), time: 'all' } }); });

  const openSourceFilter = () => fireEvent.click(sourceFilter());
  const sourceBox = (name: string) => screen.findByRole('checkbox', { name });
  const groupNames = () => screen.queryAllByRole('group').map(g => g.getAttribute('aria-label'));

  it('全部条目：分类 → 源两级（未分类最后），分类收着；勾分类 = 全选它的源，选了一部分是半选；展开看源', async () => {
    renderPage();
    openSourceFilter();
    await sourceBox('博客');
    expect(groupNames()).toEqual(['博客', '未分类']);
    expect(screen.queryByRole('checkbox', { name: '少数派' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开「未分类」' }));
    expect(within(screen.getByRole('group', { name: '未分类' })).getAllByRole('checkbox').map(el => el.closest('label')!.textContent))
      .toEqual(['未分类', '阮阮一峰', '停停掉的']);
    fireEvent.click(await sourceBox('阮一峰'));
    expect(store().filters.feedIds).toEqual(['b']);
    expect(await sourceBox('未分类')).toHaveAttribute('data-indeterminate');

    fireEvent.click(await sourceBox('未分类'));
    expect(store().filters.feedIds).toEqual(['b', 'c']);
    expect(sourceFilter()).toHaveTextContent('来源未分类');
    fireEvent.click(await sourceBox('未分类'));
    expect(store().filters.feedIds).toEqual([]);

    fireEvent.click(await sourceBox('博客'));
    expect(store().filters.feedIds).toEqual(['a']);
    expect(itemIds()).toEqual(['today', 'today2']);
  });

  it('有未看的源：按钮右上角一颗红点，下拉里它的分类和它自己后面也各一颗；勾选框的名字不带红点', async () => {
    renderPage();
    expect(within(sourceFilter()).getByRole('img', { name: '有未看' })).toBeInTheDocument();
    openSourceFilter();
    await sourceBox('博客');
    expect(screen.getByRole('img', { name: '博客有未看' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '未分类有未看' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开「博客」' }));
    expect(await sourceBox('少数派')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '少数派有未看' })).toBeInTheDocument();
  });

  it('主题页只列本主题的源、不分组', async () => {
    setStore({ scope: { kind: 'folder', folderId: 'f1' }, filters: { ...defaultFilters(), time: 'all' } });
    renderPage();
    openSourceFilter();
    await sourceBox('少数派');
    expect(screen.queryByRole('checkbox', { name: '阮一峰' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '博客' })).not.toBeInTheDocument();
  });

  it('多选：整组报分类名、零散报源名；整组与零散混选报「多个来源」，整组多于 2 个报「多个分类」；「清除筛选」清空', async () => {
    setStore({ folders: [...store().folders, { id: 'f2', name: '周刊', sortOrder: 1, createdAt: 0 }],
      feeds: [...store().feeds, feed('d', '科技周刊', { folderId: 'f2' })] });
    renderPage();
    openSourceFilter();
    fireEvent.click(await sourceBox('博客'));
    fireEvent.click(screen.getByRole('button', { name: '展开「未分类」' }));
    fireEvent.click(await sourceBox('阮一峰'));
    expect(store().filters.feedIds).toEqual(['a', 'b']);
    expect(sourceFilter()).toHaveTextContent('来源多个来源');
    fireEvent.click(await sourceBox('周刊'));
    expect(sourceFilter()).toHaveTextContent('来源多个来源');
    fireEvent.click(await sourceBox('停掉的'));
    expect(sourceFilter()).toHaveTextContent('来源多个分类');
    fireEvent.click(await sourceBox('周刊'));
    expect(sourceFilter()).toHaveTextContent('来源博客未分类');
    fireEvent.click(await sourceBox('阮一峰'));
    expect(store().filters.feedIds).toEqual(['a', 'c']);

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(store().filters.feedIds).toEqual([]);
    expect(itemIds()).toEqual(['today', 'today2', 'yesterday', 'old']);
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

  it('不在当前范围里的源自动剔掉（只在算的时候剔，不写回 store）：全剔光就是不筛、没有「重置」', () => {
    setStore({ filters: msgFilters(['gone']) });
    const { unmount } = renderPage();
    expect(itemIds()).toEqual(['today', 'today2', 'yesterday', 'old']);
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();
    expect(store().filters.feedIds).toEqual(['gone']);
    unmount();

    // 主题页里筛着别的主题的源：剔掉那个，留下本主题的
    setStore({ scope: { kind: 'folder', folderId: 'f1' }, filters: msgFilters(['b', 'a'], { time: 'all' }) });
    renderPage();
    expect(itemIds()).toEqual(['today', 'today2']);
    expect(sourceFilter()).toHaveTextContent('来源博客');
  });
});

describe('动态 · 收录 ⌄', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: msgFilters(['a']) }); });

  it('主按钮收录到「待整理」：不开正文，toast 带撤销，撤销删资料并还原条目状态', async () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    expect(state.saveWithOrigin).toHaveBeenCalledWith('today');
    expect(state.loadBooks).toHaveBeenCalled();
    expect(handlers.onOpenItem).not.toHaveBeenCalled();

    const [message, options] = state.toast.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe('已收录到「待整理」');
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
    expect(state.toast.mock.calls[0]).toEqual(['已收录到「待整理」', undefined]);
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

  it('菜单：收录到「待整理」（默认）/ 收录到主题…；后者先收录再打开放进主题弹窗', async () => {
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录到…' }));
    const defaultItem = await screen.findByRole('menuitem', { name: /收录到「待整理」/ });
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
      expect(button).toHaveClass('bg-primary/10', 'text-primary', 'hover:bg-primary/15', 'h-6', 'text-meta');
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

  it('已收录：不给收录按钮，也不给已看 / 未看切换（免得冲掉收录状态）；「已收录到」在 meta 行常驻，不带悬停显隐', () => {
    useInboxStore.setState({ items: [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })] });
    renderPage();
    const tag = within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag.closest('.opacity-0')).toBeNull();
    expect(row('s').querySelector('[data-variant]')).toBeNull();
    expect(within(row('s')).queryByRole('button', { name: /标记(已|未)看/ })).not.toBeInTheDocument();
    expect(within(row('s')).getByRole('button', { name: /^取消订阅：/ })).toBeInTheDocument();
  });
});

describe('动态 · 已收录到「X」', () => {
  beforeEach(() => { useInboxStore.setState({ feedView: 'stream', filters: msgFilters(['a']) }); });

  it('按归属实时显示：待整理 / 单个主题（前 10 字）/ 多个主题；点了开整屏阅读', () => {
    useInboxStore.setState({ items: [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })] });
    const { rerender } = renderPage();
    const tag = () => within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag()).toHaveTextContent('已收录到「待整理」');

    state.index = makeIndex([topic('questions/长.md', '一二三四五六七八九十十一', ['b1'])]);
    rerender(<InboxPage view="list" {...handlers} />);
    expect(tag()).toHaveTextContent('已收录到「一二三四五六七八九十…」');

    state.index = makeIndex([
      topic('questions/长.md', '一二三四五六七八九十十一', ['b1']),
      topic('questions/短.md', '短主题', ['b1']),
    ]);
    rerender(<InboxPage view="list" {...handlers} />);
    expect(tag()).toHaveTextContent('已收录到「一二三四五六七八九十…」 等多个主题');
    expect(tag()).not.toHaveTextContent(/\d+ 个主题/);

    fireEvent.click(tag());
    expect(handlers.onOpenBook).toHaveBeenCalledWith('b1');
    expect(handlers.onOpenItem).not.toHaveBeenCalled();
  });
});

describe('管理订阅 · 勾选与浮条', () => {

  const rowBox = (id: string) => within(sourceRow(id)).getByRole('checkbox', { name: /^选择/ });
  const headBox = () => screen.getByRole('checkbox', { name: '全选' });
  const bar = () => screen.queryByRole('toolbar', { name: '批量操作' });

  it('勾选框常显；Shift+点击按可见顺序连选一段；浮条不报数', async () => {
    renderPage();
    expect(sourceIds()).toEqual(['a', 'b', 'c']);
    expect(bar()).not.toBeInTheDocument();
    fireEvent.click(rowBox('a'));
    expect(rowBox('a')).toHaveAttribute('aria-checked', 'true');
    expect(bar()).toBeInTheDocument();
    expect(bar()).not.toHaveTextContent(/已选|\d/);

    fireEvent.click(rowBox('c'), { shiftKey: true });
    expect(['a', 'b', 'c'].map(id => rowBox(id).getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);

    fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it('表头勾选框：部分选中显示横杠，点了全选当前可见行；再点全不选', async () => {
    renderPage();
    fireEvent.click(rowBox('b'));
    expect(headBox()).toHaveAttribute('data-indeterminate');
    fireEvent.click(headBox());
    expect(['a', 'b', 'c'].map(id => rowBox(id).getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);
    expect(headBox()).toHaveAttribute('aria-checked', 'true');
    expect(headBox()).not.toHaveAttribute('data-indeterminate');
    fireEvent.click(headBox());
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it('改筛选、换范围都清掉选择', async () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '少' } });
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());

    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '' } });
    fireEvent.click(rowBox('b'));
    act(() => store().setScope({ kind: 'folder', folderId: null }));
    expect(bar()).not.toBeInTheDocument();
  });

  it('浮条只有 移动到… / 暂停·恢复 / 取消订阅', () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    expect(within(bar()!).getAllByRole('button').map(b => b.textContent)).toEqual(['移动到…', '暂停更新', '取消订阅', '']);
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
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it('浮条「移动到…」：搜索没有同名就新建并移入；主题行有铅笔可改名（重名拒绝）', async () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    fireEvent.click(rowBox('b'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '移动到…' }));
    fireEvent.click(screen.getByRole('button', { name: '给分类改名：博客' }));
    const rename = screen.getByRole('textbox', { name: '分类新名称' });
    fireEvent.change(rename, { target: { value: '未分类' } });
    fireEvent.keyDown(rename, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent('已有同名分类');
    expect(state.actions.renameFolder).not.toHaveBeenCalled();
    fireEvent.change(rename, { target: { value: '博客精选' } });
    fireEvent.keyDown(rename, { key: 'Enter' });
    await waitFor(() => expect(state.actions.renameFolder).toHaveBeenCalledWith('f1', '博客精选'));
    expect(state.actions.setFeedsFolder).not.toHaveBeenCalled();

    const input = screen.getByRole('textbox', { name: '搜索或新建分类' });
    fireEvent.change(input, { target: { value: '读书' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(state.actions.setFeedsFolder).toHaveBeenCalledWith(['a', 'b'], 'new-读书'));
    expect(state.actions.createFolder).toHaveBeenCalledWith('读书');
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

describe('管理订阅 · 行 ⋯ 与所在主题', () => {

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

  it('显示转推：只在 X 账号订阅上出现（RSSHub 推特路由与普通源都没有），勾选改地址并立刻重拉', async () => {
    setStore({
      feeds: [
        feed('a', '少数派', { folderId: 'f1' }),
        feed('x', '宝玉 (@dotey)', { url: 'https://x.com/dotey' }),
        feed('r', '旧路由', { url: 'rsshub://twitter/user/someone' }),
      ],
    });
    renderPage();
    const checkboxes = () => screen.queryAllByRole('menuitemcheckbox');

    await openMenu('少数派', 'a');
    expect(checkboxes()).toHaveLength(0);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    await openMenu('旧路由', 'r');
    expect(checkboxes()).toHaveLength(0);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    await openMenu('宝玉 (@dotey)', 'x');
    const toggle = screen.getByRole('menuitemcheckbox', { name: '显示转推' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    await waitFor(() => expect(state.actions.updateFeed).toHaveBeenCalledWith('x', {
      url: 'https://x.com/dotey?reposts=1', etag: null, lastModified: null,
    }));
    await waitFor(() => expect(state.retryFeed).toHaveBeenCalledWith('x'));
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
    const input = await screen.findByRole('textbox', { name: '搜索或新建分类' });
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

  it('所在主题 chip：点开选择器，选中即移动；铅笔给主题改名（全局，不移动）', async () => {
    renderPage();
    fireEvent.click(within(sourceRow('b')).getByRole('button', { name: '所在分类：未分类，点击切换' }));
    fireEvent.click(await screen.findByRole('button', { name: '给分类改名：博客' }));
    const rename = screen.getByRole('textbox', { name: '分类新名称' });
    fireEvent.change(rename, { target: { value: ' 博客精选 ' } });
    fireEvent.blur(rename);
    await waitFor(() => expect(state.actions.renameFolder).toHaveBeenCalledWith('f1', '博客精选'));
    expect(state.actions.setFeedsFolder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('option', { name: '博客' }));
    await waitFor(() => expect(state.actions.setFeedsFolder).toHaveBeenCalledWith(['b'], 'f1'));
  });

  it('所在主题 chip：输入不同名的名字，新建主题并移入', async () => {
    renderPage();
    fireEvent.click(within(sourceRow('b')).getByRole('button', { name: '所在分类：未分类，点击切换' }));
    const input = await screen.findByRole('textbox', { name: '搜索或新建分类' });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: '科技' } });
    fireEvent.click(screen.getByRole('option', { name: '新建分类「科技」' }));
    await waitFor(() => expect(state.actions.setFeedsFolder).toHaveBeenCalledWith(['b'], 'new-科技'));
    expect(state.actions.createFolder).toHaveBeenCalledWith('科技');
    expect(state.toast).toHaveBeenCalledWith('已新建分类「科技」，并把订阅源移了进去', expect.anything());
  });
});

describe('添加订阅源与返回', () => {
  it('管理源里「添加订阅源」打开面板；分类里没有管理源，也就没有添加入口', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addOpened).toBe(true);

    setStore({ scope: { kind: 'folder', folderId: 'f1' } });
    expect(screen.queryByRole('button', { name: '添加订阅源' })).not.toBeInTheDocument();
  });

  it('管理源 Esc / ⌘[ 回全部条目；有勾选时 Esc 先清勾选；输入框里按、面板开着时不接', () => {
    renderPage();
    const search = screen.getByPlaceholderText('搜索订阅源');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(store().feedView).toBe('manage');

    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    expect(screen.getAllByRole('row').some(row => row.getAttribute('aria-selected') === 'true')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(store().feedView).toBe('manage');
    expect(screen.getAllByRole('row').some(row => row.getAttribute('aria-selected') === 'true')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(store().feedView).toBe('manage');
  });

  it('⌘[ 与 Esc 都能回全部条目', () => {
    renderPage();
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    expect(store().feedView).toBe('stream');
    setStore({ feedView: 'manage' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(store().feedView).toBe('stream');
  });
});

// 这组用例要渲染上百条动态再逐批滚动，CI 上单条常跑 3–5s，默认 5s 上限会偶发超时
describe('动态 · 分批渲染与返回顶部', { timeout: 15000 }, () => {
  /** 打桩的 IntersectionObserver：记下每个观察者，用例里手动报「哨兵进入视野」 */
  class FakeIO {
    static all: FakeIO[] = [];
    targets: Element[] = [];
    disconnected = false;
    constructor(public cb: IntersectionObserverCallback, public options?: IntersectionObserverInit) { FakeIO.all.push(this); }
    observe(target: Element) { this.targets.push(target); }
    unobserve() {}
    disconnect() { this.disconnected = true; }
    takeRecords() { return []; }
  }
  const liveObserver = (): FakeIO | undefined => FakeIO.all.filter(io => !io.disconnected).slice(-1)[0];
  /** 哨兵进入视野一次 */
  const reachBottom = () => act(() => {
    const io = liveObserver()!;
    io.cb([{ isIntersecting: true, target: io.targets[0] } as IntersectionObserverEntry], io as unknown as IntersectionObserver);
  });
  const scroller = () => document.querySelector<HTMLElement>('.overflow-y-auto')!;
  const sentinel = () => document.querySelector('[data-stream-sentinel]');
  // 几百行的 DOM 上 *ByRole 很慢（要算可访问性树），这组用例尽量直接按属性找
  const backToTop = () => [...document.querySelectorAll<HTMLElement>('button')].find(b => b.textContent === '返回顶部') ?? null;
  const bulkBar = () => document.querySelector('[role="toolbar"][aria-label="批量操作"]');
  const boxOf = (id: string) => row(id).querySelector<HTMLElement>('[role="checkbox"]')!;
  /** 250 条阮一峰的消息，新 → 旧 n000…n249；n003 / n150 / n240 未看 */
  const UNSEEN = ['n003', 'n150', 'n240'];
  const many = Array.from({ length: 250 }, (_, i) => {
    const id = `n${String(i).padStart(3, '0')}`;
    return item(id, 'b', at(8, 13, 9, 0) - i * 60_000, { status: UNSEEN.includes(id) ? 'unseen' : 'seen' });
  });

  beforeEach(() => {
    FakeIO.all = [];
    vi.stubGlobal('IntersectionObserver', FakeIO);
    resetStreamListMemory();
    useInboxStore.setState({ feedView: 'stream', filters: { ...defaultFilters(), time: 'all' }, items: many });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('首批只画 PAGE_SIZE 条；哨兵以页面滚动容器为根、提前一屏，进入视野就追加一批，画完哨兵撤掉', () => {
    renderPage();
    // 一批只够一屏多一点：切到订阅时同步建的就这么多（见 FeedStreamList 头注释）
    expect(PAGE_SIZE).toBe(24);
    expect(itemIds()).toHaveLength(PAGE_SIZE);
    expect(sentinel()).toBeInTheDocument();
    // DOM 节点带着 React 的环状引用，别丢进 toMatchObject / toEqual 深比，逐项 toBe
    expect(liveObserver()!.options?.root).toBe(scroller());
    expect(liveObserver()!.options?.rootMargin).toBe('0px 0px 100% 0px');
    expect(liveObserver()!.targets).toHaveLength(1);
    expect(liveObserver()!.targets[0]).toBe(sentinel());

    reachBottom();
    expect(itemIds()).toHaveLength(PAGE_SIZE * 2);
    while (sentinel()) reachBottom();
    expect(itemIds()).toHaveLength(250);
    expect(itemIds()[249]).toBe('n249');
    expect(sentinel()).not.toBeInTheDocument();
    expect(liveObserver()).toBeUndefined();
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);
  });

  it('换筛选 / 换范围：退回第一批、滚回顶部', () => {
    renderPage();
    reachBottom();
    expect(itemIds()).toHaveLength(PAGE_SIZE * 2);
    scroller().scrollTop = 4000;

    act(() => store().setFilters({ q: '标题n' }));
    expect(itemIds()).toHaveLength(PAGE_SIZE);
    expect(scroller().scrollTop).toBe(0);

    reachBottom();
    scroller().scrollTop = 4000;
    act(() => store().setScope({ kind: 'folder', folderId: null }));
    expect(itemIds()).toHaveLength(PAGE_SIZE);
    expect(scroller().scrollTop).toBe(0);
  });

  it('「当前全部已看」标的是筛选结果里的全部未看，包括还没画出来的', async () => {
    renderPage();
    expect(itemIds()).not.toContain('n150');
    fireEvent.click(screen.getByRole('button', { name: '当前全部已看' }));
    await waitFor(() => expect(state.actions.setItemsStatus).toHaveBeenCalledWith(UNSEEN, 'seen'));
  });

  it('Shift 连选按全量顺序：画出来的一段照常连选', () => {
    renderPage();
    fireEvent.click(boxOf('n001'));
    fireEvent.click(boxOf('n004'), { shiftKey: true });
    for (const id of ['n001', 'n002', 'n003', 'n004']) expect(row(id)).toHaveAttribute('data-selected', 'true');
    expect(row('n005')).not.toHaveAttribute('data-selected');
  });

  it('从正文返回：恢复已加载的条数与滚动位置；期间换了筛选就作废', () => {
    const { rerender } = renderPage();
    reachBottom();
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());

    const el = scroller();
    rerender(<InboxPage view="item" itemId="n150" {...handlers} />);
    expect(screen.getByText(/条目正文/)).toBeInTheDocument();
    // 正文页不滚动：浏览器会把这个（被 React 复用的）节点的 scrollTop 夹回 0，jsdom 不会，手动模拟
    el.scrollTop = 0;
    rerender(<InboxPage view="list" {...handlers} />);
    expect(itemIds()).toHaveLength(PAGE_SIZE * 2);
    expect(scroller().scrollTop).toBe(3000);

    rerender(<InboxPage view="item" itemId="n150" {...handlers} />);
    act(() => store().setFilters({ status: 'seen' }));
    rerender(<InboxPage view="list" {...handlers} />);
    expect(itemIds()).toHaveLength(PAGE_SIZE);
    expect(scroller().scrollTop).toBe(0);
    // 250 行来回重渲染四次，机器忙时会擦着默认 5 秒的线，放宽
  }, 15_000);

  it('不支持 IntersectionObserver 时不分批，直接全画', () => {
    vi.unstubAllGlobals();
    const saved = globalThis.IntersectionObserver;
    // jsdom 本来就没有；保险起见显式拿掉
    // @ts-expect-error 测试里临时删掉全局
    delete globalThis.IntersectionObserver;
    try {
      renderPage();
      expect(itemIds()).toHaveLength(250);
      expect(sentinel()).not.toBeInTheDocument();
    } finally {
      if (saved) globalThis.IntersectionObserver = saved;
    }
  });

  it('返回顶部：滚过一屏才出现、回到第一屏内藏起；点了平滑滚到顶、条数不收回；多选浮条出来时上移；管理源没有', () => {
    renderPage();
    reachBottom();
    const el = scroller();
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 600 });
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo as never;

    el.scrollTop = 500;
    fireEvent.scroll(el);
    expect(backToTop()).not.toBeInTheDocument();

    el.scrollTop = 1200;
    fireEvent.scroll(el);
    const button = backToTop()!;
    expect(button).toHaveClass('absolute', 'left-1/2', '-translate-x-1/2', 'bottom-6', 'rounded-full');
    fireEvent.click(button);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(itemIds()).toHaveLength(PAGE_SIZE * 2);

    fireEvent.click(boxOf('n001'));
    expect(bulkBar()).toBeInTheDocument();
    // 上移用 translate（合成层），不逐帧改 bottom
    expect(backToTop()).toHaveClass('bottom-6', '-translate-y-14');

    el.scrollTop = 200;
    fireEvent.scroll(el);
    expect(backToTop()).not.toBeInTheDocument();

    el.scrollTop = 1200;
    fireEvent.scroll(el);
    expect(backToTop()).toBeInTheDocument();
    setStore({ feedView: 'manage' });
    expect(backToTop()).not.toBeInTheDocument();
  });
});

describe('管理源 · 分批渲染与吸顶表头', () => {
  class FakeIO {
    static all: FakeIO[] = [];
    targets: Element[] = [];
    disconnected = false;
    constructor(public cb: IntersectionObserverCallback, public options?: IntersectionObserverInit) { FakeIO.all.push(this); }
    observe(target: Element) { this.targets.push(target); }
    unobserve() {}
    disconnect() { this.disconnected = true; }
  }
  const liveObserver = (): FakeIO | undefined => FakeIO.all.filter(io => !io.disconnected).slice(-1)[0];
  const reachBottom = () => act(() => {
    const io = liveObserver()!;
    io.cb([{ isIntersecting: true, target: io.targets[0] } as IntersectionObserverEntry], io as unknown as IntersectionObserver);
  });
  const manyFeeds = Array.from({ length: 120 }, (_, i) => feed(`s${String(i).padStart(3, '0')}`, `源${i}`));

  beforeEach(() => {
    FakeIO.all = [];
    vi.stubGlobal('IntersectionObserver', FakeIO);
    useInboxStore.setState({ feeds: manyFeeds, items: [] });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('先画 50 行，滚到底再追加一批，画完哨兵撤掉；换筛选退回第一批；全选按全部行算；表头吸顶', () => {
    renderPage();
    expect(sourceIds()).toHaveLength(50);
    expect(liveObserver()!.options?.rootMargin).toBe('0px 0px 100% 0px');
    reachBottom();
    expect(sourceIds()).toHaveLength(100);
    reachBottom();
    expect(sourceIds()).toHaveLength(120);
    expect(liveObserver()).toBeUndefined();

    act(() => { useInboxStore.getState().setManageSort({ key: 'name', dir: 'asc' }); });
    expect(sourceIds()).toHaveLength(50);

    fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
    expect(document.querySelector('[role="toolbar"][aria-label="批量操作"]')).toBeInTheDocument();
    // 没画出来的行也算进全选：表头勾选框是满勾不是半勾
    expect(screen.getByRole('checkbox', { name: '全选' })).toHaveAttribute('aria-checked', 'true');

    const header = screen.getAllByRole('columnheader')[0].parentElement!;
    expect(header).toHaveClass('sticky', 'top-0');
    expect(screen.getByRole('table', { name: '订阅源' }).parentElement).toHaveClass('overflow-clip');
  });
});
