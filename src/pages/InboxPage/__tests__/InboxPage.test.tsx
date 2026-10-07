/**
 * InboxPage.test.tsx — 订阅页：订阅源表格（页头、列、成行与空态、筛选 / 排序 / 展开 / 打开）、订阅源页（面包屑 + 条目流）、
 * 失效范围退回全部；条目流里「收录 ⌄」两条路径与撤销、已收录标签随归属变化。
 *
 * 真渲染 InboxPage / 表格 / 工具条 / InboxList / 收录控件；inboxStore 换成一份同形的小 zustand store（范围与筛选的写法照真 store），
 * 放进主题弹窗、添加订阅源弹窗、发现与正文两档打桩。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { defaultFilters, presetRange } from '@/services/feed/feedTable';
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
    updateFeed: vi.fn(), markFeedSeen: vi.fn(), deleteFeed: vi.fn(),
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
  AddSourceDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="添加来源" /> : null),
}));
vi.mock('../FeedManagerPane', () => ({
  INTERVALS: [{ value: '60', label: '1 小时' }],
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
    setStore({ filters: { ...defaultFilters(), time: null } });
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
    setStore({ filters: { ...defaultFilters(), time: null } });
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
    setStore({ filters: { ...defaultFilters(), time: null } });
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
    setStore({ filters: { ...defaultFilters(), time: null } });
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
    expect(store().filters.time).toBeNull();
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
    setStore({ filters: { ...defaultFilters(), time: null } });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^状态/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '未看' }));
    expect(store().filters.status).toBe('unseen');
    expect(screen.getByRole('button', { name: /^状态/ })).toHaveTextContent('未看');
    expect(sourceIds()).toEqual(['a']);
  });

  it('主题多选（全部页）：勾「未分类」只看没归进主题的源', async () => {
    setStore({ filters: { ...defaultFilters(), time: null } });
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
    expect(store().filters.time).toEqual(presetRange('week', NOW.getTime()));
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
