/**
 * DigestWorkspace.test.tsx — 每日速递的标签栏：宿主标签藏起来当速递目录（全关掉就落回它）、日期标签按天开（同一天只开一个、可关）、
 * 今天这一期一天自动开一次、页头日历拿到的状态（有哪些日子 / 开着哪些 / 在看哪天）、
 * 出处角标的请求开原文标签（标题取条目标题、可关）、窄屏不开标签（日历原地换天、角标走整页）。
 * 速递正文与条目阅读换成桩，只看标签工作区本身。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => ({ dates: [] as string[] }));

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => files.dates.map(date => ({ relPath: `digests/${date}.md`, name: `${date}.md`, isDir: false })),
  readFile: async () => '今日总结：几条值得看的更新。[[feed:abc]]\n\n## 科技\n\n正文。',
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
import type { DigestCalendarState } from '../DigestCalendar';
import { DigestWorkspace } from '../DigestWorkspace';

function setWide(wide: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
}

const handlers = () => ({
  root: '/w', onOpenPage: vi.fn(), onOpenItemPage: vi.fn(), onOpenBook: vi.fn(), onOpenSavedBook: vi.fn(),
  onStart: vi.fn(), onShowItems: vi.fn(), onCalendarChange: vi.fn(),
});

const today = localDate();
const yesterday = shiftDate(today, -1);
const twoDaysAgo = shiftDate(today, -2);
/** 没开标签时标签条整条不画 */
const tabs = () => {
  const strip = screen.queryByRole('tablist', { name: '页面标签' });
  return strip ? within(strip).queryAllByRole('tab') : [];
};
/** onCalendarChange 最近一次报上来的 */
const lastCalendar = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[fn.mock.calls.length - 1][0] as DigestCalendarState;

beforeEach(() => {
  localStorage.clear();
  files.dates = [twoDaysAgo, yesterday];
  useFeedTabRequestStore.setState({ request: null });
  useInboxStore.setState({
    items: [{ id: 'abc', feedId: 'f', guid: 'g', title: 'Kimi 开源权重', link: null, summary: null, contentHtml: null,
      publishedAt: null, fetchedAt: 1, status: 'unseen', savedBookId: null }],
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('DigestWorkspace', () => {
  it('没开标签时是速递目录（宿主标签不画）：最新一期一张卡、往期一行一期；点一期开成日期标签，同一天只开一个，关掉落回目录', async () => {
    setWide(true);
    const props = handlers();
    render(<DigestWorkspace {...props} />);
    expect(tabs()).toHaveLength(0);
    expect(await screen.findByRole('heading', { level: 1, name: '每日速递' })).toBeInTheDocument();
    const card = screen.getByRole('button', { name: new RegExp(`^${monthDayLabel(yesterday)} 速递`) });
    await waitFor(() => expect(card).toHaveTextContent('今日总结：几条值得看的更新。'));
    expect(card).not.toHaveTextContent('feed:');
    expect(screen.getByRole('button', { name: new RegExp(`^${monthDayLabel(twoDaysAgo)}`) })).toBeInTheDocument();

    fireEvent.click(card);
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveTextContent(`${monthDayLabel(yesterday)} 速递`);
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('digest')).toHaveTextContent(yesterday);

    // 页头日历：开着哪天、在看哪天；再点同一天只切过去
    await waitFor(() => expect(lastCalendar(props.onCalendarChange)).toMatchObject({
      dates: [twoDaysAgo, yesterday], openDates: [yesterday], activeDate: yesterday,
    }));
    act(() => lastCalendar(props.onCalendarChange).onPick(twoDaysAgo));
    act(() => lastCalendar(props.onCalendarChange).onPick(yesterday));
    expect(tabs().map(tab => tab.textContent)).toEqual([`${monthDayLabel(yesterday)} 速递`, `${monthDayLabel(twoDaysAgo)} 速递`]);

    for (const tab of tabs()) {
      fireEvent.click(within(tab).getByRole('button', { name: /^关闭/ }));
    }
    expect(tabs()).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1, name: '每日速递' })).toBeInTheDocument();
  });

  it('今天这一期生成了就自动开一次；关掉之后不再强开', async () => {
    setWide(true);
    files.dates = [yesterday, today];
    const first = render(<DigestWorkspace {...handlers()} />);
    await waitFor(() => expect(tabs()).toHaveLength(1));
    expect(tabs()[0]).toHaveTextContent(`${monthDayLabel(today)} 速递`);
    expect(screen.getByTestId('digest')).toHaveTextContent(today);
    fireEvent.click(within(tabs()[0]).getByRole('button', { name: /^关闭/ }));
    first.unmount();

    render(<DigestWorkspace {...handlers()} />);
    expect(await screen.findByRole('heading', { level: 1, name: '每日速递' })).toBeInTheDocument();
    expect(tabs()).toHaveLength(0);
  });

  it('一期速递都没有时目录位置显示开启引导', async () => {
    setWide(true);
    files.dates = [];
    render(<DigestWorkspace {...handlers()} />);
    expect(await screen.findByTestId('digest')).toHaveTextContent(today);
    expect(screen.queryByRole('heading', { level: 1, name: '每日速递' })).toBeNull();
  });

  it('角标请求开原文标签：标题是条目标题；同一条再点只切过去；关掉回到目录', async () => {
    setWide(true);
    render(<DigestWorkspace {...handlers()} />);
    await screen.findByRole('heading', { level: 1, name: '每日速递' });
    act(() => openFeedItemTab('abc'));
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveTextContent('Kimi 开源权重');
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('item')).toHaveTextContent('原文 abc');
    expect(useFeedTabRequestStore.getState().request).toBeNull();

    act(() => openFeedItemTab('abc'));
    expect(tabs()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '删掉' }));
    expect(tabs()).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1, name: '每日速递' })).toBeVisible();
  });

  it('窄屏不开标签：显示今天，日历原地换天；角标请求走整页条目阅读', async () => {
    setWide(false);
    const props = handlers();
    render(<DigestWorkspace {...props} />);
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();
    expect(screen.getByTestId('digest')).toHaveTextContent(today);
    await waitFor(() => expect(lastCalendar(props.onCalendarChange).dates).toEqual([twoDaysAgo, yesterday]));
    act(() => lastCalendar(props.onCalendarChange).onPick(twoDaysAgo));
    expect(screen.getByTestId('digest')).toHaveTextContent(twoDaysAgo);
    expect(lastCalendar(props.onCalendarChange).activeDate).toBe(twoDaysAgo);

    act(() => openFeedItemTab('abc'));
    expect(props.onOpenItemPage).toHaveBeenCalledWith('abc');
  });
});
