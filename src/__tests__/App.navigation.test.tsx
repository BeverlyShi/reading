import { useImperativeHandle, type Ref } from 'react';
import type { WikiPageNavigation } from '@/pages/WikiPage';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useLibrarySectionStore } from '@/stores/librarySectionStore';

const state = vi.hoisted(() => ({
  dirty: false,
  flush: vi.fn(async () => true),
  root: '/wiki',
  indexedRoot: '/wiki',
  loading: false,
  error: null as string | null,
  index: { byType: { question: [{}, {}], output: [{}] }, readFailures: [] as string[] },
  confirm: vi.fn(async () => false),
  markOpened: vi.fn(),
}));

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: Object.assign(
    (select: (s: typeof state) => unknown) => select(state),
    { getState: () => state },
  ),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('@/stores/bookStore', () => {
  const books = [{ id: 'book-1', title: '测试书', format: 'epub', firstOpenedAt: 1 }];
  const store = { books, markOpened: state.markOpened };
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
    <button onClick={() => onOpenPage('questions/topic.md')}>打开学习主题</button>
  ),
}));
vi.mock('@/pages/WikiPage', () => ({
  WikiPage: ({ onBack, onOpenBook, onOpenPage }: { onBack: () => void; onOpenBook: (id: string) => void; onOpenPage: (rel: string) => void }) => (
    <div><span>学习主题详情</span><button onClick={onBack}>返回主题列表</button><button onClick={() => onOpenBook('book-1')}>阅读原文</button><button onClick={() => onOpenPage('输出/doc.md')}>打开旧输出链接</button></div>
  ),
}));
// 订阅（原收件箱）并进资料库的第二档：三种视图都挂在这一屏里，分段控件与左栏不随视图消失。
vi.mock('@/pages/LibraryPage', () => ({
  LibraryPage: ({ onImport, onOpenBookSpace, inboxView, inboxItemId, onOpenFeedItem, onOpenFeedManager, onOpenInbox }: {
    onImport: () => void; onOpenBookSpace: (id: string) => void;
    inboxView?: string; inboxItemId?: string;
    onOpenFeedItem: (id: string) => void; onOpenFeedManager: () => void; onOpenInbox: (feedId?: string | null) => void;
  }) => (
    <div>
      <span>订阅源左栏</span>
      {inboxView === 'manager' ? '订阅源管理' : inboxView === 'item' ? `条目正文 ${inboxItemId}` : '资料库内容'}
      <button onClick={() => onOpenBookSpace('book-1')}>打开书籍文件夹</button>
      <button onClick={onImport}>导入</button>
      <button onClick={() => onOpenFeedItem('item-1')}>打开条目</button>
      <button onClick={onOpenFeedManager}>管理订阅源</button>
      <button onClick={() => onOpenInbox(null)}>回订阅列表</button>
      <button onClick={() => onOpenInbox()}>回订阅档</button>
    </div>
  ),
}));
vi.mock('@/pages/BookSpacePage', () => ({
  BookSpacePage: ({ onBack, onOpenBook, onOpenPage, selectedRel, onSelectPage, navigationRef }: {
    onBack: () => void; onOpenBook: (id: string) => void; onOpenPage: (rel: string) => void;
    selectedRel?: string | null; onSelectPage: (rel: string | null) => void; navigationRef: Ref<WikiPageNavigation>;
  }) => {
    useImperativeHandle(navigationRef, () => ({ flush: state.flush }), []);
    return <div>书籍空间<span>{selectedRel}</span><button onClick={onBack}>返回资料库列表</button><button onClick={() => onSelectPage('concepts/共享概念.md')}>选择共享概念</button><button onClick={() => onOpenBook('book-1')}>空间阅读原文</button><button onClick={() => onOpenPage('concepts/共享概念.md')}>空间打开知识页</button></div>;
  },
}));
vi.mock('@/pages/FullScreenReaderPage', () => ({
  FullScreenReaderPage: ({ onOpenPage }: { onOpenPage: (rel: string) => void }) => (
    <div><button onClick={() => useAppTopBarStore.getState().setImmersive(true)}>沉浸阅读</button><button onClick={() => onOpenPage('sources/book.md')}>打开知识完整页</button></div>
  ),
}));
vi.mock('@/pages/OutputDocPage', () => ({ OutputDocPage: () => <div>输出编辑器</div> }));
// 主导航从顶栏搬到了左侧栏：一级项「资料库」只管收展，真正落屏的是它下面两个子项。
function item(name: string | RegExp) { return screen.getByRole('button', { name }); }
const shelf = () => item('书架');
const subs = () => item(/^订阅/);
const topics = () => item('主题');
/** 侧栏当前是展开还是折成窄栏 */
const sidebarState = () => document.querySelector('[data-slot="sidebar"]')?.getAttribute('data-state');

beforeEach(() => {
  state.dirty = false;
  state.flush.mockReset().mockResolvedValue(true);
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.index.readFailures = [];
  state.confirm.mockReset().mockResolvedValue(false);
  useAppTopBarStore.setState({ immersive: false, actionsSlot: null });
  useLibrarySectionStore.setState({ section: 'shelf' });
});

describe('左侧主导航', () => {
  it('显示可信索引数量，详情保留所属项，点击当前项返回列表', async () => {
    render(<App />);
    // 数字角标是菜单项旁边那一颗，不再拼进按钮文字里
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(topics()).toHaveAttribute('aria-controls', 'app-page-panel');
    expect(item('资料库')).toHaveTextContent(/^资料库$/);
    expect(screen.queryByRole('button', { name: '输出' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('打开学习主题'));
    expect(topics()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(topics());
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
  });

  it.each(['old-root', 'loading', 'error', 'read-failure'])('索引 %s 时隐藏徽标', kind => {
    if (kind === 'old-root') state.indexedRoot = '/old';
    if (kind === 'loading') state.loading = true;
    if (kind === 'error') state.error = '读取失败';
    if (kind === 'read-failure') state.index.readFailures = ['questions/unreadable.md'];
    render(<App />);
    expect(screen.queryByText('2')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '输出' })).not.toBeInTheDocument();
  });

  it.each(['wiki', 'output'])('%s 未保存取消时保留详情和选中项，确认后才切换', async page => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    if (page === 'output') fireEvent.click(await screen.findByText('打开旧输出链接'));
    state.dirty = true;
    fireEvent.click(shelf());
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(page === 'wiki' ? '学习主题详情' : '输出编辑器')).toBeInTheDocument();
    expect(topics()).toHaveAttribute('aria-current', 'page');
    state.confirm.mockResolvedValue(true);
    fireEvent.click(shelf());
    expect(await screen.findByText('资料库内容')).toBeInTheDocument();
    expect(shelf()).toHaveAttribute('aria-current', 'page');
  });

  it('阅读返回原主题，沉浸时整条侧栏都不在，恢复后设置和资料库导入仍可用', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    fireEvent.click(screen.getByText('沉浸阅读'));
    expect(sidebarState()).toBeUndefined();
    act(() => useAppTopBarStore.getState().setImmersive(false));
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByText('学习主题详情')).toBeInTheDocument();
    fireEvent.click(shelf());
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

  it('书架与订阅两个子项各自落到资料库那一档', async () => {
    render(<App />);
    fireEvent.click(subs());
    expect(await screen.findByText('资料库内容')).toBeInTheDocument();
    expect(subs()).toHaveAttribute('aria-current', 'page');
    expect(useLibrarySectionStore.getState().section).toBe('subscriptions');
    fireEvent.click(shelf());
    await waitFor(() => expect(useLibrarySectionStore.getState().section).toBe('shelf'));
    expect(shelf()).toHaveAttribute('aria-current', 'page');
  });

  it('阅读知识面板可以打开详情，返回时回到原文阅读器', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    fireEvent.click(screen.getByText('打开知识完整页'));
    expect(await screen.findByText('学习主题详情')).toBeInTheDocument();
    fireEvent.click(screen.getByText('返回主题列表'));
    expect(screen.getByText('打开知识完整页')).toBeInTheDocument();
  });

  it('键盘只移动焦点，不会在用户确认前离开编辑页', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    // 侧栏项是普通按钮：焦点落上去、按方向键都不落屏，得真点一下才走确认那一步
    act(() => shelf().focus());
    fireEvent.keyDown(shelf(), { key: 'ArrowDown' });
    await waitFor(() => expect(shelf()).toHaveFocus());
    expect(topics()).toHaveAttribute('aria-current', 'page');
    expect(state.confirm).not.toHaveBeenCalled();
    expect(within(document.getElementById('app-page-panel')!).getByText('学习主题详情')).toBeInTheDocument();
  });
  it('订阅条目压栈打开，左栏还在，面包屑回订阅那一层', async () => {
    render(<App />);
    fireEvent.click(subs());
    fireEvent.click(await screen.findByText('打开条目'));
    expect(screen.getByText(/条目正文 item-1/)).toBeInTheDocument();
    // 读正文仍是资料库订阅档那一屏：左栏订阅源常驻（批七）
    expect(screen.getByText('订阅源左栏')).toBeInTheDocument();
    expect(subs()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅档'));
    expect(await screen.findByText('资料库内容')).toBeInTheDocument();
  });

  it('订阅源管理停在资料库那一屏，面包屑回列表视图', async () => {
    render(<App />);
    fireEvent.click(subs());
    fireEvent.click(await screen.findByText('管理订阅源'));
    expect(screen.getByText('订阅源管理')).toBeInTheDocument();
    expect(subs()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('回订阅列表'));
    expect(await screen.findByText('资料库内容')).toBeInTheDocument();
  });

  it('主导航不再有收件箱这一项', () => {
    render(<App />);
    expect(screen.queryByRole('button', { name: /收件箱/ })).not.toBeInTheDocument();
    // 一级项两个（资料库 / 主题）＋资料库下面两个子项，收件箱那一项已并进订阅
    expect([item('资料库'), topics(), shelf(), subs()]).toHaveLength(4);
  });

  it('资料库文件夹进入空间，阅读和知识页返回保留空间所选页面', async () => {
    render(<App />);
    fireEvent.click(shelf());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    // 点开即读（未读红点消失，见迁移 v100）
    expect(state.markOpened).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByText('选择共享概念'));
    fireEvent.click(screen.getByText('空间阅读原文'));
    await screen.findByText('打开知识完整页');
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByText('concepts/共享概念.md')).toBeInTheDocument();
    expect(shelf()).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByText('空间打开知识页'));
    fireEvent.click(await screen.findByText('返回主题列表'));
    expect(screen.getByText('concepts/共享概念.md')).toBeInTheDocument();
    fireEvent.click(screen.getByText('返回资料库列表'));
    expect(screen.getByText('资料库内容')).toBeInTheDocument();
  });

  it.each(['tab', 'reader', 'wiki'])('书籍空间保存失败时阻止 %s 导航，成功后可以离开', async target => {
    render(<App />);
    fireEvent.click(shelf());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    state.flush.mockResolvedValue(false);
    const leave = () => fireEvent.click(target === 'tab' ? topics() : screen.getByText(target === 'reader' ? '空间阅读原文' : '空间打开知识页'));
    leave();
    await waitFor(() => expect(state.flush).toHaveBeenCalledOnce());
    expect(screen.getByText('书籍空间')).toBeInTheDocument();
    state.flush.mockResolvedValue(true);
    leave();
    expect(await screen.findByText(target === 'tab' ? '打开学习主题' : target === 'reader' ? '打开知识完整页' : '学习主题详情')).toBeInTheDocument();
  });

  it('书籍空间选中路径绑定知识库根，切根不把旧选择带到新目录', async () => {
    const view = render(<App />);
    fireEvent.click(shelf());
    fireEvent.click(await screen.findByText('打开书籍文件夹'));
    fireEvent.click(screen.getByText('选择共享概念'));
    expect(screen.getByText('concepts/共享概念.md')).toBeInTheDocument();
    state.root = '/other-wiki';
    view.rerender(<App />);
    expect(screen.queryByText('concepts/共享概念.md')).not.toBeInTheDocument();
    expect(screen.getByText('书籍空间')).toBeInTheDocument();
  });

});
