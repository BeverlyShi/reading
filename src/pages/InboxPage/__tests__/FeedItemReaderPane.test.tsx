/**
 * FeedItemReaderPane.test.tsx — 正文面板顶部的「收录 ⌄」与「已收录到 X」（批 5）、「删除」（置 ignored、带撤销、删完回列表）。
 *
 * 阅读器、翻译、打开外链全部打桩；条目不给正文也不给链接，免得触发现抓全文。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedItem } from '@/services/feed/types';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { FeedItemReaderPane } from '../FeedItemReaderPane';

const state = vi.hoisted(() => ({
  items: [] as FeedItem[],
  feeds: [] as Feed[],
  index: null as unknown as WikiIndex,
  saveWithOrigin: vi.fn(),
  setItemsStatus: vi.fn(async (_ids: string[], _status: string) => true),
  loadBooks: vi.fn(async () => {}),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  dialogClose: () => {},
  bubble: { showActionBar: false, visible: false } as Record<string, unknown>,
  closeBubble: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  openUrl: vi.fn(),
}));
vi.mock('@/components/ArticleReader', () => ({ ArticleReader: () => null }));
// 操作条用真的：点它不关工具栏靠的是它自己的 stopPropagation，桩掉就测了个寂寞
vi.mock('@/components/TranslationBubble', () => ({ TranslationBubble: () => null }));
vi.mock('@/services/translationService', () => ({ translate: vi.fn() }));
vi.mock('@/stores/translationStore', () => ({
  useTranslationStore: (select: (s: unknown) => unknown) => select({
    bubble: state.bubble, setBubble: vi.fn(), closeBubble: state.closeBubble,
    save: vi.fn(), apiKey: null, loadApiKey: vi.fn(async () => {}),
  }),
}));
vi.mock('@/stores/inboxStore', () => {
  const snapshot = () => ({
    items: state.items, feeds: state.feeds, markSeen: vi.fn(async () => {}), setItemsStatus: state.setItemsStatus,
    save: vi.fn(), ensureContent: vi.fn(async () => {}), saveWithOrigin: state.saveWithOrigin, unsave: vi.fn(),
  });
  return { useInboxStore: Object.assign((select: (s: unknown) => unknown) => select(snapshot()), { getState: snapshot }) };
});
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/bookStore', () => ({
  useBookStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ books: [] }),
    { getState: () => ({ loadBooks: state.loadBooks, removeBook: vi.fn(), saveProgress: vi.fn(), markOpened: vi.fn() }) },
  ),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ index: state.index }),
    { getState: () => ({ index: state.index }) },
  ),
}));
vi.mock('@/components/topics/AssignTopicsDialog', () => ({
  AssignTopicsDialog: ({ bookIds, onOpenChange }: { bookIds: string[] | null; onOpenChange: (open: boolean) => void }) => {
    state.dialogClose = () => act(() => onOpenChange(false));
    return bookIds ? <div role="dialog" aria-label="放进主题">{bookIds.join(',')}</div> : null;
  },
}));

const FEED: Feed = {
  id: 'f1', title: '少数派', url: 'https://f1.example.com/feed', siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
};
const item = (patch: Partial<FeedItem> = {}): FeedItem => ({
  id: 'i1', feedId: 'f1', guid: 'g1', title: '一篇文章', link: null, summary: '摘要', contentHtml: null,
  publishedAt: null, fetchedAt: 0, status: 'seen', savedBookId: null, ...patch,
});
const handlers = {
  onOpenItem: vi.fn(), onOpenInbox: vi.fn(), onOpenBook: vi.fn(), onOpenSavedBook: vi.fn(),
};
const renderPane = (ids: { prevId?: string | null; nextId?: string | null } = {}) =>
  render(<FeedItemReaderPane itemId="i1" prevId={ids.prevId ?? null} nextId={ids.nextId ?? null} {...handlers} />);

beforeEach(() => {
  vi.clearAllMocks();
  state.feeds = [FEED];
  state.items = [item()];
  state.index = { byType: { question: [] }, byRel: new Map() } as unknown as WikiIndex;
  state.bubble = { showActionBar: false, visible: false };
  state.saveWithOrigin.mockResolvedValue({ bookId: 'book-1', created: true, prevStatus: 'seen' });
});

describe('正文面板的收录', () => {
  it('分裂按钮是实心主按钮，常显', () => {
    renderPane();
    const wrapper = screen.getByRole('button', { name: '收录' }).closest<HTMLElement>('[data-variant]')!;
    expect(wrapper).toHaveAttribute('data-variant', 'solid');
    expect(wrapper).not.toHaveClass('opacity-0');
    for (const button of screen.getAllByRole('button', { name: /^收录/ })) {
      expect(button).toHaveClass('bg-primary', 'hover:bg-primary/90');
      expect(button).not.toHaveClass('bg-primary/10');
    }
    expect(screen.getByRole('button', { name: '收录到…' })).toHaveClass('border-l-white/30');
  });

  it('「收录」收录到「待整理」并提示，按钮不再叫「收进资料库」', async () => {
    renderPane();
    expect(screen.queryByText(/收进资料库/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收录' }));
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    expect(state.saveWithOrigin).toHaveBeenCalledWith('i1');
    expect(state.toast.mock.calls[0][0]).toBe('已收录到「待整理」');
    expect(handlers.onOpenSavedBook).not.toHaveBeenCalled();
  });

  it('⌄ →「收录到主题…」打开放进主题弹窗', async () => {
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '收录到…' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '收录到主题…' }));
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toHaveTextContent('book-1');
  });

  it('已收录：「✓ 已收录到 X」按归属显示，点了开整屏阅读；面包屑、翻篇、删除还在', () => {
    state.items = [item({ status: 'saved', savedBookId: 'book-9' })];
    state.index = {
      byType: { question: [{ rel: 'questions/甲.md', title: '甲主题', bookIds: ['book-9'], linkNames: [] }] },
      byRel: new Map([['questions/甲.md', { rel: 'questions/甲.md', title: '甲主题' }]]),
    } as unknown as WikiIndex;
    renderPane();
    expect(screen.queryByRole('button', { name: '收录' })).not.toBeInTheDocument();
    const tag = screen.getByRole('button', { name: /已收录到/ });
    expect(tag).toHaveTextContent('已收录到 「甲主题」');
    fireEvent.click(tag);
    expect(handlers.onOpenBook).toHaveBeenCalledWith('book-9');
    expect(screen.getByRole('button', { name: '上一篇' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '忽略' })).not.toBeInTheDocument();
    expect(screen.getAllByText('少数派').length).toBeGreaterThan(0);
  });

  it('收录菜单或放进主题弹窗开着时，j/k、←/→ 不翻篇、空格不滚正文；关掉之后恢复', async () => {
    renderPane({ prevId: 'i0', nextId: 'i2' });
    const pane = screen.getByRole('button', { name: '上一篇' }).closest('[tabindex="-1"]') as HTMLElement;
    const press = (key: string) => fireEvent.keyDown(pane, { key });

    fireEvent.click(screen.getByRole('button', { name: '收录到…' }));
    await screen.findByRole('menuitem', { name: '收录到主题…' });
    for (const key of ['j', 'k', 'ArrowRight', 'ArrowLeft']) press(key);
    expect(press(' ')).toBe(false);
    expect(handlers.onOpenItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('menuitem', { name: '收录到主题…' }));
    await screen.findByRole('dialog', { name: '放进主题' });
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: '收录到主题…' })).not.toBeInTheDocument());
    for (const key of ['j', 'k', 'ArrowRight', 'ArrowLeft']) press(key);
    expect(press(' ')).toBe(false);
    expect(handlers.onOpenItem).not.toHaveBeenCalled();

    state.dialogClose();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放进主题' })).not.toBeInTheDocument());
    expect(press(' ')).toBe(true);
    press('j');
    expect(handlers.onOpenItem).toHaveBeenLastCalledWith('i2');
    press('ArrowLeft');
    expect(handlers.onOpenItem).toHaveBeenLastCalledWith('i0');
  });
});

describe('点空白收起选区工具栏', () => {
  beforeEach(() => {
    state.items = [item({ contentHtml: '<p>正文</p>' })];
    state.bubble = { showActionBar: true, visible: false, x: 100, y: 200, yBottom: 220, selectedText: '一句话' };
  });

  it('在正文容器上按下鼠标收起工具栏', () => {
    const { container } = renderPane();
    expect(screen.getByRole('button', { name: '翻译' })).toBeInTheDocument();
    fireEvent.mouseDown(container.querySelector('.relative.min-h-0.flex-1')!);
    expect(state.closeBubble).toHaveBeenCalled();
  });

  it('在工具栏上按下鼠标不收起', () => {
    renderPane();
    fireEvent.mouseDown(screen.getByRole('button', { name: '摘录' }));
    expect(state.closeBubble).not.toHaveBeenCalled();
  });
});

describe('正文面板的删除', () => {
  it('删除 = 置 ignored，toast 说清楚不会再出现并带撤销（恢复删除前的状态），删完回列表', async () => {
    state.items = [item({ status: 'unseen' })];
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(handlers.onOpenInbox).toHaveBeenCalledWith());
    expect(state.setItemsStatus).toHaveBeenCalledWith(['i1'], 'ignored');
    const [message, options] = state.toast.mock.calls[state.toast.mock.calls.length - 1] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe('已删除 1 条，不会再出现在订阅里');
    expect(options.action.label).toBe('撤销');
    options.action.onClick();
    await waitFor(() => expect(state.setItemsStatus).toHaveBeenLastCalledWith(['i1'], 'unseen'));
  });

  it('没删成（落库失败，store 已回滚并报错）就留在这一屏', async () => {
    state.setItemsStatus.mockResolvedValueOnce(false);
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(state.setItemsStatus).toHaveBeenCalled());
    await Promise.resolve();
    expect(handlers.onOpenInbox).not.toHaveBeenCalled();
    expect(state.toast).not.toHaveBeenCalled();
  });
});

describe('文档头（与资料阅读器同一只）', () => {
  it('一行文档头：源名 · 发布时间 · 时长；正文里不再写标题；右侧只有删除：没有阅读设置（正文是页面，字体跟页面走），也没有 ⤢（整页阅读不给专注）', () => {
    state.items = [item({ contentHtml: '<p>正文</p>', publishedAt: new Date(2026, 9, 10, 6, 48).getTime() })];
    renderPane();
    const head = document.querySelector<HTMLElement>('[data-reader-doc-head]')!;
    expect(head).toHaveTextContent('少数派 · 2026 年 10 月 10 日 06:48 · 1 分钟');
    // 标题只在面包屑末段（速递里是标签）
    expect(screen.getAllByText('一篇文章')).toHaveLength(1);
    const tools = within(head).getByRole('toolbar', { name: '阅读工具' });
    expect(within(tools).getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(within(tools).queryByRole('button', { name: '阅读设置' })).not.toBeInTheDocument();
    expect(within(tools).queryByRole('button', { name: '整屏阅读' })).not.toBeInTheDocument();
  });

  it('速递标签里给 focus：⤢ 进 / 出专注，专注时 Esc 退出', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <FeedItemReaderPane itemId="i1" prevId={null} nextId={null} embedded focus={{ focused: false, onToggle }} {...handlers} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '整屏阅读' }));
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<FeedItemReaderPane itemId="i1" prevId={null} nextId={null} embedded focus={{ focused: true, onToggle }} {...handlers} />);
    const exit = screen.getByRole('button', { name: '退出整屏阅读' });
    expect(exit).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(exit, { key: 'Escape' });
    expect(onToggle).toHaveBeenCalledTimes(2);
  });
});

describe('外刊整本', () => {
  const ISSUE = 'https://raw.githubusercontent.com/hehonghui/awesome-english-ebooks/master/01_economist/te_2026.11.28/TheEconomist.2026.11.28.epub';

  it('条目是一期 epub：不走文章正文（没有收录 / 删除那条文档头），下载失败给原因、重试和在浏览器里下载', async () => {
    state.items = [item({ title: 'The Economist 2026.11.28', link: ISSUE })];
    renderPane();
    expect(screen.queryByRole('button', { name: '收录' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    // 测试环境不是桌面端，下载直接失败
    expect(await screen.findByRole('alert')).toHaveTextContent('这一期打不开');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '在浏览器里下载' })).toBeInTheDocument();
  });
});
