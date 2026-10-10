/**
 * DigestWorkspace.test.tsx — 动态视图的标签栏：首标签是日期切换（‹ › 换天、不新开标签）、
 * 出处角标的请求开原文标签（标题取条目标题、可关）、同一条再点只切过去、窄屏不开标签走整页。
 * 速递正文与条目阅读换成桩，只看标签工作区本身。
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [
    { relPath: 'digests/2026-10-08.md', name: '2026-10-08.md', isDir: false },
    { relPath: 'digests/2026-10-09.md', name: '2026-10-09.md', isDir: false },
  ],
  readFile: async () => '',
  writeFile: async () => {},
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: Object.assign((select: (s: { books: never[] }) => unknown) => select({ books: [] }), { getState: () => ({ books: [] }) }),
}));
vi.mock('../DigestDocument', () => ({
  DigestDocument: ({ date }: { date: string }) => <div data-testid="digest">速递 {date}</div>,
}));
vi.mock('../FeedItemReaderPane', () => ({
  FeedItemReaderPane: ({ itemId, onOpenInbox }: { itemId: string; onOpenInbox: () => void }) => (
    <div data-testid="item">原文 {itemId}<button onClick={onOpenInbox}>删掉</button></div>
  ),
}));

import { localDate, monthDayLabel, shiftDate } from '@/services/digest/digestFile';
import { openFeedItemTab, useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { useInboxStore } from '@/stores/inboxStore';
import { DigestWorkspace } from '../DigestWorkspace';

function setWide(wide: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
}

const handlers = () => ({
  root: '/w', onOpenPage: vi.fn(), onOpenItemPage: vi.fn(), onOpenBook: vi.fn(), onOpenSavedBook: vi.fn(),
  onStart: vi.fn(), onShowItems: vi.fn(),
});

beforeEach(() => {
  localStorage.clear();
  useFeedTabRequestStore.setState({ request: null });
  useInboxStore.setState({
    items: [{ id: 'abc', feedId: 'f', guid: 'g', title: 'Kimi 开源权重', link: null, summary: null, contentHtml: null,
      publishedAt: null, fetchedAt: 1, status: 'unseen', savedBookId: null }],
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('DigestWorkspace', () => {
  it('首标签是「今天 信息速递」，‹ 换前一天只换内容不新开标签；› 到今天置灰', async () => {
    setWide(true);
    render(<DigestWorkspace {...handlers()} />);
    const today = localDate();
    const strip = screen.getByRole('tablist', { name: '页面标签' });
    expect(within(strip).getAllByRole('tab')).toHaveLength(1);
    expect(within(strip).getByRole('button', { name: '选择日期' })).toHaveTextContent(`${monthDayLabel(today)} 信息速递`);
    expect(screen.getByTestId('digest')).toHaveTextContent(today);
    expect(within(strip).getByRole('button', { name: '后一天' })).toBeDisabled();

    // 列出日期是异步的：等最早那天进来，‹ 才可点
    await vi.waitFor(() => expect(within(strip).getByRole('button', { name: '前一天' })).toBeEnabled());
    fireEvent.click(within(strip).getByRole('button', { name: '前一天' }));
    expect(screen.getByTestId('digest')).toHaveTextContent(shiftDate(today, -1));
    expect(within(strip).getAllByRole('tab')).toHaveLength(1);
  });

  it('角标请求开原文标签：标题是条目标题；同一条再点只切过去；关掉回到速递', () => {
    setWide(true);
    render(<DigestWorkspace {...handlers()} />);
    act(() => openFeedItemTab('abc'));
    const strip = screen.getByRole('tablist', { name: '页面标签' });
    const tabs = within(strip).getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toHaveTextContent('Kimi 开源权重');
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('item')).toHaveTextContent('原文 abc');
    expect(useFeedTabRequestStore.getState().request).toBeNull();

    fireEvent.mouseDown(tabs[0]);
    act(() => openFeedItemTab('abc'));
    expect(within(strip).getAllByRole('tab')).toHaveLength(2);
    expect(within(strip).getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('button', { name: '删掉' }));
    expect(within(strip).getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByTestId('digest')).toBeVisible();
  });

  it('窄屏不开标签：角标请求走整页条目阅读', () => {
    setWide(false);
    const props = handlers();
    render(<DigestWorkspace {...props} />);
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();
    act(() => openFeedItemTab('abc'));
    expect(props.onOpenItemPage).toHaveBeenCalledWith('abc');
  });
});
