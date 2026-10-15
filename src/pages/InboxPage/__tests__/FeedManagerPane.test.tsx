/**
 * FeedManagerPane.test.tsx — 发现页表格（发现页表格化方案 §3）：目录一行一个源（信源 / 分类 / 介绍 / 订阅）、
 * 没有分类标签行与「全部订阅」、页头「添加来源」「OPML」、工具条的搜索 / 分类 / 状态（默认「未订阅」）/ 语言 / 隐藏筛选与「重置 ×」、
 * 信源列的标记小标签与分类说明悬停、
 * 行内「+ 订阅」弹主题选择器选完即订、已订阅行「✓ 已订阅 · 主题名」+「取消订阅」、多选浮条（混选时各管各的、置灰规则）。
 *
 * 真渲染 FeedManagerPane；store、目录、feedActions 与添加来源弹窗打桩。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedFolder } from '@/services/feed/types';
import type { DirectoryCategory } from '@/services/feed/directory';
import { FeedManagerPane } from '../FeedManagerPane';

const state = vi.hoisted(() => ({
  feeds: [] as Feed[],
  folders: [] as FeedFolder[],
}));
const actions = vi.hoisted(() => ({
  followToTopic: vi.fn(async () => undefined),
  createTopicAndFollow: vi.fn(async () => undefined),
  unsubscribeFeeds: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock('@/stores/inboxStore', () => {
  const snapshot = () => ({ feeds: state.feeds, folders: state.folders });
  return {
    UNSUBSCRIBE_UNDO_MS: 6000,
    useInboxStore: Object.assign((select: (s: unknown) => unknown) => select(snapshot()), { getState: snapshot }),
  };
});
vi.mock('../feedActions', async importOriginal => ({
  ...(await importOriginal<typeof import('../feedActions')>()),
  ...actions,
}));
vi.mock('../AddSourceDialog', () => ({ AddSourceDialog: () => null }));
// 浮条外壳借自 FeedBulkBar，它连带的收录控件会一路引到 PDF 解析（jsdom 没有 DOMMatrix）；发现页用不到收录
vi.mock('../CollectControls', () => ({}));

const CATEGORIES: DirectoryCategory[] = [
  {
    id: 'tech', title: '科技', desc: '科技新闻与评论', feeds: [
      { title: '少数派', url: 'https://sspai.com/feed', lang: 'zh', desc: '数字生活' },
      { title: 'The Verge', url: 'https://theverge.com/rss', lang: 'en', desc: 'tech news', tags: ['paywall', 'frequent'] },
    ],
  },
  {
    id: 'design', title: '设计', feeds: [
      { title: 'Sidebar', url: 'https://sidebar.io/feed', lang: 'en', desc: '每日设计链接', tags: ['guarded'] },
      { title: '阮一峰', url: 'https://ruanyifeng.com/atom.xml', lang: 'zh', desc: '科技爱好者周刊' },
    ],
  },
];
vi.mock('@/services/feed/directory', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/feed/directory')>()),
  loadFeedDirectory: () => ({ version: 1, updatedAt: '2026-10-01', categories: CATEGORIES }),
  // 发现页读的是按界面语言本地化后的目录；测试固定中文，本地化等于原样
  loadLocalizedFeedDirectory: () => ({ version: 1, updatedAt: '2026-10-01', categories: CATEGORIES }),
}));

const feed = (id: string, title: string, url: string, patch: Partial<Feed> = {}): Feed => ({
  id, title, url, siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0,
  folderId: null, createdAt: 0, ...patch,
});

const renderPane = () => render(<FeedManagerPane onOpenInbox={vi.fn()} />);
const table = () => screen.getByRole('table', { name: '精选订阅源' });
/** 表体各行的信源名（按可见顺序） */
const rowTitles = () => within(table()).queryAllByRole('row').slice(1)
  .map(row => row.querySelectorAll('[role="cell"]')[1]?.querySelector('[title]')?.textContent ?? '')
  .filter(Boolean);
const rowOf = (title: string) => within(table()).getAllByRole('row').find(row => row.textContent?.includes(title))!;
const bar = () => screen.queryByRole('toolbar', { name: '批量操作' });
const checkedRows = () => screen.getAllByRole('checkbox', { name: /^选择/ }).filter(box => box.getAttribute('aria-checked') === 'true').length;
const tick = (title: string, shift = false) =>
  fireEvent.click(screen.getByRole('checkbox', { name: `选择${title}` }), { shiftKey: shift });
const openFilter = (label: RegExp) => fireEvent.click(screen.getByRole('button', { name: label }));

/** 订阅了其中两个源（少数派未分类、阮一峰在「博客」）：看已订阅行的用例用它，再 showAll 把默认的「未订阅」状态筛选取消 */
const subscribeTwo = () => {
  state.feeds = [
    feed('a', '少数派', 'https://sspai.com/feed'),
    feed('b', '阮一峰', 'https://ruanyifeng.com/atom.xml', { folderId: 'f1' }),
  ];
};
/** 状态筛选默认是「未订阅」：再点一下取消，看全部 */
const showAll = () => {
  openFilter(/^状态/);
  fireEvent.click(screen.getByRole('checkbox', { name: '未订阅' }));
};

beforeEach(() => {
  vi.clearAllMocks();
  state.folders = [{ id: 'f1', name: '博客', sortOrder: 0, createdAt: 0 }];
  // 默认一个都没订：状态筛选默认「未订阅」也能看到目录里的全部源
  state.feeds = [];
});

describe('表格', () => {
  it('目录一行一个源、按目录顺序；列：信源 / 分类 / 介绍 / 订阅；没有分类标签行与「全部订阅」，不报数', () => {
    renderPane();
    expect(within(table()).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['', '信源', '分类', '介绍', '订阅']);
    expect(rowTitles()).toEqual(['少数派', 'The Verge', 'Sidebar', '阮一峰']);
    expect(within(rowOf('Sidebar')).getByText('设计')).toBeInTheDocument();
    expect(within(rowOf('Sidebar')).getByText('每日设计链接')).toHaveAttribute('title', '每日设计链接');
    expect(screen.queryByRole('button', { name: /全部订阅/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^科技$/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ ?\/ ?\d+|个源|个启用/)).not.toBeInTheDocument();
  });

  it('信源列在名称后显示标记小标签（悬停看原因）；分类 chip 悬停看分类说明，没有说明就不挂', () => {
    renderPane();
    expect(within(rowOf('The Verge')).getByText('付费墙')).toHaveAttribute('title', '全文需要订阅该媒体');
    expect(within(rowOf('The Verge')).getByText('高频')).toHaveAttribute('title', '每周超过 50 篇，会占满收件箱');
    expect(within(rowOf('Sidebar')).getByText('可能拉不到')).toHaveAttribute('title', '站点开着人机验证，部分网络下拉取会失败');
    expect(within(rowOf('少数派')).queryByText(/付费墙|高频|公众号|可能拉不到|未验证/)).not.toBeInTheDocument();
    expect(within(rowOf('少数派')).getByText('科技')).toHaveAttribute('title', '科技新闻与评论');
    expect(within(rowOf('Sidebar')).getByText('设计')).not.toHaveAttribute('title');
  });

  it('页头保留「添加来源」「OPML」', () => {
    renderPane();
    expect(screen.getByRole('button', { name: '添加来源' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /OPML/ })).toBeInTheDocument();
  });

  it('已订阅行：「✓ 已订阅 · 主题名」，没归主题的报「未分类」；未订阅行只有「+ 订阅」', () => {
    subscribeTwo();
    renderPane();
    showAll();
    expect(rowOf('阮一峰')).toHaveTextContent('已订阅 ·博客');
    expect(rowOf('少数派')).toHaveTextContent('已订阅 ·未分类');
    expect(within(rowOf('The Verge')).getByRole('button', { name: '订阅：The Verge' })).toBeInTheDocument();
    expect(within(rowOf('The Verge')).queryByRole('button', { name: /取消订阅/ })).not.toBeInTheDocument();
  });
});

describe('工具条筛选', () => {
  it('搜索命中名称 / 介绍 / 分类名；出「重置 ×」，点了回到全部', () => {
    renderPane();
    const search = screen.getByRole('textbox', { name: '搜索' });
    expect(search).toHaveAttribute('placeholder', '搜索名称或介绍');
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: '周刊' } });
    expect(rowTitles()).toEqual(['阮一峰']);
    fireEvent.change(search, { target: { value: '科技' } });
    expect(rowTitles()).toEqual(['少数派', 'The Verge', '阮一峰']);
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(rowTitles()).toHaveLength(4);
  });

  it('分类多选：勾哪类留哪类，徽标报名字', () => {
    renderPane();
    openFilter(/^分类/);
    fireEvent.click(screen.getByRole('checkbox', { name: '设计' }));
    expect(rowTitles()).toEqual(['Sidebar', '阮一峰']);
    expect(screen.getByRole('button', { name: /^分类/ })).toHaveTextContent('分类设计');
  });

  it('状态：默认「未订阅」（不出「重置」）；再点同一个取消看全部，「重置」回到未订阅；可换「已订阅」', () => {
    subscribeTwo();
    renderPane();
    expect(screen.getByRole('button', { name: /^状态/ })).toHaveTextContent('状态未订阅');
    expect(rowTitles()).toEqual(['The Verge', 'Sidebar']);
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument();

    showAll();
    expect(rowTitles()).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(rowTitles()).toEqual(['The Verge', 'Sidebar']);

    openFilter(/^状态/);
    fireEvent.click(screen.getByRole('checkbox', { name: '已订阅' }));
    expect(rowTitles()).toEqual(['少数派', '阮一峰']);
  });

  it('语言：中文 / 英文，选完关弹层、徽标报语言名，再点同一个取消', async () => {
    renderPane();
    openFilter(/^语言/);
    fireEvent.click(screen.getByRole('checkbox', { name: '中文' }));
    expect(rowTitles()).toEqual(['少数派', '阮一峰']);
    expect(screen.getByRole('button', { name: /^语言/ })).toHaveTextContent('语言中文');
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: '英文' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '重置' })).toBeInTheDocument();
    openFilter(/^语言/);
    fireEvent.click(screen.getByRole('checkbox', { name: '中文' }));
    expect(rowTitles()).toHaveLength(4);
  });

  it('隐藏：勾上的标记，带它的源整条消失；多选不关弹层，徽标报名字，「清除筛选」复原', () => {
    renderPane();
    openFilter(/^隐藏/);
    fireEvent.click(screen.getByRole('checkbox', { name: '付费墙' }));
    expect(rowTitles()).toEqual(['少数派', 'Sidebar', '阮一峰']);
    fireEvent.click(screen.getByRole('checkbox', { name: '高频' }));
    expect(screen.getByRole('button', { name: /^隐藏/ })).toHaveTextContent('隐藏付费墙高频');
    expect(rowTitles()).toEqual(['少数派', 'Sidebar', '阮一峰']);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(rowTitles()).toHaveLength(4);
  });

  it('「重置 ×」连语言、隐藏一起清掉', () => {
    renderPane();
    openFilter(/^语言/);
    fireEvent.click(screen.getByRole('checkbox', { name: '英文' }));
    openFilter(/^隐藏/);
    fireEvent.click(screen.getByRole('checkbox', { name: '付费墙' }));
    expect(rowTitles()).toEqual(['Sidebar']);
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(rowTitles()).toHaveLength(4);
  });

  it('没有匹配：空态「没有匹配的源，换个词试试。」+「重置筛选」', () => {
    renderPane();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '不存在' } });
    expect(screen.getByText('没有匹配的源，换个词试试。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }));
    expect(rowTitles()).toHaveLength(4);
  });
});

describe('行内订阅 / 取消订阅', () => {
  it('「+ 订阅」弹主题选择器（带提示），选了主题就订进去', async () => {
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '订阅：The Verge' }));
    expect(screen.getByText('订阅到哪个分类')).toBeInTheDocument();
    for (const option of screen.getAllByRole('option')) expect(option).toHaveAttribute('data-checked', 'false');
    fireEvent.click(screen.getByRole('option', { name: '博客' }));
    expect(actions.followToTopic).toHaveBeenCalledWith([CATEGORIES[0].feeds[1]], 'f1');
    await waitFor(() => expect(screen.queryByText('订阅到哪个分类')).not.toBeInTheDocument());
  });

  it('选择器里新建主题：createTopicAndFollow', () => {
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: '订阅：Sidebar' }));
    fireEvent.change(screen.getByRole('textbox', { name: '搜索或新建分类' }), { target: { value: '设计灵感' } });
    fireEvent.click(screen.getByRole('option', { name: '新建分类「设计灵感」' }));
    expect(actions.createTopicAndFollow).toHaveBeenCalledWith([CATEGORIES[1].feeds[0]], '设计灵感');
  });

  it('已订阅行「取消订阅」：不弹确认，直接交给 unsubscribeFeeds', () => {
    subscribeTwo();
    renderPane();
    showAll();
    fireEvent.click(screen.getByRole('button', { name: '取消订阅：少数派' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(actions.unsubscribeFeeds).toHaveBeenCalledWith([state.feeds[0]]);
  });
});

describe('多选浮条', () => {
  it('表头全选当前可见行（部分选中显示横杠）；Shift 连选；浮条不报数，× 清掉', () => {
    renderPane();
    const all = screen.getByRole('checkbox', { name: '全选' });
    tick('少数派');
    expect(all).toHaveAttribute('data-indeterminate');
    tick('Sidebar', true);
    expect(checkedRows()).toBe(3);
    expect(bar()).not.toHaveTextContent(/已选|\d/);
    fireEvent.click(all);
    expect(checkedRows()).toBe(4);
    fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
    expect(bar()).not.toBeInTheDocument();
  });

  it('混选：「订阅到…」只订未订阅的（提示已订阅的会跳过），「取消订阅」只取消已订阅的；做完清空选择', async () => {
    subscribeTwo();
    renderPane();
    showAll();
    tick('少数派');
    tick('The Verge');
    tick('Sidebar');
    fireEvent.click(within(bar()!).getByRole('button', { name: '订阅到…' }));
    expect(screen.getByText('订阅到哪个分类（已订阅的会跳过）')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '未分类' }));
    expect(actions.followToTopic).toHaveBeenCalledWith([CATEGORIES[0].feeds[1], CATEGORIES[1].feeds[0]], null);
    await waitFor(() => expect(bar()).not.toBeInTheDocument());

    tick('少数派');
    tick('阮一峰');
    tick('The Verge');
    fireEvent.click(within(bar()!).getByRole('button', { name: '取消订阅' }));
    expect(actions.unsubscribeFeeds).toHaveBeenCalledWith([state.feeds[0], state.feeds[1]]);
    expect(bar()).not.toBeInTheDocument();
  });

  it('全是已订阅 →「订阅到…」置灰；全是未订阅 →「取消订阅」置灰', () => {
    subscribeTwo();
    renderPane();
    showAll();
    tick('少数派');
    tick('阮一峰');
    expect(within(bar()!).getByRole('button', { name: '订阅到…' })).toBeDisabled();
    expect(within(bar()!).getByRole('button', { name: '取消订阅' })).toBeEnabled();
    fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));

    tick('The Verge');
    expect(within(bar()!).getByRole('button', { name: '订阅到…' })).toBeEnabled();
    expect(within(bar()!).getByRole('button', { name: '取消订阅' })).toBeDisabled();
  });

  it('改筛选清掉勾选', () => {
    renderPane();
    tick('少数派');
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '少' } });
    expect(bar()).not.toBeInTheDocument();
  });
});
