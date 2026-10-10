import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useInboxStore } from '@/stores/inboxStore';
import { readRecent } from '@/services/recent/recentStore';

const TOPIC = 'questions/topic.md';

const state = vi.hoisted(() => ({
  dirty: false,
  root: '/wiki',
  indexedRoot: '/wiki',
  loading: false,
  error: null as string | null,
  index: (() => {
    const page = { rel: 'questions/topic.md', type: 'question', title: '固定的主题', status: '部分回答', mtimeMs: 1, bookIds: [], linkNames: [] };
    return { byType: { question: [page], output: [{}] }, byRel: new Map([[page.rel, page]]), readFailures: [] as string[] };
  })(),
  confirm: vi.fn(async () => false),
  /** 宽屏（有主题工作区标签页）：归了主题的书落到主题页的专注态 */
  wide: false,
  markOpened: vi.fn(),
  enterReading: vi.fn(),
  loadBooks: vi.fn(async () => {}),
  /** 每本书的阅读壳挂载次数：验「只换位置不重挂」 */
  readerMounts: new Map<string, number>(),
}));

// 进入阅读的副作用：透传真实实现（照样落到 markOpened），只多记一笔调用
vi.mock('@/services/library/enterReading', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services/library/enterReading')>();
  return {
    enterReading: (bookId: string) => {
      state.enterReading(bookId);
      actual.enterReading(bookId);
    },
  };
});

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: Object.assign(
    (select: (s: typeof state) => unknown) => select(state),
    { getState: () => state },
  ),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: Object.assign(
    (select: (s: typeof state) => unknown) => select(state),
    { getState: () => state },
  ),
}));
vi.mock('@/stores/bookStore', () => {
  const books = [
    { id: 'book-1', title: '测试书', format: 'epub', firstOpenedAt: 1 },
    { id: 'book-2', title: '第二本', format: 'epub', firstOpenedAt: 1 },
  ];
  const store = { books, loaded: true, markOpened: state.markOpened, loadBooks: state.loadBooks };
  return { useBookStore: Object.assign(
    (select: (s: typeof store) => unknown) => select(store),
    { getState: () => store },
  ) };
});
// 订阅的调度器与红点都在应用级起，导航测试只关心「切过去能落到那一屏」。
vi.mock('@/stores/inboxStore', () => {
  const store = {
    unseenTodayCount: 0, init: vi.fn(async () => {}), setScope: vi.fn(), focusFeed: vi.fn(),
    feeds: [{ id: 'feed-1', title: '某个源', enabled: true, folderId: 'folder-1', failCount: 0 }],
    folders: [{ id: 'folder-1', name: '某个文件夹', sortOrder: 0, createdAt: 0 }],
    items: [{ id: 'item-1', feedId: 'feed-1', status: 'seen' }],
    scope: { kind: 'all' },
    createFolder: vi.fn(), renameFolder: vi.fn(), deleteFolder: vi.fn(), markFolderSeen: vi.fn(),
  };
  return {
    useInboxStore: Object.assign(
      (select: (s: typeof store) => unknown) => select(store),
      { getState: () => store },
    ),
    unseenFeedIds: () => new Set<string>(),
  };
});
vi.mock('@/lib/nativeDialog', () => ({ confirmDialog: state.confirm }));
vi.mock('@/services/extensionImportService', () => ({ initExtensionImportListener: vi.fn() }));
vi.mock('@/services/mcpBridgeService', () => ({ initMcpBridgeListener: vi.fn() }));
// 内容总结迁移有自己的测试（migrateSourcePages），导航测试里的假 wikiStore 没有文件树
vi.mock('@/hooks/useSourcePageMigration', () => ({ useSourcePageMigration: vi.fn() }));
vi.mock('@/services/output/outputService', () => ({
  isOutputRel: (rel: string) => rel.startsWith('输出/'),
}));
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }));
vi.mock('@/components/dev/BranchSwitcher', () => ({ BranchSwitcher: () => null }));
vi.mock('@/components/OnboardingKeyDialog', () => ({ OnboardingKeyDialog: () => null }));
vi.mock('@/components/ImportModal', () => ({
  ImportModal: ({ open }: { open: boolean }) => open ? <div role="dialog">导入资料</div> : null,
}));
vi.mock('@/components/ApiKeySettingsDialog', () => ({
  ApiKeySettingsDialog: ({ open }: { open: boolean }) => open ? <div role="dialog">API 密钥</div> : null,
}));
vi.mock('@/pages/WorkbenchHomePage', () => ({
  WorkbenchHomePage: ({ onOpenPage, onOpenBook }: { onOpenPage: (rel: string) => void; onOpenBook: (id: string) => void }) => (
    <div>
      <span>工作台首页</span>
      <button onClick={() => onOpenPage('questions/topic.md')}>最近里的主题</button>
      <button onClick={() => onOpenBook('book-1')}>最近里的资料</button>
    </div>
  ),
}));
vi.mock('@/pages/QuestionsPage', () => ({
  QuestionsPage: ({ onOpenPage }: { onOpenPage: (rel: string) => void }) => (
    <div>
      <button onClick={() => onOpenPage('questions/other.md')}>打开学习主题</button>
      <button onClick={() => onOpenPage('questions/topic.md')}>打开固定的主题</button>
    </div>
  ),
}));
vi.mock('@/pages/WikiPage', () => ({
  WikiPage: ({ rel, onBack, onOpenBook, onOpenPage, openBookRequest, onOpenBookHandled }: {
    rel: string; onBack: () => void; onOpenBook: (id: string, opts?: { position?: string; from?: { topic: string } }) => void; onOpenPage: (rel: string) => void;
    openBookRequest?: { bookId: string; position?: string; seq: number }; onOpenBookHandled?: () => void;
  }) => (
    <div>
      <span>学习主题详情 {rel}</span>
      {/* 主题页的「打开这本书并进专注态」：书与位置；处理完由主题页回调抹掉 */}
      <span data-testid="open-book">{openBookRequest ? [openBookRequest.bookId, openBookRequest.position].filter(Boolean).join(' ') : ''}</span>
      <button onClick={() => onOpenBookHandled?.()}>主题页开好了原文</button>
      <button onClick={onBack}>返回主题列表</button>
      <button onClick={() => onOpenBook('book-1')}>阅读原文</button>
      <button onClick={() => onOpenBook('book-1', { from: { topic: rel } })}>从主题读原文</button>
      {/* 正文里的书角标：带上位置 */}
      <button onClick={() => onOpenBook('book-1', { position: 'para:7' })}>点书角标</button>
      <button onClick={() => onOpenPage('输出/doc.md')}>打开旧输出链接</button>
    </div>
  ),
}));
// 资料列表：只验分段、打开资料带的来源与导入入口
vi.mock('@/pages/MaterialsPage', () => ({
  MaterialsPage: ({ filter, onImport, onOpenBook, onChangeFilter }: {
    filter: 'unclassified' | 'all'; onImport: () => void;
    onOpenBook: (id: string, from: 'unclassified' | 'all') => void; onChangeFilter: (filter: 'unclassified' | 'all') => void;
  }) => (
    <div>
      <span>资料列表 {filter}</span>
      <button onClick={() => onOpenBook('book-1', filter)}>打开资料</button>
      <button onClick={() => onChangeFilter(filter === 'all' ? 'unclassified' : 'all')}>切换分段</button>
      <button onClick={onImport}>导入</button>
    </div>
  ),
}));
// 订阅是独立 tab：三种视图都挂在这一屏里，订阅页不随视图消失
vi.mock('@/pages/InboxPage', () => ({
  InboxPage: ({ view, itemId, onOpenItem, onOpenManager, onOpenInbox }: {
    view?: string; itemId?: string;
    onOpenItem: (id: string) => void; onOpenManager: () => void; onOpenInbox: (feedId?: string | null) => void;
  }) => (
    <div>
      <span>订阅页</span>
      {view === 'manager' ? '发现页' : view === 'item' ? `条目正文 ${itemId}` : '订阅列表'}
      <button onClick={() => onOpenItem('item-1')}>打开条目</button>
      <button onClick={onOpenManager}>去发现</button>
      <button onClick={() => onOpenInbox(null)}>回订阅列表</button>
      <button onClick={() => onOpenInbox()}>回订阅档</button>
      <button onClick={() => onOpenInbox('feed-1')}>回某个源</button>
    </div>
  ),
}));
vi.mock('@/pages/ReaderFocusPage', () => ({
  ReaderFocusPage: ({ bookId, locate, onLocated, onBack, onDeleted }: {
    bookId: string; locate?: string; onLocated?: () => void; onBack: () => void; onDeleted: () => void;
  }) => {
    // 挂载计数（不是渲染计数）：抹掉位置不该让这一屏重挂
    useEffect(() => { state.readerMounts.set(bookId, (state.readerMounts.get(bookId) ?? 0) + 1); }, [bookId]);
    return (
      <div>
        <span>整屏阅读 {bookId}</span>
        <span data-testid="reader-locate">{locate ?? ''}</span>
        <button onClick={() => onLocated?.()}>跳到位置了</button>
        <button onClick={onBack}>文档头退出专注</button>
        <button onClick={onDeleted}>资料删掉了</button>
      </div>
    );
  },
}));
vi.mock('@/pages/OutputDocPage', () => ({ OutputDocPage: () => <div>输出编辑器</div> }));

/** 侧栏里的导航项：阅读屏顶栏的面包屑也有「工作台」，按容器分开找 */
function item(name: string | RegExp) {
  const sidebar = document.querySelector<HTMLElement>('[data-slot="sidebar"]');
  return (sidebar ? within(sidebar) : screen).getByRole('button', { name });
}
/** 分组名：展开态只开合，窄栏时直接进概览 */
const topics = () => item('工作台');
/** 「工作台 › 概览」/「订阅 › 概览」：两个同名，按子列表分开找 */
const topicsOverview = () => within(screen.getByTestId('topic-sub-list')).getByRole('button', { name: '概览' });
const feedsOverview = () => within(screen.getByTestId('feed-sub-list')).getByRole('button', { name: '概览' });
const topicsHome = () => item('主题');
const unclassified = () => item(/^资料/);
const feeds = () => item(/^订阅/);
const pinned = () => item('固定的主题');
/** 阅读屏那条常驻顶栏（面包屑在里头）：它就是内容面板前面那一块 */
const readerTopBar = () => document.getElementById('app-page-panel')!.previousElementSibling as HTMLElement;
/** 侧栏当前是展开还是折成窄栏 */
const sidebarState = () => document.querySelector('[data-slot="sidebar"]')?.getAttribute('data-state');

/** 启动落在工作台首页；主题列表那一屏要从侧栏「主题」进 */
async function renderAtTopicsHome() {
  render(<App />);
  fireEvent.click(topicsHome());
  await screen.findByText('打开学习主题');
}

beforeEach(() => {
  localStorage.clear();
  state.dirty = false;
  state.wide = false;
  (state.index.byRel.get(TOPIC) as { bookIds: string[] }).bookIds = [];
  // jsdom 没有 matchMedia：桩成按 state.wide 回答（App 判宽屏、侧栏判移动端都问它）
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width: 1024px') ? state.wide : false,
    media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.confirm.mockReset().mockResolvedValue(false);
  state.markOpened.mockReset();
  state.enterReading.mockReset();
  state.loadBooks.mockClear();
  state.readerMounts.clear();
  useAppTopBarStore.setState({ readerFocus: false, actionsSlot: null });
  useTopicPinsStore.setState({ pins: { '/wiki': [TOPIC] }, topicsOpen: true, pinnedOpen: true });
});

describe('应用级数据', () => {
  it('启动即加载一次书库：侧栏未归类与工作台首页的「最近」都要用', () => {
    render(<App />);
    expect(state.loadBooks).toHaveBeenCalledOnce();
  });
});

describe('左侧主导航', () => {
  it('一级项只剩工作台 / 订阅 / 设置，资料库与书架、收件箱都已退役；启动落在工作台首页', () => {
    render(<App />);
    expect(screen.getByText('工作台首页')).toBeInTheDocument();
    expect(topicsOverview()).toHaveAttribute('aria-controls', 'app-page-panel');
    expect(topicsOverview()).toHaveAttribute('aria-current', 'page');
    expect(topics()).not.toHaveAttribute('aria-current');
    expect([topics(), topicsOverview(), unclassified(), topicsHome(), pinned(), feeds(), feedsOverview(), item('设置')]).toHaveLength(8);
    expect(screen.queryByRole('button', { name: /资料库|书架|收件箱/ })).not.toBeInTheDocument();
  });

  it('侧栏「主题」进主题首页并亮那一行，箭头只开合不跳页', async () => {
    render(<App />);
    fireEvent.click(item('收起常用主题'));
    expect(screen.getByText('工作台首页')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '固定的主题' })).not.toBeInTheDocument();
    fireEvent.click(topicsHome());
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
    expect(topicsHome()).toHaveAttribute('aria-current', 'page');
    expect(topics()).not.toHaveAttribute('aria-current');
  });

  it('详情页保留所属项，点「工作台 › 概览」切根回工作台首页', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    expect(topicsOverview()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(topicsOverview());
    expect(await screen.findByText('工作台首页')).toBeInTheDocument();
    // 切根：返回不会再回到那一页
    expect(screen.queryByText(/学习主题详情/)).not.toBeInTheDocument();
  });

  it('最近：进入 wiki 页 / 整屏阅读时记一笔，返回不记；从首页点进去返回回首页', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('最近里的主题'));
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
    fireEvent.click(screen.getByText('阅读原文'));
    await screen.findByText('整屏阅读 book-1');
    expect(readRecent('/wiki')).toEqual([{ kind: 'reader', key: 'book-1' }, { kind: 'wiki', key: TOPIC }]);
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    await screen.findByText(`学习主题详情 ${TOPIC}`);
    expect(readRecent('/wiki')[0]).toEqual({ kind: 'reader', key: 'book-1' });
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(await screen.findByText('工作台首页')).toBeInTheDocument();
  });

  it.each(['wiki', 'output'])('%s 未保存取消时保留详情和选中项，确认后才切换', async page => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    if (page === 'output') fireEvent.click(await screen.findByText('打开旧输出链接'));
    state.dirty = true;
    fireEvent.click(feedsOverview());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(page === 'wiki' ? /学习主题详情/ : '输出编辑器')).toBeInTheDocument();
    expect(topicsOverview()).toHaveAttribute('aria-current', 'page');
    state.confirm.mockResolvedValue(true);
    fireEvent.click(feedsOverview());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(feedsOverview()).toHaveAttribute('aria-current', 'page');
  });

  it('子项跳转同样要确认未保存修改', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    fireEvent.click(unclassified());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(/学习主题详情/)).toBeInTheDocument();
    state.confirm.mockResolvedValue(true);
    fireEvent.click(unclassified());
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
  });

  it('未归类：先回首页再压栈，打开资料进整屏阅读带上来源，返回一路回到首页', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(unclassified());
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
    expect(topics()).not.toHaveAttribute('aria-current');

    fireEvent.click(screen.getByText('打开资料'));
    expect(await screen.findByText('整屏阅读 book-1')).toBeInTheDocument();
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
    expect(within(readerTopBar()).getByRole('button', { name: '未归类' })).toBeInTheDocument();
    // 打开是普通态：侧栏不折，「资料」照旧亮着
    expect(sidebarState()).toBe('expanded');
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
  });

  it('分段切换是原屏换参：返回不经过切换前那一档', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('切换分段'));
    expect(await screen.findByText('资料列表 all')).toBeInTheDocument();
    expect(unclassified()).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByText('打开资料'));
    expect(await screen.findByText('整屏阅读 book-1')).toBeInTheDocument();
    expect(within(readerTopBar()).getByRole('button', { name: '全部资料' })).toBeInTheDocument();
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    expect(await screen.findByText('资料列表 all')).toBeInTheDocument();
  });

  it('阅读屏面包屑跳到那一档资料列表；删掉资料后回全部资料', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开资料'));
    await screen.findByText('整屏阅读 book-1');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '未归类' }));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
    fireEvent.click(screen.getByText('打开资料'));
    fireEvent.click(await screen.findByText('资料删掉了'));
    expect(await screen.findByText('资料列表 all')).toBeInTheDocument();
  });

  it('固定主题：跳到那一页并亮那一行，返回回到首页而不是来时那一页', async () => {
    render(<App />);
    fireEvent.click(feedsOverview());
    fireEvent.click(await screen.findByText('打开条目'));
    fireEvent.click(pinned());
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
    expect(pinned()).toHaveAttribute('aria-current', 'page');
    expect(topicsOverview()).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
  });

  it('停在固定主题上再点它不弹未保存确认', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开固定的主题'));
    state.dirty = true;
    fireEvent.click(pinned());
    await screen.findByText(`学习主题详情 ${TOPIC}`);
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it('阅读原文走共用的进入阅读副作用（与嵌入阅读器同一处），标记打开过', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await waitFor(() => expect(state.enterReading).toHaveBeenCalledExactlyOnceWith('book-1'));
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
  });

  it('阅读壳面包屑「主题 / 未归类 / 标题」，专注态才接 ⤢ Esc 退出（⤢ 退出专注）；点中间那段跳到对应资料列表', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    // 这本书没归任何主题：第二段按兜底规则是「未归类」，未归类是「主题」下的一个壳
    await screen.findByText('整屏阅读 book-1');
    const crumbs = readerTopBar();
    expect(within(crumbs).getByRole('button', { name: '主题' })).toBeInTheDocument();
    expect(within(crumbs).queryByRole('button', { name: '工作台' })).not.toBeInTheDocument();
    // 普通态没有 ⤢；进专注态（文档头的 ⤢ 写 readerFocus）才出，点它退出专注、留在这一屏
    expect(within(crumbs).queryByRole('button', { name: '退出整屏阅读' })).not.toBeInTheDocument();
    act(() => useAppTopBarStore.getState().setReaderFocus(true));
    expect(within(crumbs).getByRole('button', { name: '退出整屏阅读' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(crumbs).getByText('Esc 退出')).toBeInTheDocument();
    fireEvent.click(within(crumbs).getByRole('button', { name: '退出整屏阅读' }));
    expect(useAppTopBarStore.getState().readerFocus).toBe(false);
    expect(screen.getByText('整屏阅读 book-1')).toBeInTheDocument();
    fireEvent.click(within(crumbs).getByRole('button', { name: '未归类' }));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('打开资料'));
    expect(await screen.findByText('整屏阅读 book-1')).toBeInTheDocument();
  });

  it('阅读壳返回原主题，恢复后设置和导入仍可用', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await screen.findByText('整屏阅读 book-1');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    expect(await screen.findByText(/学习主题详情/)).toBeInTheDocument();
    // 离开阅读器侧栏才从窄栏恢复，子项晚一帧才回来
    fireEvent.click(await waitFor(unclassified));
    fireEvent.click(await screen.findByRole('button', { name: '导入' }));
    expect(screen.getByText('导入资料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(screen.getByText('API 密钥')).toBeInTheDocument();
  });

  it('进阅读壳侧栏不折；进专注态才折成窄栏，退出恢复成进来前那一档', async () => {
    render(<App />);
    expect(sidebarState()).toBe('expanded');
    fireEvent.click(topicsHome());
    fireEvent.click(await screen.findByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await screen.findByText('整屏阅读 book-1');
    expect(sidebarState()).toBe('expanded');
    act(() => useAppTopBarStore.getState().setReaderFocus(true));
    await waitFor(() => expect(sidebarState()).toBe('collapsed'));
    act(() => useAppTopBarStore.getState().setReaderFocus(false));
    await waitFor(() => expect(sidebarState()).toBe('expanded'));
  });

  it('键盘只移动焦点，不会在用户确认前离开编辑页', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    // 侧栏项是普通按钮：焦点落上去、按方向键都不落屏，得真点一下才走确认那一步
    act(() => feeds().focus());
    fireEvent.keyDown(feeds(), { key: 'ArrowDown' });
    await waitFor(() => expect(feeds()).toHaveFocus());
    expect(topicsOverview()).toHaveAttribute('aria-current', 'page');
    expect(state.confirm).not.toHaveBeenCalled();
    expect(within(document.getElementById('app-page-panel')!).getByText(/学习主题详情/)).toBeInTheDocument();
  });
});

describe('订阅 tab', () => {
  it('条目压栈打开，订阅页还在，面包屑回订阅那一层', async () => {
    render(<App />);
    fireEvent.click(feedsOverview());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(feedsOverview()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('打开条目'));
    expect(screen.getByText(/条目正文 item-1/)).toBeInTheDocument();
    expect(screen.getByText('订阅页')).toBeInTheDocument();
    // 读正文时侧栏亮的是这一条所属的主题，父项让位
    expect(feedsOverview()).not.toHaveAttribute('aria-current');
    expect(item('某个文件夹')).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅档'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
  });

  it('发现页停在订阅那一屏，面包屑回列表视图', async () => {
    render(<App />);
    fireEvent.click(feedsOverview());
    fireEvent.click(await screen.findByText('去发现'));
    expect(screen.getByText('发现页')).toBeInTheDocument();
    expect(item('发现更多源')).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅列表'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
  });
});

describe('侧栏订阅子树', () => {
  const inbox = () => useInboxStore.getState() as unknown as { setScope: ReturnType<typeof vi.fn>; focusFeed: ReturnType<typeof vi.fn> };

  it('概览看全部、主题按它筛，都回订阅表格；读正文时亮所属的主题', async () => {
    render(<App />);
    inbox().setScope.mockClear();
    fireEvent.click(feedsOverview());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(inbox().setScope).toHaveBeenCalledWith({ kind: 'all' });

    fireEvent.click(screen.getByText('打开条目'));
    expect(screen.getByText(/条目正文 item-1/)).toBeInTheDocument();
    expect(item('某个文件夹')).toHaveAttribute('aria-current', 'page');

    fireEvent.click(item('某个文件夹'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    await waitFor(() => expect(inbox().setScope).toHaveBeenLastCalledWith({ kind: 'folder', folderId: 'folder-1' }));
  });

  it('正文面包屑：点来源名把订阅源筛选换成只看它，点「订阅」回全部，单纯返回不动范围', async () => {
    render(<App />);
    fireEvent.click(feedsOverview());
    await screen.findByText('订阅列表');
    inbox().setScope.mockClear();

    fireEvent.click(screen.getByText('打开条目'));
    fireEvent.click(screen.getByText('回某个源'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(inbox().focusFeed).toHaveBeenLastCalledWith('feed-1');
    expect(inbox().setScope).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('回订阅列表'));
    expect(inbox().setScope).toHaveBeenLastCalledWith({ kind: 'all' });

    inbox().setScope.mockClear();
    inbox().focusFeed.mockClear();
    fireEvent.click(screen.getByText('回订阅档'));
    expect(inbox().setScope).not.toHaveBeenCalled();
    expect(inbox().focusFeed).not.toHaveBeenCalled();
  });

  it('「发现更多源」先回订阅列表再压发现页，返回回列表；从别处点也一样', async () => {
    render(<App />);
    fireEvent.click(feedsOverview());
    await screen.findByText('订阅列表');
    fireEvent.click(item('发现更多源'));
    expect(await screen.findByText('发现页')).toBeInTheDocument();
    expect(item('发现更多源')).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅档'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();

    fireEvent.click(topicsHome());
    fireEvent.click(await screen.findByText('打开学习主题'));
    await screen.findByText(/学习主题详情/);
    fireEvent.click(item('发现更多源'));
    expect(await screen.findByText('发现页')).toBeInTheDocument();
  });
});

describe('整屏阅读', () => {
  it('wiki 页点书角标：位置跟着进阅读屏，跳完抹掉，返回再进不会再跳', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(await screen.findByText('点书角标'));
    await screen.findByText('整屏阅读 book-1');
    expect(screen.getByTestId('reader-locate')).toHaveTextContent('para:7');
    // 跳完把位置从这一屏抹掉：之后翻页不会被再拽回去
    fireEvent.click(screen.getByText('跳到位置了'));
    await waitFor(() => expect(screen.getByTestId('reader-locate')).toHaveTextContent(''));
    expect(state.readerMounts.get('book-1')).toBe(1);
    // 返回上一页再进来（这次不带位置）：栈里存的也已经是抹掉之后那一份
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    await screen.findByText(/学习主题详情/);
    fireEvent.click(screen.getByText('阅读原文'));
    await screen.findByText('整屏阅读 book-1');
    expect(screen.getByTestId('reader-locate')).toHaveTextContent('');
  });

  it('不带位置打开资料时 locate 为空；文档头的 ⤢ 回来时那一屏', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开资料'));
    await screen.findByText('整屏阅读 book-1');
    expect(screen.getByTestId('reader-locate')).toHaveTextContent('');
    fireEvent.click(screen.getByText('文档头退出专注'));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
  });

  it('从主题页进阅读：面包屑第二段是主题名，点它回那一页，返回也回那一页', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开固定的主题'));
    fireEvent.click(await screen.findByText('从主题读原文'));
    await screen.findByText('整屏阅读 book-1');
    const crumbs = readerTopBar();
    expect(within(crumbs).queryByRole('button', { name: '未归类' })).not.toBeInTheDocument();
    // 第一段与主题页头同一层级：「主题」，回主题首页
    expect(within(crumbs).getByRole('button', { name: '主题' })).toBeInTheDocument();
    expect(within(crumbs).queryByRole('button', { name: '工作台' })).not.toBeInTheDocument();
    fireEvent.click(within(crumbs).getByRole('button', { name: '固定的主题' }));
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();

    // 上一层就是这个主题：返回照常弹栈
    fireEvent.click(screen.getByText('从主题读原文'));
    await screen.findByText('整屏阅读 book-1');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
  });
});

describe('整屏阅读 = 主题页专注态（宽屏）', () => {
  beforeEach(() => {
    state.wide = true;
    (state.index.byRel.get(TOPIC) as { bookIds: string[] }).bookIds = ['book-1'];
  });

  it('资料列表打开归了主题的书：落到那个主题页、带上打开请求；「最近」记这本书；处理完抹掉，返回回资料列表', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开资料'));
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
    expect(screen.getByTestId('open-book')).toHaveTextContent('book-1');
    expect(screen.queryByText(/整屏阅读 book-1/)).toBeNull();
    expect(state.enterReading).toHaveBeenCalledWith('book-1');
    expect(readRecent('/wiki')[0]).toEqual({ kind: 'reader', key: 'book-1' });

    fireEvent.click(screen.getByText('主题页开好了原文'));
    await waitFor(() => expect(screen.getByTestId('open-book')).toHaveTextContent(''));
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
  });

  it('停在那个主题页上读原文：原地换参不压栈，书角标的位置一并带上', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开固定的主题'));
    fireEvent.click(await screen.findByText('点书角标'));
    await waitFor(() => expect(screen.getByTestId('open-book')).toHaveTextContent('book-1 para:7'));
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
  });

  it('未归类的书照旧进阅读壳', async () => {
    (state.index.byRel.get(TOPIC) as { bookIds: string[] }).bookIds = [];
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开资料'));
    expect(await screen.findByText('整屏阅读 book-1')).toBeInTheDocument();
  });

  it('主题页进专注态：侧栏折成窄栏，退出恢复成进来前那一档', async () => {
    render(<App />);
    expect(sidebarState()).toBe('expanded');
    act(() => useAppTopBarStore.getState().setReaderFocus(true));
    await waitFor(() => expect(sidebarState()).toBe('collapsed'));
    act(() => useAppTopBarStore.getState().setReaderFocus(false));
    await waitFor(() => expect(sidebarState()).toBe('expanded'));
  });
});
