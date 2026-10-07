/**
 * FeedManagerPane.test.tsx — 发现页：只有目录分类（「已订阅」标签与表格已退役）、默认打开第一个分类、
 * 页头「添加来源」「OPML」、分类卡片的订阅 / 取消订阅确认、搜索时高亮跳到第一个有命中的分类。
 *
 * 真渲染 FeedManagerPane 与 DeleteFeedDialog；store、目录与添加来源弹窗打桩。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder } from '@/services/feed/types';
import type { DirectoryCategory } from '@/services/feed/directory';
import { FeedManagerPane } from '../FeedManagerPane';

const state = vi.hoisted(() => ({
  feeds: [] as Feed[],
  folders: [] as FeedFolder[],
  deleteFeed: vi.fn(async () => {}),
  followDirectoryFeeds: vi.fn(async (list: unknown[]) => list.length),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/inboxStore', () => {
  const snapshot = () => ({
    feeds: state.feeds, folders: state.folders,
    deleteFeed: state.deleteFeed, deleteFeeds: vi.fn(), followDirectoryFeeds: state.followDirectoryFeeds,
  });
  return {
    useInboxStore: Object.assign((select: (s: unknown) => unknown) => select(snapshot()), { getState: snapshot }),
  };
});
vi.mock('../AddSourceDialog', () => ({ AddSourceDialog: () => null }));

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
  it('只有目录分类，默认选中第一个；没有「已订阅」标签与表格，也没有「我的导入」；标签和标题都不报数', () => {
    renderPane();
    expect(screen.queryByText(/我的导入/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^已订阅$/ })).not.toBeInTheDocument();
    expect(screen.queryByText('拉取频率')).not.toBeInTheDocument();
    expect(screen.queryByText('自行添加')).not.toBeInTheDocument();
    expect(isActive(chip(/^科技$/))).toBe(true);
    expect(isActive(chip(/^设计$/))).toBe(false);
    expect(screen.queryByText(/\d+ ?\/ ?\d+|个源|个启用/)).not.toBeInTheDocument();
  });

  it('页头保留「添加来源」「OPML」', () => {
    renderPane();
    expect(screen.getByRole('button', { name: '添加来源' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /OPML/ })).toBeInTheDocument();
  });

  it('搜索时高亮跳到第一个有命中的分类，没命中的灰掉', () => {
    renderPane();
    const search = screen.getByRole('textbox', { name: '搜索订阅源' });
    fireEvent.change(search, { target: { value: '每日设计' } });
    expect(isActive(chip(/^设计$/))).toBe(true);
    expect(chip(/科技/)).toBeDisabled();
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
