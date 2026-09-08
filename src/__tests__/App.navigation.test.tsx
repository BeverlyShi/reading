import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPortal } from 'react-dom';
import App from '../App';
import { useAppTopBarStore } from '@/stores/appTopBarStore';

const state = vi.hoisted(() => ({
  dirty: false,
  root: '/wiki',
  indexedRoot: '/wiki',
  loading: false,
  error: null as string | null,
  index: { byType: { question: [{}, {}], output: [{}] }, readFailures: [] as string[] },
  confirm: vi.fn(async () => false),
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
  const books = [{ id: 'book-1', title: '测试书', format: 'epub' }];
  return { useBookStore: Object.assign(
    (select: (s: { books: typeof books }) => unknown) => select({ books }),
    { getState: () => ({ books }) },
  ) };
});
vi.mock('@/lib/nativeDialog', () => ({ confirmDialog: state.confirm }));
vi.mock('@/services/extensionImportService', () => ({ initExtensionImportListener: vi.fn() }));
vi.mock('@/services/mcpBridgeService', () => ({ initMcpBridgeListener: vi.fn() }));
vi.mock('@/services/output/outputService', () => ({
  isOutputRel: (rel: string) => rel.startsWith('输出/'),
  createOutputDoc: vi.fn(), listOutputDocs: vi.fn(), nextUntitledTitle: vi.fn(),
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
  WikiPage: ({ onBack, onOpenBook }: { onBack: () => void; onOpenBook: (id: string) => void }) => (
    <div><span>学习主题详情</span><button onClick={onBack}>返回主题列表</button><button onClick={() => onOpenBook('book-1')}>阅读原文</button></div>
  ),
}));
vi.mock('@/pages/LibraryPage', () => ({
  LibraryPage: ({ onImport }: { onImport: () => void }) => {
    const slot = useAppTopBarStore(s => s.actionsSlot);
    return <div>书库内容{slot && createPortal(<button onClick={onImport}>导入</button>, slot)}</div>;
  },
}));
vi.mock('@/pages/FullScreenReaderPage', () => ({
  FullScreenReaderPage: () => <button onClick={() => useAppTopBarStore.getState().setImmersive(true)}>沉浸阅读</button>,
}));
vi.mock('@/pages/OutputPage', () => ({
  OutputPage: ({ onOpenDoc }: { onOpenDoc: (rel: string) => void }) => (
    <button onClick={() => onOpenDoc('输出/doc.md')}>打开输出文档</button>
  ),
}));
vi.mock('@/pages/OutputDocPage', () => ({ OutputDocPage: () => <div>输出编辑器</div> }));

function tab(name: string) { return screen.getByRole('tab', { name: new RegExp(name) }); }

beforeEach(() => {
  state.dirty = false;
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.index.readFailures = [];
  state.confirm.mockReset().mockResolvedValue(false);
  useAppTopBarStore.setState({ immersive: false, actionsSlot: null });
});

describe('顶部主导航', () => {
  it('显示可信索引数量，详情保留所属 Tab，点击当前 Tab 返回列表', async () => {
    render(<App />);
    expect(tab('主题')).toHaveTextContent('主题2');
    expect(tab('主题')).toHaveAttribute('aria-controls', 'app-page-panel');
    expect(tab('书库')).toHaveTextContent(/^书库$/);
    expect(tab('输出')).toHaveTextContent(/^输出$/);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tab('主题').id);
    fireEvent.click(screen.getByText('打开学习主题'));
    expect(tab('主题')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tab('主题'));
    expect(await screen.findByText('打开学习主题')).toBeInTheDocument();
  });

  it.each(['old-root', 'loading', 'error', 'read-failure'])('索引 %s 时隐藏徽标', kind => {
    if (kind === 'old-root') state.indexedRoot = '/old';
    if (kind === 'loading') state.loading = true;
    if (kind === 'error') state.error = '读取失败';
    if (kind === 'read-failure') state.index.readFailures = ['questions/unreadable.md'];
    render(<App />);
    expect(tab('主题')).toHaveTextContent(/^主题$/);
    expect(tab('输出')).toHaveTextContent(/^输出$/);
  });

  it.each(['wiki', 'output'])('%s 未保存取消时保留详情和选中项，确认后才切换', async page => {
    render(<App />);
    if (page === 'output') fireEvent.click(tab('输出'));
    fireEvent.click(await screen.findByText(page === 'wiki' ? '打开学习主题' : '打开输出文档'));
    state.dirty = true;
    fireEvent.click(tab('书库'));
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(screen.getByText(page === 'wiki' ? '学习主题详情' : '输出编辑器')).toBeInTheDocument();
    expect(tab(page === 'wiki' ? '主题' : '输出')).toHaveAttribute('aria-selected', 'true');
    state.confirm.mockResolvedValue(true);
    fireEvent.click(tab('书库'));
    expect(await screen.findByText('书库内容')).toBeInTheDocument();
    expect(tab('书库')).toHaveAttribute('aria-selected', 'true');
  });

  it('阅读返回原主题，沉浸时收起全局导航，恢复后设置和 portal 导入仍可用', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    fireEvent.click(screen.getByText('阅读原文'));
    fireEvent.click(screen.getByText('沉浸阅读'));
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    act(() => useAppTopBarStore.getState().setImmersive(false));
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByText('学习主题详情')).toBeInTheDocument();
    fireEvent.click(tab('书库'));
    fireEvent.click(await screen.findByRole('button', { name: '导入' }));
    expect(screen.getByText('导入资料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'API 设置' }));
    expect(screen.getByText('API 密钥')).toBeInTheDocument();
  });

  it('箭头键仅移动焦点，不会在用户确认前离开编辑页', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('打开学习主题'));
    state.dirty = true;
    act(() => tab('主题').focus());
    fireEvent.keyDown(tab('主题'), { key: 'ArrowRight' });
    await waitFor(() => expect(tab('书库')).toHaveFocus());
    expect(tab('主题')).toHaveAttribute('aria-selected', 'true');
    expect(state.confirm).not.toHaveBeenCalled();
    expect(within(screen.getByRole('tabpanel')).getByText('学习主题详情')).toBeInTheDocument();
  });
});
