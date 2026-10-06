/**
 * InboxPage.test.tsx — 订阅页：标题行（范围与小灰字、失效范围退回全部）、平铺列表与时间、「收录 ⌄」两条路径与撤销、
 * 已收录标签随归属变化。筛选器已并进全局侧栏，本页没有左栏。
 *
 * 真渲染 InboxPage / InboxList / 收录控件；store、放进主题弹窗、发现与正文两档打桩。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { InboxPage } from '../index';

const state = vi.hoisted(() => ({
  feeds: [] as Feed[],
  folders: [] as FeedFolder[],
  items: [] as FeedItem[],
  selectedFeedId: null as string | null,
  selectedFolderId: null as string | null,
  index: null as unknown as WikiIndex,
  saveWithOrigin: vi.fn(),
  unsave: vi.fn(async () => {}),
  selectFeed: vi.fn(),
  markAllSeen: vi.fn(async () => {}),
  refreshNow: vi.fn(async () => {}),
  loadBooks: vi.fn(async () => {}),
  removeBook: vi.fn(async (_id: string) => {}),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/inboxStore', () => {
  const snapshot = () => ({
    feeds: state.feeds, folders: state.folders, items: state.items, loading: false,
    selectedFeedId: state.selectedFeedId, selectedFolderId: state.selectedFolderId,
    selectFeed: state.selectFeed, markAllSeen: state.markAllSeen, refreshNow: state.refreshNow,
    saveWithOrigin: state.saveWithOrigin, unsave: state.unsave,
    updateFeed: vi.fn(), markFeedSeen: vi.fn(), deleteFeed: vi.fn(),
  });
  return {
    useInboxStore: Object.assign((select: (s: unknown) => unknown) => select(snapshot()), { getState: snapshot }),
    selectVisibleItems: ({ items, feeds, selectedFeedId, selectedFolderId }: {
      items: FeedItem[]; feeds: Feed[]; selectedFeedId: string | null; selectedFolderId: string | null;
    }) => {
      if (selectedFeedId) return items.filter(i => i.feedId === selectedFeedId);
      if (selectedFolderId) {
        const ids = new Set(feeds.filter(f => f.folderId === selectedFolderId).map(f => f.id));
        return items.filter(i => ids.has(i.feedId));
      }
      return items;
    },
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
vi.mock('../FeedManagerPane', () => ({
  INTERVALS: [{ value: '60', label: '1 小时' }],
  FeedManagerPane: () => <div>发现</div>,
}));
vi.mock('../FeedItemReaderPane', () => ({ FeedItemReaderPane: () => <div>条目正文</div> }));

const NOW = new Date(2026, 8, 13, 15, 0);
const at = (month: number, date: number, h: number, m: number) => new Date(2026, month, date, h, m).getTime();

const feed = (id: string, title: string): Feed => ({
  id, title, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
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
const row = (id: string) => document.querySelector<HTMLElement>(`[data-feed-item="${id}"]`)!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  state.feeds = [feed('a', '少数派'), feed('b', '阮一峰')];
  state.folders = [];
  state.selectedFolderId = null;
  state.items = [
    item('old', 'b', at(0, 3, 8, 0)),
    item('today', 'a', at(8, 13, 9, 5), { status: 'unseen' }),
    item('yesterday', 'b', at(8, 12, 23, 59)),
  ];
  state.selectedFeedId = null;
  state.index = makeIndex([]);
  state.saveWithOrigin.mockImplementation(async (id: string) => ({ bookId: `book-${id}`, created: true, prevStatus: 'unseen' }));
});
afterEach(() => { vi.useRealTimers(); });

describe('标题行', () => {
  const note = () => screen.getByRole('heading', { level: 1 }).nextElementSibling;

  it('没有左栏；全部条目不报源数，刷新与全部标记已看都在', () => {
    state.feeds = [...state.feeds, { ...feed('c', '停掉的'), enabled: false }];
    renderPage();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '添加来源' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('全部条目');
    expect(screen.queryByText(/个源/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /刷新/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '全部标记已看' })).toBeInTheDocument();
  });

  it('选中文件夹：标题是文件夹名、不报源数，列表是成员源的合并条目', () => {
    state.folders = [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }];
    state.feeds = [{ ...feed('a', '少数派'), folderId: 'f1' }, feed('b', '阮一峰')];
    state.selectedFolderId = 'f1';
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('博客');
    expect(screen.queryByText(/个源/)).not.toBeInTheDocument();
    const ids = [...document.querySelectorAll<HTMLElement>('[data-feed-item]')].map(el => el.dataset.feedItem);
    expect(ids).toEqual(['today']);
  });

  it('选中单个源：标题是源名，小灰字是它所在的文件夹，未归类不报', () => {
    state.folders = [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }];
    state.feeds = [{ ...feed('a', '少数派'), folderId: 'f1' }, feed('b', '阮一峰')];
    state.selectedFeedId = 'a';
    const { unmount } = renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('少数派');
    expect(note()).toHaveTextContent('博客');
    unmount();

    state.selectedFeedId = 'b';
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('阮一峰');
    expect(screen.queryByText('博客')).not.toBeInTheDocument();
  });

  it('选中的源或文件夹已不存在就退回全部；列表还没加载时不动', () => {
    state.selectedFeedId = 'gone';
    const { unmount } = renderPage();
    expect(state.selectFeed).toHaveBeenCalledWith(null);
    unmount();

    state.selectFeed.mockClear();
    state.selectedFeedId = null;
    state.selectedFolderId = 'gone';
    state.folders = [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }];
    const second = renderPage();
    expect(state.selectFeed).toHaveBeenCalledWith(null);
    second.unmount();

    state.selectFeed.mockClear();
    state.folders = [];
    state.feeds = [];
    state.selectedFeedId = 'x';
    renderPage();
    expect(state.selectFeed).not.toHaveBeenCalled();
  });

  it('发现页容器放宽到 1000px', () => {
    render(<InboxPage view="manager" {...handlers} />);
    expect(screen.getByText('发现').parentElement).toHaveClass('max-w-[1000px]');
  });
});

describe('列表', () => {
  it('平铺新 → 旧，不再按天分组；行里是「来源 host · 时间」', () => {
    renderPage();
    const ids = [...document.querySelectorAll<HTMLElement>('[data-feed-item]')].map(el => el.dataset.feedItem);
    expect(ids).toEqual(['today', 'yesterday', 'old']);
    expect(screen.queryByText('今天', { selector: 'h2' })).not.toBeInTheDocument();
    expect(row('today')).toHaveTextContent('a.example.com · 今天 09:05');
    expect(row('yesterday')).toHaveTextContent('b.example.com · 昨天 23:59');
    expect(row('old')).toHaveTextContent('b.example.com · 1月3日');
  });

  it('点行打开正文', () => {
    renderPage();
    fireEvent.click(within(row('today')).getByText('标题today'));
    expect(handlers.onOpenItem).toHaveBeenCalledWith('today');
  });

  it('已忽略的行淡出、带角标，不出收录按钮', () => {
    state.items = [item('x', 'a', at(8, 13, 9, 0), { status: 'ignored' })];
    renderPage();
    expect(row('x')).toHaveClass('opacity-50');
    expect(within(row('x')).getByText('已忽略')).toBeInTheDocument();
    expect(within(row('x')).queryByRole('button', { name: '收录' })).not.toBeInTheDocument();
  });
});

describe('收录 ⌄', () => {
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

describe('列表行收录按钮的样式与显隐', () => {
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
    state.items = [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })];
    renderPage();
    const tag = within(row('s')).getByRole('button', { name: /已收录到/ });
    expect(tag.closest('.opacity-0')).toBeNull();
    expect(tag).not.toHaveClass('group-hover:opacity-100');
    expect(row('s').querySelector('[data-variant]')).toBeNull();
  });
});

describe('已收录标签', () => {
  it('按归属实时显示：未归类 / 单个主题（前 10 字）/ 多个主题；点了开整屏阅读', () => {
    state.items = [item('s', 'a', at(8, 13, 9, 0), { status: 'saved', savedBookId: 'b1' })];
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
