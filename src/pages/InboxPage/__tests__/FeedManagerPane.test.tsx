/**
 * FeedManagerPane.test.tsx — 发现页：默认打开第一个分类、「已订阅」表格（出身小字与文件夹下拉）、
 * 分类卡片的订阅 / 取消订阅确认、搜索时高亮跳到第一个有命中的标签。
 *
 * 真渲染 FeedManagerPane 与 DeleteFeedDialog；store、目录、添加来源弹窗与收录控件打桩。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder } from '@/services/feed/types';
import type { DirectoryCategory } from '@/services/feed/directory';
import { FeedManagerPane } from '../FeedManagerPane';

const state = vi.hoisted(() => ({
  feeds: [] as Feed[],
  folders: [] as FeedFolder[],
  updateFeed: vi.fn(async () => {}),
  markFeedSeen: vi.fn(async () => {}),
  deleteFeed: vi.fn(async () => {}),
  moveFeedToFolder: vi.fn(async () => {}),
  followDirectoryFeeds: vi.fn(async (list: unknown[]) => list.length),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/inboxStore', () => {
  const snapshot = () => ({
    feeds: state.feeds, folders: state.folders,
    updateFeed: state.updateFeed, markFeedSeen: state.markFeedSeen, deleteFeed: state.deleteFeed,
    moveFeedToFolder: state.moveFeedToFolder, followDirectoryFeeds: state.followDirectoryFeeds,
  });
  return {
    useInboxStore: Object.assign((select: (s: unknown) => unknown) => select(snapshot()), { getState: snapshot }),
  };
});
vi.mock('../AddSourceDialog', () => ({ AddSourceDialog: () => null }));
// 头像从 InboxItemRow 取，它连带的收录控件会一路拖进书库 store，这里用不上
vi.mock('../CollectControls', () => ({ CollectSplitButton: () => null, SavedTag: () => null }));

const CATEGORIES: DirectoryCategory[] = [
  {
    id: 'tech', title: '科技', feeds: [
      { title: '少数派', url: 'https://sspai.com/feed', lang: 'zh', desc: '数字生活' },
      { title: 'The Verge', url: 'https://theverge.com/rss', lang: 'en', desc: 'tech news' },
    ],
  },
  {
    id: 'design', title: '设计', feeds: [
      { title: 'Sidebar', url: 'https://sidebar.io/feed', lang: 'en', desc: '每日设计链接' },
    ],
  },
];
vi.mock('@/services/feed/directory', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/feed/directory')>()),
  loadFeedDirectory: () => ({ version: 1, updatedAt: '2026-10-01', categories: CATEGORIES }),
}));

const feed = (id: string, title: string, url: string, patch: Partial<Feed> = {}): Feed => ({
  id, title, url, siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0,
  folderId: null, createdAt: 0, ...patch,
});

const chip = (name: RegExp) => screen.getByRole('button', { name });
const isActive = (el: HTMLElement) => el.className.includes('bg-accent ');
/** base-ui 的 Select 只认高亮着的选项：先把指针移上去高亮，再点。 */
const pick = async (option: HTMLElement) => {
  fireEvent.pointerMove(option, { pointerType: 'mouse' });
  fireEvent.mouseMove(option);
  await waitFor(() => expect(option).toHaveAttribute('data-highlighted'));
  fireEvent.click(option);
};
const renderPane = () => render(<FeedManagerPane onOpenInbox={vi.fn()} />);

beforeEach(() => {
  vi.clearAllMocks();
  state.folders = [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }];
  state.feeds = [
    feed('a', '少数派', 'https://sspai.com/feed'),
    feed('b', '阮一峰', 'https://ruanyifeng.com/atom.xml', { folderId: 'f1' }),
  ];
});

describe('标签行', () => {
  it('默认选中第一个分类，没有「我的导入」；已订阅标签报全部源数', () => {
    renderPane();
    expect(screen.queryByText(/我的导入/)).not.toBeInTheDocument();
    expect(chip(/已订阅 · 2/)).toBeInTheDocument();
    expect(isActive(chip(/科技 · 1\/2/))).toBe(true);
    expect(isActive(chip(/已订阅 · 2/))).toBe(false);
    expect(screen.getByText('已订阅 1 / 2')).toBeInTheDocument();
  });

  it('搜索时高亮跳到第一个有命中的标签，没命中的灰掉', () => {
    renderPane();
    const search = screen.getByRole('textbox', { name: '搜索订阅源' });
    fireEvent.change(search, { target: { value: '每日设计' } });
    expect(isActive(chip(/设计 · 0\/1/))).toBe(true);
    expect(chip(/科技/)).toBeDisabled();
    expect(chip(/已订阅 · 2/)).toBeDisabled();

    fireEvent.change(search, { target: { value: '阮一峰' } });
    expect(isActive(chip(/已订阅 · 2/))).toBe(true);
    expect(screen.getByText('命中 1 个源')).toBeInTheDocument();
  });
});

describe('「已订阅」表格', () => {
  it('列出全部源：目录内的写分类名，自加的写「自行添加」', () => {
    renderPane();
    fireEvent.click(chip(/已订阅 · 2/));
    expect(screen.getByText('文件夹')).toBeInTheDocument();
    expect(screen.getByText('2 个源 · 2 个启用')).toBeInTheDocument();
    expect(screen.getByText('科技')).toBeInTheDocument();
    expect(screen.getByText('自行添加')).toBeInTheDocument();
  });

  it('改文件夹调 moveFeedToFolder，选「未归类」传 null', async () => {
    renderPane();
    fireEvent.click(chip(/已订阅 · 2/));

    const trigger = screen.getByRole('combobox', { name: '文件夹：少数派' });
    expect(trigger).toHaveTextContent('未归类');
    fireEvent.click(trigger);
    await pick(await screen.findByRole('option', { name: '博客' }));
    await waitFor(() => expect(state.moveFeedToFolder).toHaveBeenCalledWith('a', 'f1'));

    const second = screen.getByRole('combobox', { name: '文件夹：阮一峰' });
    expect(second).toHaveTextContent('博客');
    fireEvent.click(second);
    await pick(await screen.findByRole('option', { name: '未归类' }));
    await waitFor(() => expect(state.moveFeedToFolder).toHaveBeenCalledWith('b', null));
  });
});

describe('分类卡片', () => {
  it('未订阅的点「订阅」调 followDirectoryFeeds', async () => {
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '订阅：The Verge' }));
    await waitFor(() => expect(state.followDirectoryFeeds).toHaveBeenCalledWith([CATEGORIES[0].feeds[1]]));
    expect(state.toast.success).toHaveBeenCalledWith('已订阅《The Verge》');
  });

  it('已订阅的点「已订阅」先弹取消订阅确认，确认后才删', async () => {
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '已订阅：少数派' }));
    expect(state.deleteFeed).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('取消订阅《少数派》？');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消订阅' }));
    await waitFor(() => expect(state.deleteFeed).toHaveBeenCalledWith('a'));
  });
});
