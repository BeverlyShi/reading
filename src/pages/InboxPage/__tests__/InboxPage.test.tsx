/**
 * InboxPage.test.tsx — 订阅页：订阅源表格（页头、列、成行与空态、筛选 / 排序 / 展开 / 打开）、订阅源页（面包屑 + 条目流）、
 * 失效范围退回全部；条目流里「收录 ⌄」两条路径与撤销、已收录标签随归属变化；
 * 表格勾选（Shift 连选、表头全选 / 横杠、换筛选清空）、底部浮条、行 ⋯ 菜单、所在主题 chip、取消订阅确认（单个 / 多个）、
 * 在主题页添加订阅源带上主题。批量动作本身（乐观更新与撤销）在 tests/feed/feedBulkActions.test.ts。
 *
 * 真渲染 InboxPage / 表格 / 工具条 / InboxList / 收录控件；inboxStore 换成一份同形的小 zustand store（范围与筛选的写法照真 store），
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
    updateFeed: vi.fn(async () => {}),
  },
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/inboxStore', async () => {
  const { create } = await import('zustand');
  const { defaultFilters: defaults } = await import('@/services/feed/feedTable');
  type Filters = ReturnType<typeof defaults>;
  type Store = {
    feeds: Feed[]; folders: FeedFolder[]; items: FeedItem[]; loading: boolean;
    scope: { kind: 'all' } | { kind: 'folder'; folderId: string | null } | { kind: 'feed'; feedId: string };
    filters: Filters; sort: { key: 'time' | 'name'; dir: 'asc' | 'desc' };
    setScope: (scope: Store['scope']) => void; setFilters: (patch: Partial<Filters>) => void;
    resetFilters: () => void; setSort: (sort: Store['sort']) => void;
  } & Record<string, unknown>;
  const useInboxStore = create<Store>((set, get) => ({
    feeds: [], folders: [], items: [], loading: false,
    scope: { kind: 'all' }, filters: defaults(), sort: { key: 'time', dir: 'desc' },
    setScope: scope => set({ scope, filters: { ...get().filters, q: '', folderIds: [] } }),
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
vi.mock('../FeedItemReaderPane', () => ({ FeedItemReaderPane: () => <div>条目正文</div> }));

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
/** 条目流里的一行（订阅源页） */
const row = (id: string) => document.querySelector<HTMLElement>(`[data-feed-item="${id}"]`)!;
/** 表格里一个订阅源的行组 */
const sourceRow = (id: string) => document.querySelector<HTMLElement>(`[data-feed-row="${id}"]`)!;
const sourceIds = () => [...document.querySelectorAll<HTMLElement>('[data-feed-row]')].map(el => el.dataset.feedRow);
const store = () => useInboxStore.getState();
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
    filters: defaultFilters(),
    sort: { key: 'time', dir: 'desc' },
    loading: false,
  });
  state.index = makeIndex([]);
  state.saveWithOrigin.mockImplementation(async (id: string) => ({ bookId: `book-${id}`, created: true, prevStatus: 'unseen' }));
});
afterEach(() => { vi.useRealTimers(); });

describe('订阅源表格 · 页头与列', () => {
  it('全部页：标题「订阅」，只留刷新（没有「全部标记已看」），有「添加订阅源」；不报任何计数', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('订阅');
    expect(screen.getByRole('button', { name: /刷新/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全部标记已看' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    expect(state.refreshNow).toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);

    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(screen.getByRole('dialog', { name: '添加来源' })).toBeInTheDocument();
  });

  it('全部页有「所在主题」列与主题筛选；主题页没有，面包屑「订阅 › 主题名」，点「订阅」回全部', () => {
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

  it('点消息标题开正文；点源名进订阅源页（面包屑「订阅 › 主题 › 源名」，条目流不含已删除的）', () => {
    renderPage();
    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '标题today' }));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today');

    fireEvent.click(within(sourceRow('a')).getByRole('button', { name: '少数派' }));
    expect(store().scope).toEqual({ kind: 'feed', feedId: 'a' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('少数派');
    expect(screen.getByRole('button', { name: '订阅' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '博客' }));
    expect(store().scope).toEqual({ kind: 'folder', folderId: 'f1' });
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

  it('范围指向的源或主题已不存在就退回全部；列表还没加载时不动', () => {
    setStore({ scope: { kind: 'feed', feedId: 'gone' } });
    const { unmount } = renderPage();
    expect(store().scope).toEqual({ kind: 'all' });
    unmount();

    setStore({ scope: { kind: 'folder', folderId: 'gone' } });
    const second = renderPage();
    expect(store().scope).toEqual({ kind: 'all' });
    second.unmount();

    setStore({ scope: { kind: 'feed', feedId: 'x' }, feeds: [], folders: [] });
    renderPage();
    expect(store().scope).toEqual({ kind: 'feed', feedId: 'x' });
  });

  it('发现页容器放宽到 1000px', () => {
    render(<InboxPage view="manager" {...handlers} />);
    expect(screen.getByText('发现').parentElement).toHaveClass('max-w-[1000px]');
  });
});

describe('订阅源页（条目流）', () => {
  beforeEach(() => { useInboxStore.setState({ scope: { kind: 'feed', feedId: 'a' } }); });

  it('平铺新 → 旧，不受表格的时间筛选影响，已删除（ignored）的不出现；行里是「来源 host · 时间」', () => {
    setStore({ items: [...store().items, item('lastweek', 'a', at(8, 1, 8, 0))] });
    renderPage();
    const ids = [...document.querySelectorAll<HTMLElement>('[data-feed-item]')].map(el => el.dataset.feedItem);
    expect(ids).toEqual(['today', 'today2', 'lastweek']);
    expect(row('today')).toHaveTextContent('a.example.com · 今天 09:05');
    expect(row('lastweek')).toHaveTextContent('a.example.com · 9月1日');
  });

  it('点行打开正文；暂停的源标题旁有「已暂停更新」', () => {
    const { unmount } = renderPage();
    fireEvent.click(within(row('today')).getByText('标题today'));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today');
    expect(screen.queryByText('已暂停更新')).not.toBeInTheDocument();
    unmount();

    setStore({ scope: { kind: 'feed', feedId: 'c' } });
    renderPage();
    expect(screen.getByText('已暂停更新')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '未分类' })).toBeInTheDocument();
  });
});

describe('订阅源页 · 收录 ⌄', () => {
  beforeEach(() => { useInboxStore.setState({ scope: { kind: 'feed', feedId: 'a' } }); });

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

describe('订阅源页 · 列表行收录按钮的样式与显隐', () => {
  beforeEach(() => { useInboxStore.setState({ scope: { kind: 'feed', feedId: 'a' } }); });

  const split = (id: string) => within(row(id)).getByRole('button', { name: '收录' }).closest<HTMLElement>('[data-variant]')!;

  it('未收录：安静款，平时隐藏（点不中），悬停 / 键盘焦点 / 菜单开着 / 无悬停设备时显示', async () => {
    renderPage();
    expect(row('today')).toHaveClass('group');
    const wrapper = split('today');
    expect(wrapper).toHaveAttribute('data-variant', 'quiet');
    expect(wrapper).toHaveClass(
      'opacity-0', 'pointer-events-none',
      'group-hover:opacity-100', 'group-hover:pointer-events-auto',
      'group-focus-within:opacity-100', 'group-focus-within:pointer-events-auto',
      'has-[[data-popup-open]]:opacity-100', 'has-[[data-popup-open]]:pointer-events-auto',
      '[@media(hover:none)]:opacity-100', '[@media(hover:none)]:pointer-events-auto',
    );
    for (const button of within(wrapper).getAllByRole('button')) {
      expect(button).toHaveClass('bg-primary/10', 'text-primary', 'hover:bg-primary/15', 'h-7', 'text-xs');
      expect(button).not.toHaveClass('bg-primary');
    }
    const trigger = within(wrapper).getByRole('button', { name: '收录到…' });
    expect(trigger).toHaveClass('border-l-primary/20');

    fireEvent.click(trigger);
    await screen.findByRole('menuitem', { name: '收录到主题…' });
    expect(trigger).toHaveAttribute('data-popup-open');
    expect(wrapper.querySelector('[data-popup-open]')).toBe(trigger);
  });

  it('正在收录期间常显', async () => {
    let resolve!: (value: unknown) => void;
    state.saveWithOrigin.mockImplementation(() => new Promise(r => { resolve = r; }));
    renderPage();
    fireEvent.click(within(row('today')).getByRole('button', { name: '收录' }));
    const wrapper = within(row('today')).getByRole('button', { name: '收录中…' }).closest<HTMLElement>('[data-variant]')!;
    expect(wrapper).toHaveClass('opacity-100', 'pointer-events-auto');
    expect(wrapper).not.toHaveClass('opacity-0');
    resolve({ bookId: 'book-today', created: true, prevStatus: 'unseen' });
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
  });

  it('已收录标签常驻，不带悬停显隐', () => {
    useInboxStore.setState({ items: [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })] });
    renderPage();
    const tag = within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag.closest('.opacity-0')).toBeNull();
    expect(tag).not.toHaveClass('group-hover:opacity-100');
    expect(row('s').querySelector('[data-variant]')).toBeNull();
  });
});

describe('订阅源页 · 已收录标签', () => {
  beforeEach(() => { useInboxStore.setState({ scope: { kind: 'feed', feedId: 'a' } }); });

  it('按归属实时显示：未归类 / 单个主题（前 10 字）/ 多个主题；点了开整屏阅读', () => {
    useInboxStore.setState({ items: [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })] });
    const { rerender } = renderPage();
    const tag = () => within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag()).toHaveTextContent('已收录到 未归类');
    expect(within(row('s')).queryByRole('button', { name: '收录' })).not.toBeInTheDocument();

    state.index = makeIndex([topic('questions/长.md', '一二三四五六七八九十十一', ['b1'])]);
    rerender(<InboxPage view="list" {...handlers} />);
    expect(tag()).toHaveTextContent('已收录到 「一二三四五六七八九十…」');

    state.index = makeIndex([
      topic('questions/长.md', '一二三四五六七八九十十一', ['b1']),
      topic('questions/短.md', '短主题', ['b1']),
    ]);
    rerender(<InboxPage view="list" {...handlers} />);
    expect(tag()).toHaveTextContent('已收录到 「一二三四五六七八九十…」 等 2 个主题');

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

  it('浮条「取消订阅」：确认框说清楚多个、已收录的不受影响；确认后删并清掉选择', async () => {
    renderPage();
    fireEvent.click(rowBox('a'));
    fireEvent.click(rowBox('b'));
    fireEvent.click(within(bar()!).getByRole('button', { name: '取消订阅' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('取消订阅这 2 个订阅源？');
    expect(dialog).toHaveTextContent('已经收录进「全部资料」的那些不受影响');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消订阅' }));
    await waitFor(() => expect(state.actions.deleteFeeds).toHaveBeenCalledWith(['a', 'b']));
    expect(state.toast.success).toHaveBeenCalledWith('已取消订阅 2 个订阅源');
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

  it('取消订阅（单个）：沿用原确认文案，确认后删这一个', async () => {
    renderPage();
    await openMenu('少数派', 'a');
    fireEvent.click(screen.getByRole('menuitem', { name: '取消订阅' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('取消订阅《少数派》？');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消订阅' }));
    await waitFor(() => expect(state.actions.deleteFeed).toHaveBeenCalledWith('a'));
    expect(state.toast.success).toHaveBeenCalledWith('已取消订阅《少数派》');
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
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '添加订阅源' }));
    expect(state.addFolderId).toBeNull();
  });
});
