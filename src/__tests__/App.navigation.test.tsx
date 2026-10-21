import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useInboxStore } from '@/stores/inboxStore';
import { useMaterialsViewStore } from '@/stores/materialsViewStore';
import { useTopicsHomeRequestStore } from '@/stores/topicsHomeRequestStore';
import { openDigestDateTab, openFeedItemTab, useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { UNCLASSIFIED } from '@/services/library/materialsFilter';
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
    unseenTodayCount: 0, init: vi.fn(async () => {}), setScope: vi.fn(), focusFeed: vi.fn(), setFeedView: vi.fn(),
    feeds: [{ id: 'feed-1', title: '某个源', enabled: true, folderId: 'folder-1', failCount: 0 }],
    folders: [{ id: 'folder-1', name: '某个文件夹', sortOrder: 0, createdAt: 0 }],
    items: [{ id: 'item-1', feedId: 'feed-1', status: 'seen' }],
    scope: { kind: 'all' }, feedView: 'stream', filters: { feedIds: [] as string[] },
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
vi.mock('@/hooks/useKnowledgeTopicMigration', () => ({ useKnowledgeTopicMigration: vi.fn() }));
vi.mock('@/hooks/useRelationsMigration', () => ({ useRelationsMigration: vi.fn() }));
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
  WorkbenchHomePage: ({ onOpenPage, onOpenBook, onOpenUnclassified, onShowFeedDay }: {
    onOpenPage: (rel: string) => void; onOpenBook: (id: string) => void; onOpenUnclassified: () => void; onShowFeedDay: (date: string) => void;
  }) => (
    <div>
      <span>概览页</span>
      <button onClick={() => onOpenPage('questions/topic.md')}>最近里的主题</button>
      <button onClick={() => onOpenBook('book-1')}>最近里的资料</button>
      <button onClick={onOpenUnclassified}>概览里的待归类</button>
      <button onClick={() => onShowFeedDay('2026-10-21')}>在条目里看这一天</button>
    </div>
  ),
}));
vi.mock('@/pages/QuestionsPage', () => ({
  QuestionsPage: ({ onOpenPage, onOpenMaterials }: { onOpenPage: (rel: string) => void; onOpenMaterials: () => void }) => (
    <div>
      <button onClick={() => onOpenPage('questions/other.md')}>打开学习主题</button>
      <button onClick={() => onOpenPage('questions/topic.md')}>打开固定的主题</button>
      <button onClick={onOpenMaterials}>主题页的资料</button>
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
// 资料列表：只验打开资料与导入入口
vi.mock('@/pages/MaterialsPage', () => ({
  MaterialsPage: ({ onImport, onOpenBook }: { onImport: () => void; onOpenBook: (id: string) => void }) => (
    <div>
      <span>资料列表</span>
      <button onClick={() => onOpenBook('book-1')}>打开资料</button>
      <button onClick={onImport}>导入</button>
    </div>
  ),
}));
// 订阅是独立 tab：列表 / 发现 / 正文都挂在这一屏里，订阅页不随视图消失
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

/** 侧栏里的导航项：阅读屏顶栏的面包屑也有「主题」「资料」，按容器分开找 */
function item(name: string | RegExp) {
  const sidebar = document.querySelector<HTMLElement>('[data-slot="sidebar"]');
  return (sidebar ? within(sidebar) : screen).getByRole('button', { name });
}
const overview = () => item(/^概览/);
const feeds = () => item(/^订阅/);
const topicsHome = () => item(/^主题/);
const unclassified = () => item(/^待归类/);
const pinned = () => item('固定的主题');
/** 阅读屏那条常驻顶栏（面包屑在里头）：它就是内容面板前面那一块 */
const readerTopBar = () => document.getElementById('app-page-panel')!.previousElementSibling as HTMLElement;
/** 侧栏当前是展开还是折成窄栏 */
const sidebarState = () => document.querySelector('[data-slot="sidebar"]')?.getAttribute('data-state');
const inbox = () => useInboxStore.getState() as unknown as {
  setScope: ReturnType<typeof vi.fn>; focusFeed: ReturnType<typeof vi.fn>; setFeedView: ReturnType<typeof vi.fn>;
};

/** 启动落在概览；主题列表那一屏要从侧栏「主题」进 */
async function renderAtTopicsHome() {
  render(<App />);
  fireEvent.click(topicsHome());
  await screen.findByText('打开学习主题');
}

/** 资料表：从主题首页右上角「资料」进 */
async function openMaterialsFromTopics() {
  fireEvent.click(topicsHome());
  fireEvent.click(await screen.findByText('主题页的资料'));
  await screen.findByText('资料列表');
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
  inbox().setScope.mockClear();
  inbox().focusFeed.mockClear();
  inbox().setFeedView.mockClear();
  useAppTopBarStore.setState({ readerFocus: false, actionsSlot: null });
  useTopicPinsStore.setState({ pins: { '/wiki': [TOPIC] } });
  useMaterialsViewStore.setState({ query: '', formats: [], topics: [] });
  useTopicsHomeRequestStore.setState({ newTopicPending: false });
  useFeedTabRequestStore.setState({ request: null, digest: null });
});

describe('应用级数据', () => {
  it('启动即加载一次书库：侧栏「待归类」与概览的「最近」都要用', () => {
    render(<App />);
    expect(state.loadBooks).toHaveBeenCalledOnce();
  });
});

describe('左侧主导航', () => {
  it('一级项是概览 / 订阅 / 主题，下面是置顶主题（有未归类资料时先出「待归类」）；启动落在概览', () => {
    render(<App />);
    expect(screen.getByText('概览页')).toBeInTheDocument();
    expect(overview()).toHaveAttribute('aria-controls', 'app-page-panel');
    expect(overview()).toHaveAttribute('aria-current', 'page');
    expect([overview(), feeds(), topicsHome(), unclassified(), pinned(), item('设置')]).toHaveLength(6);
    expect(screen.queryByRole('button', { name: /^工作台|^资料|每日速递|全部条目|管理源|资料库|书架|收件箱/ })).not.toBeInTheDocument();
  });

  it('侧栏「主题」进主题首页并亮它', async () => {
    await renderAtTopicsHome();
    expect(topicsHome()).toHaveAttribute('aria-current', 'page');
    expect(overview()).not.toHaveAttribute('aria-current');
  });

  it('详情页保留所属项，点「概览」切根回概览', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    expect(topicsHome()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(overview());
    expect(await screen.findByText('概览页')).toBeInTheDocument();
    // 切根：返回不会再回到那一页
    expect(screen.queryByText(/学习主题详情/)).not.toBeInTheDocument();
  });

  it('最近：进入 wiki 页 / 整屏阅读时记一笔，返回不记；从概览点进去返回回概览', async () => {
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
    expect(await screen.findByText('概览页')).toBeInTheDocument();
  });

  it.each(['wiki', 'output'])('%s 未保存取消时保留详情和选中项，确认后才切换', async page => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    if (page === 'output') fireEvent.click(await screen.findByText('打开旧输出链接'));
    state.dirty = true;
    fireEvent.click(feeds());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(page === 'wiki' ? /学习主题详情/ : '输出编辑器')).toBeInTheDocument();
    expect(topicsHome()).toHaveAttribute('aria-current', 'page');
    state.confirm.mockResolvedValue(true);
    fireEvent.click(feeds());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
  });

  it('「待归类」：资料表筛到未归类、挂在主题首页下面，亮「待归类」；未保存时先确认', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    useMaterialsViewStore.setState({ query: 'x', topics: ['questions/topic.md'] });
    fireEvent.click(unclassified());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(/学习主题详情/)).toBeInTheDocument();
    state.confirm.mockResolvedValue(true);
    fireEvent.click(unclassified());
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
    expect(useMaterialsViewStore.getState()).toMatchObject({ query: '', formats: [], topics: [UNCLASSIFIED] });
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
    expect(topicsHome()).not.toHaveAttribute('aria-current');
  });

  it('概览里的待归类提醒同样进未归类', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('概览里的待归类'));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
  });

  it('资料：主题首页右上角进全部资料（亮「主题」），打开资料进整屏阅读，面包屑「主题 / 资料」，返回回资料列表', async () => {
    render(<App />);
    await openMaterialsFromTopics();
    expect(topicsHome()).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByText('打开资料'));
    expect(await screen.findByText('整屏阅读 book-1')).toBeInTheDocument();
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
    expect(within(readerTopBar()).getByRole('button', { name: '主题' })).toBeInTheDocument();
    expect(within(readerTopBar()).getByRole('button', { name: '资料' })).toBeInTheDocument();
    // 打开是普通态：侧栏不折
    expect(sidebarState()).toBe('expanded');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '返回' }));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
  });

  it('阅读屏面包屑「资料」回资料列表、「主题」回主题首页；删掉资料后回资料列表', async () => {
    render(<App />);
    await openMaterialsFromTopics();
    fireEvent.click(screen.getByText('打开资料'));
    await screen.findByText('整屏阅读 book-1');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '资料' }));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
    fireEvent.click(screen.getByText('打开资料'));
    fireEvent.click(await screen.findByText('资料删掉了'));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
    fireEvent.click(screen.getByText('打开资料'));
    await screen.findByText('整屏阅读 book-1');
    fireEvent.click(within(readerTopBar()).getByRole('button', { name: '主题' }));
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
  });

  it('固定主题：跳到那一页并亮那一行，返回回到主题首页而不是来时那一页', async () => {
    render(<App />);
    fireEvent.click(feeds());
    fireEvent.click(await screen.findByText('打开条目'));
    fireEvent.click(pinned());
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
    expect(pinned()).toHaveAttribute('aria-current', 'page');
    expect(topicsHome()).not.toHaveAttribute('aria-current');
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

  it('「置顶主题」旁的「+」：回主题首页并请它开新建主题', async () => {
    render(<App />);
    fireEvent.click(item('新建主题'));
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
    expect(useTopicsHomeRequestStore.getState().newTopicPending).toBe(true);
  });

  it('阅读原文走共用的进入阅读副作用（与嵌入阅读器同一处），标记打开过', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await waitFor(() => expect(state.enterReading).toHaveBeenCalledExactlyOnceWith('book-1'));
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
  });

  it('阅读壳面包屑「主题 / 资料」，专注态才接「标题 ⤢ Esc 退出」（⤢ 退出专注）；点「资料」跳到资料列表', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    // 不是从某个主题点进来的：第二段一律是「资料」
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
    fireEvent.click(within(crumbs).getByRole('button', { name: '资料' }));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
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
    await openMaterialsFromTopics();
    fireEvent.click(await screen.findByRole('button', { name: '导入' }));
    expect(screen.getByText('导入资料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(screen.getByText('API 密钥')).toBeInTheDocument();
  });

  it('进阅读壳、进专注态侧栏都不自动折起；只有用户手动折，折了之后换页也保持', async () => {
    render(<App />);
    expect(sidebarState()).toBe('expanded');
    fireEvent.click(topicsHome());
    fireEvent.click(await screen.findByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await screen.findByText('整屏阅读 book-1');
    expect(sidebarState()).toBe('expanded');
    act(() => useAppTopBarStore.getState().setReaderFocus(true));
    expect(sidebarState()).toBe('expanded');
    act(() => useAppTopBarStore.getState().setReaderFocus(false));
    fireEvent.click(screen.getByRole('button', { name: '折叠侧栏' }));
    expect(sidebarState()).toBe('collapsed');
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(await screen.findByText(/学习主题详情/)).toBeInTheDocument();
    expect(sidebarState()).toBe('collapsed');
  });

  it('键盘只移动焦点，不会在用户确认前离开编辑页', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    // 侧栏项是普通按钮：焦点落上去、按方向键都不落屏，得真点一下才走确认那一步
    act(() => feeds().focus());
    fireEvent.keyDown(feeds(), { key: 'ArrowDown' });
    await waitFor(() => expect(feeds()).toHaveFocus());
    expect(topicsHome()).toHaveAttribute('aria-current', 'page');
    expect(state.confirm).not.toHaveBeenCalled();
    expect(within(document.getElementById('app-page-panel')!).getByText(/学习主题详情/)).toBeInTheDocument();
  });
});

describe('订阅 tab', () => {
  it('侧栏「订阅」= 全部范围的全部条目；条目压栈打开，订阅页还在，侧栏仍亮「订阅」', async () => {
    render(<App />);
    fireEvent.click(feeds());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(inbox().setScope).toHaveBeenCalledWith({ kind: 'all' });
    expect(feeds()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('打开条目'));
    expect(screen.getByText(/条目正文 item-1/)).toBeInTheDocument();
    expect(screen.getByText('订阅页')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅档'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
  });

  it('发现页压栈打开，侧栏亮「订阅」，返回回列表', async () => {
    render(<App />);
    fireEvent.click(feeds());
    fireEvent.click(await screen.findByText('去发现'));
    expect(screen.getByText('发现页')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅列表'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
  });

  it('正文面包屑：点来源名把订阅源筛选换成只看它，点「订阅」回全部，单纯返回不动范围', async () => {
    render(<App />);
    fireEvent.click(feeds());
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
});

describe('速递在概览', () => {
  it('概览速递末尾「在条目里看这一天」：去订阅的全部条目，时间筛到那一天', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('在条目里看这一天'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    const day = new Date(2026, 9, 21).getTime();
    expect(inbox().setFeedView).toHaveBeenLastCalledWith('stream', { time: { from: day, to: day } });
    expect(feeds()).toHaveAttribute('aria-current', 'page');
  });

  it('别处要开某一天的速递：回到概览（由速递卡片换到那一天）', async () => {
    await renderAtTopicsHome();
    act(() => openDigestDateTab('2026-10-20'));
    expect(await screen.findByText('概览页')).toBeInTheDocument();
    expect(overview()).toHaveAttribute('aria-current', 'page');
  });

  it('出处角标点开原文：整页读这一条，返回回来时那一屏', async () => {
    await renderAtTopicsHome();
    fireEvent.click(screen.getByText('打开学习主题'));
    act(() => openFeedItemTab('item-1'));
    expect(await screen.findByText(/条目正文 item-1/)).toBeInTheDocument();
    expect(useFeedTabRequestStore.getState().request).toBeNull();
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
    await openMaterialsFromTopics();
    fireEvent.click(screen.getByText('打开资料'));
    await screen.findByText('整屏阅读 book-1');
    expect(screen.getByTestId('reader-locate')).toHaveTextContent('');
    fireEvent.click(screen.getByText('文档头退出专注'));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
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
    await openMaterialsFromTopics();
    fireEvent.click(screen.getByText('打开资料'));
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
    expect(screen.getByTestId('open-book')).toHaveTextContent('book-1');
    expect(screen.queryByText(/整屏阅读 book-1/)).toBeNull();
    expect(state.enterReading).toHaveBeenCalledWith('book-1');
    expect(readRecent('/wiki')[0]).toEqual({ kind: 'reader', key: 'book-1' });

    fireEvent.click(screen.getByText('主题页开好了原文'));
    await waitFor(() => expect(screen.getByTestId('open-book')).toHaveTextContent(''));
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(await screen.findByText('资料列表')).toBeInTheDocument();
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
    await openMaterialsFromTopics();
    fireEvent.click(screen.getByText('打开资料'));
    expect(await screen.findByText('整屏阅读 book-1')).toBeInTheDocument();
  });
});
