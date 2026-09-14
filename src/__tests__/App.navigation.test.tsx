import { useImperativeHandle, type Ref } from 'react';
import type { WikiPageNavigation } from '@/pages/WikiPage';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';

const TOPIC = 'questions/topic.md';

const state = vi.hoisted(() => ({
  dirty: false,
  flush: vi.fn(async () => true),
  root: '/wiki',
  indexedRoot: '/wiki',
  loading: false,
  error: null as string | null,
  index: (() => {
    const page = { rel: 'questions/topic.md', type: 'question', title: '固定的主题', status: '部分回答', mtimeMs: 1, bookIds: [], linkNames: [] };
    return { byType: { question: [page], output: [{}] }, byRel: new Map([[page.rel, page]]), readFailures: [] as string[] };
  })(),
  confirm: vi.fn(async () => false),
  markOpened: vi.fn(),
  enterReading: vi.fn(),
  loadBooks: vi.fn(async () => {}),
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
  useWikiIndexStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('@/stores/bookStore', () => {
  const books = [{ id: 'book-1', title: '测试书', format: 'epub', firstOpenedAt: 1 }];
  const store = { books, loaded: true, markOpened: state.markOpened, loadBooks: state.loadBooks };
  return { useBookStore: Object.assign(
    (select: (s: typeof store) => unknown) => select(store),
    { getState: () => store },
  ) };
});
// 订阅的调度器与红点都在应用级起，导航测试只关心「切过去能落到那一屏」。
vi.mock('@/stores/inboxStore', () => {
  const store = { unseenTodayCount: 0, init: vi.fn(async () => {}), selectFeed: vi.fn() };
  return { useInboxStore: Object.assign(
    (select: (s: typeof store) => unknown) => select(store),
    { getState: () => store },
  ) };
});
vi.mock('@/lib/nativeDialog', () => ({ confirmDialog: state.confirm }));
vi.mock('@/services/extensionImportService', () => ({ initExtensionImportListener: vi.fn() }));
vi.mock('@/services/mcpBridgeService', () => ({ initMcpBridgeListener: vi.fn() }));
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
vi.mock('@/pages/QuestionsPage', () => ({
  QuestionsPage: ({ onOpenPage }: { onOpenPage: (rel: string) => void }) => (
    <div>
      <button onClick={() => onOpenPage('questions/other.md')}>打开学习主题</button>
      <button onClick={() => onOpenPage('questions/topic.md')}>打开固定的主题</button>
    </div>
  ),
}));
vi.mock('@/pages/WikiPage', () => ({
  WikiPage: ({ rel, onBack, onOpenBook, onOpenPage }: { rel: string; onBack: () => void; onOpenBook: (id: string) => void; onOpenPage: (rel: string) => void }) => (
    <div><span>学习主题详情 {rel}</span><button onClick={onBack}>返回主题列表</button><button onClick={() => onOpenBook('book-1')}>阅读原文</button><button onClick={() => onOpenPage('输出/doc.md')}>打开旧输出链接</button></div>
  ),
}));
// 资料列表：只验分段、进资料页带的来源与导入入口
vi.mock('@/pages/MaterialsPage', () => ({
  MaterialsPage: ({ filter, onImport, onOpenBookSpace, onChangeFilter }: {
    filter: 'unclassified' | 'all'; onImport: () => void;
    onOpenBookSpace: (id: string, from: 'unclassified' | 'all') => void; onChangeFilter: (filter: 'unclassified' | 'all') => void;
  }) => (
    <div>
      <span>资料列表 {filter}</span>
      <button onClick={() => onOpenBookSpace('book-1', filter)}>打开书籍文件夹</button>
      <button onClick={() => onChangeFilter(filter === 'all' ? 'unclassified' : 'all')}>切换分段</button>
      <button onClick={onImport}>导入</button>
    </div>
  ),
}));
// 订阅是独立 tab：三种视图都挂在这一屏里，左栏不随视图消失
vi.mock('@/pages/InboxPage', () => ({
  InboxPage: ({ view, itemId, onOpenItem, onOpenManager, onOpenInbox }: {
    view?: string; itemId?: string;
    onOpenItem: (id: string) => void; onOpenManager: () => void; onOpenInbox: (feedId?: string | null) => void;
  }) => (
    <div>
      <span>订阅源左栏</span>
      {view === 'manager' ? '订阅源管理' : view === 'item' ? `条目正文 ${itemId}` : '订阅列表'}
      <button onClick={() => onOpenItem('item-1')}>打开条目</button>
      <button onClick={onOpenManager}>管理订阅源</button>
      <button onClick={() => onOpenInbox(null)}>回订阅列表</button>
      <button onClick={() => onOpenInbox()}>回订阅档</button>
    </div>
  ),
}));
vi.mock('@/pages/BookSpacePage', () => ({
  BookSpacePage: ({ from, onBack, onOpenBook, onOpenPage, onOpenMaterials, onDeleted, selectedRel, onSelectPage, navigationRef }: {
    from?: string; onBack: () => void; onOpenBook: (id: string) => void; onOpenPage: (rel: string) => void;
    onOpenMaterials: (filter: 'unclassified' | 'all') => void; onDeleted: () => void;
    selectedRel?: string | null; onSelectPage: (rel: string | null) => void; navigationRef: Ref<WikiPageNavigation>;
  }) => {
    useImperativeHandle(navigationRef, () => ({ flush: state.flush }), []);
    return <div>书籍空间 来自{from}<span>{selectedRel}</span><button onClick={onBack}>返回资料列表</button><button onClick={() => onOpenMaterials('unclassified')}>面包屑未归类</button><button onClick={onDeleted}>资料删掉了</button><button onClick={() => onSelectPage('concepts/共享概念.md')}>选择共享概念</button><button onClick={() => onOpenBook('book-1')}>空间阅读原文</button><button onClick={() => onOpenPage('concepts/共享概念.md')}>空间打开知识页</button></div>;
  },
}));
vi.mock('@/pages/FullScreenReaderPage', () => ({
  FullScreenReaderPage: ({ onOpenPage }: { onOpenPage: (rel: string) => void }) => (
    <div><button onClick={() => useAppTopBarStore.getState().setImmersive(true)}>沉浸阅读</button><button onClick={() => onOpenPage('sources/book.md')}>打开知识完整页</button></div>
  ),
}));
vi.mock('@/pages/OutputDocPage', () => ({ OutputDocPage: () => <div>输出编辑器</div> }));

function item(name: string | RegExp) { return screen.getByRole('button', { name }); }
const topics = () => item('主题');
const unclassified = () => item(/^未归类/);
const feeds = () => item(/^订阅/);
const pinned = () => item('固定的主题');
/** 阅读屏那条常驻顶栏（面包屑在里头）：它就是内容面板前面那一块 */
const readerTopBar = () => document.getElementById('app-page-panel')!.previousElementSibling as HTMLElement;
/** 侧栏当前是展开还是折成窄栏 */
const sidebarState = () => document.querySelector('[data-slot="sidebar"]')?.getAttribute('data-state');

beforeEach(() => {
  localStorage.clear();
  state.dirty = false;
  state.flush.mockReset().mockResolvedValue(true);
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.confirm.mockReset().mockResolvedValue(false);
  state.markOpened.mockReset();
  state.enterReading.mockReset();
  state.loadBooks.mockClear();
  useAppTopBarStore.setState({ immersive: false, actionsSlot: null });
  useTopicPinsStore.setState({ pins: { '/wiki': [TOPIC] }, topicsOpen: true });
});

describe('应用级数据', () => {
  it('启动即加载一次书库：停在主题首页时侧栏未归类与首页托盘都要用', () => {
    render(<App />);
    expect(state.loadBooks).toHaveBeenCalledOnce();
  });
});

describe('左侧主导航', () => {
  it('一级项只剩主题 / 订阅 / 设置，资料库与书架、收件箱都已退役', () => {
    render(<App />);
    expect(topics()).toHaveAttribute('aria-controls', 'app-page-panel');
    expect(topics()).toHaveAttribute('aria-current', 'page');
    expect([topics(), unclassified(), pinned(), feeds(), item('设置')]).toHaveLength(5);
    expect(screen.queryByRole('button', { name: /资料库|书架|收件箱/ })).not.toBeInTheDocument();
  });

  it('详情页保留所属项，点「主题」切根回首页', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    expect(topics()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(topics());
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
    // 切根：返回不会再回到那一页
    expect(screen.queryByText(/学习主题详情/)).not.toBeInTheDocument();
  });

  it.each(['wiki', 'output'])('%s 未保存取消时保留详情和选中项，确认后才切换', async page => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    if (page === 'output') fireEvent.click(await screen.findByText('打开旧输出链接'));
    state.dirty = true;
    fireEvent.click(feeds());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(page === 'wiki' ? /学习主题详情/ : '输出编辑器')).toBeInTheDocument();
    expect(topics()).toHaveAttribute('aria-current', 'page');
    state.confirm.mockResolvedValue(true);
    fireEvent.click(feeds());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
  });

  it('子项跳转同样要确认未保存修改', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    fireEvent.click(unclassified());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(/学习主题详情/)).toBeInTheDocument();
    state.confirm.mockResolvedValue(true);
    fireEvent.click(unclassified());
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
  });

  it('未归类：先回首页再压栈，进书籍空间带上来源，返回一路回到首页', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(unclassified());
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
    expect(topics()).not.toHaveAttribute('aria-current');

    fireEvent.click(screen.getByText('打开书籍文件夹'));
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
    expect(screen.getByText('书籍空间 来自unclassified')).toBeInTheDocument();
    expect(topics()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('返回资料列表'));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
  });

  it('分段切换是原屏换参：返回不经过切换前那一档', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('切换分段'));
    expect(await screen.findByText('资料列表 all')).toBeInTheDocument();
    expect(unclassified()).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByText('打开书籍文件夹'));
    expect(screen.getByText('书籍空间 来自all')).toBeInTheDocument();
    fireEvent.click(screen.getByText('返回资料列表'));
    expect(await screen.findByText('资料列表 all')).toBeInTheDocument();
  });

  it('资料页面包屑跳到那一档资料列表；删掉资料后回全部资料，返回回首页', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    fireEvent.click(screen.getByText('面包屑未归类'));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
    fireEvent.click(screen.getByText('打开书籍文件夹'));
    fireEvent.click(screen.getByText('资料删掉了'));
    expect(await screen.findByText('资料列表 all')).toBeInTheDocument();
    expect(state.flush).toHaveBeenCalled();
  });

  it('固定主题：跳到那一页并亮那一行，返回回到首页而不是来时那一页', async () => {
    render(<App />);
    fireEvent.click(feeds());
    fireEvent.click(await screen.findByText('打开条目'));
    fireEvent.click(pinned());
    expect(await screen.findByText(`学习主题详情 ${TOPIC}`)).toBeInTheDocument();
    expect(pinned()).toHaveAttribute('aria-current', 'page');
    expect(topics()).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
  });

  it('停在固定主题上再点它不弹未保存确认', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开固定的主题'));
    state.dirty = true;
    fireEvent.click(pinned());
    await screen.findByText(`学习主题详情 ${TOPIC}`);
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it('阅读原文走共用的进入阅读副作用（与嵌入阅读器同一处），标记打开过', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await waitFor(() => expect(state.enterReading).toHaveBeenCalledExactlyOnceWith('book-1'));
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
  });

  it('阅读器面包屑「主题 › 未归类 › 标题」，点中间那段跳到对应资料列表', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    // 这本书没归任何主题：第二段按兜底规则是「未归类」
    const crumbs = await waitFor(readerTopBar);
    expect(within(crumbs).getByRole('button', { name: '主题' })).toBeInTheDocument();
    fireEvent.click(within(crumbs).getByRole('button', { name: '未归类' }));
    expect(await screen.findByText('资料列表 unclassified')).toBeInTheDocument();
    expect(unclassified()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('打开书籍文件夹'));
    expect(screen.getByText('书籍空间 来自unclassified')).toBeInTheDocument();
  });

  it('阅读返回原主题，沉浸时整条侧栏都不在，恢复后设置和导入仍可用', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    fireEvent.click(screen.getByText('沉浸阅读'));
    expect(sidebarState()).toBeUndefined();
    act(() => useAppTopBarStore.getState().setImmersive(false));
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(await screen.findByText(/学习主题详情/)).toBeInTheDocument();
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByRole('button', { name: '导入' }));
    expect(screen.getByText('导入资料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(screen.getByText('API 密钥')).toBeInTheDocument();
  });

  it('进阅读器侧栏折成窄栏，返回恢复成进来前那一档', async () => {
    render(<App />);
    expect(sidebarState()).toBe('expanded');
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    await waitFor(() => expect(sidebarState()).toBe('collapsed'));
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(sidebarState()).toBe('expanded'));
  });

  it('阅读知识面板可以打开详情，返回时回到原文阅读器', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    fireEvent.click(screen.getByText('打开知识完整页'));
    expect(await screen.findByText(/学习主题详情/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(screen.getByText('打开知识完整页')).toBeInTheDocument();
  });

  it('键盘只移动焦点，不会在用户确认前离开编辑页', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    // 侧栏项是普通按钮：焦点落上去、按方向键都不落屏，得真点一下才走确认那一步
    act(() => feeds().focus());
    fireEvent.keyDown(feeds(), { key: 'ArrowDown' });
    await waitFor(() => expect(feeds()).toHaveFocus());
    expect(topics()).toHaveAttribute('aria-current', 'page');
    expect(state.confirm).not.toHaveBeenCalled();
    expect(within(document.getElementById('app-page-panel')!).getByText(/学习主题详情/)).toBeInTheDocument();
  });
});

describe('订阅 tab', () => {
  it('条目压栈打开，左栏还在，面包屑回订阅那一层', async () => {
    render(<App />);
    fireEvent.click(feeds());
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('打开条目'));
    expect(screen.getByText(/条目正文 item-1/)).toBeInTheDocument();
    expect(screen.getByText('订阅源左栏')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅档'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
  });

  it('订阅源管理停在订阅那一屏，面包屑回列表视图', async () => {
    render(<App />);
    fireEvent.click(feeds());
    fireEvent.click(await screen.findByText('管理订阅源'));
    expect(screen.getByText('订阅源管理')).toBeInTheDocument();
    expect(feeds()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅列表'));
    expect(await screen.findByText('订阅列表')).toBeInTheDocument();
  });
});

describe('书籍空间', () => {
  it('阅读和知识页返回保留空间所选页面', async () => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    fireEvent.click(screen.getByText('选择共享概念'));
    fireEvent.click(screen.getByText('空间阅读原文'));
    await screen.findByText('打开知识完整页');
    // 顶栏返回先把阅读里的知识页卡片存掉，所以是异步的
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(await screen.findByText('concepts/共享概念.md')).toBeInTheDocument();
    fireEvent.click(screen.getByText('空间打开知识页'));
    fireEvent.click(await screen.findByText('返回主题列表'));
    expect(screen.getByText('concepts/共享概念.md')).toBeInTheDocument();
    fireEvent.click(screen.getByText('返回资料列表'));
    expect(screen.getByText(/^资料列表/)).toBeInTheDocument();
  });

  it.each(['tab', 'sub', 'reader', 'wiki'])('保存失败时阻止 %s 导航，成功后可以离开', async target => {
    render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    state.flush.mockResolvedValue(false);
    const leave = () => fireEvent.click(
      target === 'tab' ? topics()
        : target === 'sub' ? pinned()
          : screen.getByText(target === 'reader' ? '空间阅读原文' : '空间打开知识页'),
    );
    leave();
    await waitFor(() => expect(state.flush).toHaveBeenCalledOnce());
    expect(screen.getByText(/^书籍空间/)).toBeInTheDocument();
    state.flush.mockResolvedValue(true);
    leave();
    expect(await screen.findByText(
      target === 'tab' ? '打开学习主题' : target === 'reader' ? '打开知识完整页' : /学习主题详情/,
    )).toBeInTheDocument();
  });

  it('选中路径绑定知识库根，切根不把旧选择带到新目录', async () => {
    const view = render(<App />);
    fireEvent.click(unclassified());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    fireEvent.click(screen.getByText('选择共享概念'));
    expect(screen.getByText('concepts/共享概念.md')).toBeInTheDocument();
    state.root = '/other-wiki';
    view.rerender(<App />);
    expect(screen.queryByText('concepts/共享概念.md')).not.toBeInTheDocument();
    expect(screen.getByText(/^书籍空间/)).toBeInTheDocument();
  });
});
