/**
 * AddSourcePanel.test.tsx — 「添加订阅源」面板：精选目录（分类徽标单选、搜索、卡片订阅 / 已订阅）与粘贴网址的识别
 * （回车立刻识别、停手半秒自动识别；预览卡订阅进所选分类；已订阅「去看看」；候选；没找到「导入为资料」）。
 * 打关键词时目录下面的苹果播客搜索结果（停手半秒再搜、订阅 / 已订阅、没搜到不出这一组）。
 * 识别本身（previewFeed）与播客搜索（searchPodcasts）打桩，只看面板怎么呈现；inboxStore 换成同形的小 zustand store。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed } from '@/services/feed/types';
import type { FeedPreview } from '@/services/feed/previewFeed';
import type { PodcastSearchResult } from '@/services/feed/podcastSearch';
import { useInboxStore } from '@/stores/inboxStore';
import { AddSourcePanel } from '../AddSourcePanel';

const state = vi.hoisted(() => ({
  preview: vi.fn(async (_input: string): Promise<FeedPreview> => ({ kind: 'none' })),
  searchPodcasts: vi.fn(async (_term: string): Promise<PodcastSearchResult[]> => []),
  addFeed: vi.fn(async (url: string) => ({ id: 'new', title: `源 ${url}` })),
  followDirectoryFeeds: vi.fn(async () => ['n1']),
  unsubscribeFeeds: vi.fn(() => vi.fn()),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/services/feed/previewFeed', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/feed/previewFeed')>()),
  previewFeed: state.preview,
}));
vi.mock('@/services/feed/podcastSearch', () => ({ searchPodcasts: state.searchPodcasts }));
vi.mock('@/stores/inboxStore', async () => {
  const { create } = await import('zustand');
  const useInboxStore = create<Record<string, unknown>>(() => ({
    feeds: [], folders: [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }],
    addFeed: state.addFeed,
    createFolder: vi.fn(async (name: string) => ({ id: `new-${name}`, name, sortOrder: 9, createdAt: 0 })),
    importFeeds: vi.fn(async () => []),
    followDirectoryFeeds: state.followDirectoryFeeds,
    unsubscribeFeeds: state.unsubscribeFeeds,
    deleteFeeds: vi.fn(async () => {}),
  }));
  return { useInboxStore, UNSUBSCRIBE_UNDO_MS: 6000 };
});

const feed = (id: string, title: string, url: string): Feed => ({
  id, title, url, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true, etag: null, lastModified: null,
  lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
});

const handlers = { onOpenChange: vi.fn(), onFocusFeed: vi.fn(), onImportUrl: vi.fn() };
const renderPanel = () => render(<AddSourcePanel open {...handlers} />);
const input = () => screen.getByRole('textbox', { name: '粘贴网址或搜索推荐的源' });
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const enter = () => fireEvent.keyDown(input(), { key: 'Enter' });
const badges = () => within(screen.getByRole('group', { name: '推荐源分类' }));

beforeEach(() => {
  vi.clearAllMocks();
  useInboxStore.setState({ feeds: [] });
});
afterEach(() => { vi.useRealTimers(); });

describe('精选目录', () => {
  it('默认「全部」：列出目录里的源，介绍后带分类名；点分类徽标只看这一类、不再带分类名', () => {
    renderPanel();
    expect(badges().getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Apple Machine Learning Research')).toBeInTheDocument();
    expect(screen.getAllByText(/· AI 前沿/).length).toBeGreaterThan(0);

    fireEvent.click(badges().getByRole('button', { name: '软件工程' }));
    expect(badges().getByRole('button', { name: '软件工程' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Julia Evans')).toBeInTheDocument();
    expect(screen.queryByText('Apple Machine Learning Research')).not.toBeInTheDocument();
    expect(screen.queryByText(/· 软件工程/)).not.toBeInTheDocument();
  });

  it('打关键词：标出「推荐源里匹配」并筛卡片；没有匹配时提示粘贴网址；不报数量', () => {
    renderPanel();
    type('Julia');
    expect(screen.getByText('推荐源里匹配「Julia」的')).toBeInTheDocument();
    expect(screen.getByText('Julia Evans')).toBeInTheDocument();
    type('完全对不上的词');
    expect(screen.getByText('推荐源里没有找到「完全对不上的词」')).toBeInTheDocument();
    expect(screen.getByText('有它的网址的话，直接粘贴到上面就能添加')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d+\s*(个|条|项)/);
  });

  it('订过的显示「已订阅」，点了取消订阅；没订的「订阅」选分类即订进去', async () => {
    useInboxStore.setState({ feeds: [feed('j', 'Julia Evans', 'https://jvns.ca/atom.xml')] });
    renderPanel();
    type('Julia');
    fireEvent.click(screen.getByRole('button', { name: '取消订阅：Julia Evans' }));
    expect(state.unsubscribeFeeds).toHaveBeenCalledWith(['j']);

    type('Pragmatic');
    fireEvent.click(screen.getByRole('button', { name: '订阅：The Pragmatic Engineer' }));
    fireEvent.click(await screen.findByRole('option', { name: /博客/ }));
    await waitFor(() => expect(state.followDirectoryFeeds).toHaveBeenCalledWith(
      [expect.objectContaining({ title: 'The Pragmatic Engineer' })], 'f1',
    ));
  });
});

describe('粘贴网址', () => {
  it('回车立刻识别；识别到一个出预览卡（名称、网站、最近文章），订阅进所选分类', async () => {
    state.preview.mockResolvedValueOnce({
      kind: 'feed', feedUrl: 'https://a.com/feed', title: '甲博客', siteUrl: 'https://www.a.com', items: [
        { title: '第一篇', publishedAt: Date.now() - 3600_000 },
        { title: '第二篇', publishedAt: null },
      ],
    });
    renderPanel();
    type('a.com');
    expect(screen.queryByRole('group', { name: '推荐源分类' })).not.toBeInTheDocument();
    enter();
    expect(state.preview).toHaveBeenCalledWith('a.com');
    expect(await screen.findByText('甲博客')).toBeInTheDocument();
    expect(screen.getByText('a.com')).toBeInTheDocument();
    expect(screen.getByText('第一篇')).toBeInTheDocument();
    expect(screen.getByText('第二篇')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '订阅：甲博客' }));
    fireEvent.click(await screen.findByRole('option', { name: /未分类/ }));
    await waitFor(() => expect(state.addFeed).toHaveBeenCalledWith('https://a.com/feed', null));
    expect(state.toast.success).toHaveBeenCalled();
  });

  it('停手半秒自动识别，打字途中不识别', async () => {
    vi.useFakeTimers();
    renderPanel();
    type('https://b.com');
    act(() => { vi.advanceTimersByTime(300); });
    expect(state.preview).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(300); });
    expect(state.preview).toHaveBeenCalledWith('https://b.com');
    expect(screen.getByText('正在识别这个网址…')).toBeInTheDocument();
  });

  it('已经订过：「已订阅」+「去看看」回动态只看它并关面板', async () => {
    useInboxStore.setState({ feeds: [feed('a', '甲博客', 'https://a.com/feed')] });
    state.preview.mockResolvedValueOnce({ kind: 'feed', feedUrl: 'https://a.com/feed', title: '甲博客', siteUrl: null, items: [] });
    renderPanel();
    type('https://a.com');
    enter();
    fireEvent.click(await screen.findByRole('button', { name: '去看看' }));
    expect(handlers.onOpenChange).toHaveBeenCalledWith(false);
    expect(handlers.onFocusFeed).toHaveBeenCalledWith('a');
  });

  it('好几个订阅源：列出候选各自订阅', async () => {
    state.preview.mockResolvedValueOnce({
      kind: 'choices', candidates: [{ url: 'https://a.com/posts.xml', title: '文章' }, { url: 'https://a.com/comments.xml', title: '评论' }],
    });
    renderPanel();
    type('https://a.com');
    enter();
    expect(await screen.findByText('这个网站有好几个订阅源，挑你想要的')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '订阅：文章' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '订阅：评论' })).toBeInTheDocument();
  });

  it('没找到：说明 +「导入为资料」把网址交出去并关面板', async () => {
    renderPanel();
    type('https://a.com/some-article');
    enter();
    expect(await screen.findByText('这个网址没找到订阅源')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '导入为资料' }));
    expect(handlers.onOpenChange).toHaveBeenCalledWith(false);
    expect(handlers.onImportUrl).toHaveBeenCalledWith('https://a.com/some-article');
  });
});

describe('播客搜索', () => {
  const LEX: PodcastSearchResult = {
    feedUrl: 'https://lexfridman.com/feed/podcast/', title: 'Lex Fridman Podcast', author: 'Lex Fridman',
    artworkUrl: 'https://is1-ssl.mzstatic.com/l/100x100bb.jpg', genre: 'Technology', episodeCount: 500,
  };
  const SANWUHUAN: PodcastSearchResult = {
    feedUrl: 'https://proxy.wavpub.com/35huan.xml', title: '三五环', author: '刘飞Lufy', artworkUrl: null, genre: '科技', episodeCount: 231,
  };

  it('打关键词停手半秒才搜；目录下面出「播客」一组：节目名、作者 · 集数，点订阅选分类即订', async () => {
    vi.useFakeTimers();
    state.searchPodcasts.mockResolvedValueOnce([LEX]);
    renderPanel();
    type('Lex');
    expect(state.searchPodcasts).not.toHaveBeenCalled();
    expect(screen.getByText('正在搜索苹果播客…')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(500); });
    vi.useRealTimers();
    expect(state.searchPodcasts).toHaveBeenCalledWith('Lex', expect.anything());
    const group = within(await screen.findByRole('region', { name: '播客' }));
    expect(group.getByText('Lex Fridman Podcast')).toBeInTheDocument();
    expect(group.getByText('Lex Fridman · 500 集')).toBeInTheDocument();

    fireEvent.click(group.getByRole('button', { name: '订阅：Lex Fridman Podcast' }));
    fireEvent.click(await screen.findByRole('option', { name: /博客/ }));
    await waitFor(() => expect(state.addFeed).toHaveBeenCalledWith('https://lexfridman.com/feed/podcast/', 'f1'));
  });

  it('订过的显示「已订阅」；目录没匹配时「没找到」照常说，播客照常列', async () => {
    useInboxStore.setState({ feeds: [feed('s1', '三五环', 'https://proxy.wavpub.com/35huan.xml')] });
    state.searchPodcasts.mockResolvedValueOnce([SANWUHUAN]);
    renderPanel();
    type('三五环');
    expect(screen.getByText('推荐源里没有找到「三五环」')).toBeInTheDocument();
    const group = within(await screen.findByRole('region', { name: '播客' }, { timeout: 2000 }));
    expect(group.getByRole('button', { name: '取消订阅：三五环' })).toBeInTheDocument();
  });

  it('没搜到或接口失败：这一组不出现，不弹报错；粘贴网址时不搜', async () => {
    state.searchPodcasts.mockRejectedValueOnce(new Error('offline'));
    renderPanel();
    type('完全对不上的词');
    await waitFor(() => expect(state.searchPodcasts).toHaveBeenCalled(), { timeout: 2000 });
    await waitFor(() => expect(screen.queryByText('正在搜索苹果播客…')).not.toBeInTheDocument());
    expect(screen.queryByRole('region', { name: '播客' })).not.toBeInTheDocument();
    expect(state.toast.error).not.toHaveBeenCalled();

    state.searchPodcasts.mockClear();
    type('https://a.com');
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(state.searchPodcasts).not.toHaveBeenCalled();
  });
});
