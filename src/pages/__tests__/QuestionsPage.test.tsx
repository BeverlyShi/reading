import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { QuestionsPage } from '../QuestionsPage';

const state = vi.hoisted(() => ({
  root: '/test-wiki',
  createFile: vi.fn(async () => {}),
  deleteFile: vi.fn(async () => {}),
  refreshTree: vi.fn(async () => {}),
  refreshIndex: vi.fn(async () => {}),
  markUserEdit: vi.fn(async () => {}),
  seedWiki: vi.fn(async () => {}),
  onOpenPage: vi.fn(),
  toastError: vi.fn(),
  page: { rel: 'questions/阅读习惯.md', title: '阅读习惯', status: '未解答' } as WikiPage,
}));

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (selector: (value: unknown) => unknown) => selector({ refreshTree: state.refreshTree }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({
    index: { byType: { question: [state.page] }, byRel: new Map([[state.page.rel, state.page]]) },
    attribution: new Map(),
    reviewStates: new Map(),
    refresh: state.refreshIndex,
  }),
}));
vi.mock('@/services/wiki/wikiService', () => ({
  createFile: state.createFile,
  deleteFile: state.deleteFile,
  seedWiki: state.seedWiki,
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));
vi.mock('sonner', () => ({ toast: { error: state.toastError, success: vi.fn() } }));
vi.mock('@/components/wiki/WikiTabShared', () => ({
  useWikiTree: () => ({ root: state.root }),
  WikiRootPrompt: () => <div>选择知识库目录</div>,
}));
vi.mock('@/components/wiki/ReviewAnnotation', () => ({ ReviewBanner: () => null }));
vi.mock('@/components/wiki/QuestionColumns', () => ({
  QuestionColumns: ({ onCreate, onDelete }: {
    onCreate: (status: QuestionStatus) => void;
    onDelete: (page: WikiPage) => void;
  }) => (
    <div>
      <button onClick={() => onCreate('未解答')}>新建待研究主题</button>
      <button onClick={() => onCreate('部分回答')}>新建研究中主题</button>
      <button onClick={() => onCreate('已回答')}>新建阶段完成主题</button>
      <button onClick={() => onDelete(state.page)}>删除阅读习惯</button>
    </div>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.createFile.mockResolvedValue(undefined);
  state.deleteFile.mockResolvedValue(undefined);
});

describe('QuestionsPage', () => {
  it('移除内容区主题标题与全局新建入口，保留各列新建', () => {
    render(<QuestionsPage onOpenPage={state.onOpenPage} />);
    expect(screen.queryByRole('heading', { name: '主题' })).toBeNull();
    expect(screen.queryByRole('button', { name: '新建学习主题' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^新建/ })).toHaveLength(3);
  });

  it.each([
    ['待研究', '未解答'],
    ['研究中', '部分回答'],
    ['阶段完成', '已回答'],
  ])('从%s列新建原生主题文档并保留对应状态', async (label, status) => {
    render(<QuestionsPage onOpenPage={state.onOpenPage} />);
    fireEvent.click(screen.getByRole('button', { name: `新建${label}主题` }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '系统思维' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建主题' }));
    await waitFor(() => expect(state.createFile).toHaveBeenCalledWith(
      '/test-wiki', 'questions/系统思维.md', expect.any(String),
    ));
    const content = (state.createFile.mock.calls[0] as unknown as [string, string, string])[2];
    const document = JSON.parse(content);
    expect(document).toMatchObject({
      format: 'reading-topic', version: 1,
      head: expect.stringContaining(`status: ${status}\n`),
      doc: { type: 'doc', content: expect.any(Array) },
    });
    await waitFor(() => expect(state.onOpenPage).toHaveBeenCalledWith('questions/系统思维.md'));
    expect(state.markUserEdit).toHaveBeenCalled();
    expect(state.refreshTree).toHaveBeenCalled();
    expect(state.refreshIndex).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('新建失败保留输入内容以便重试', async () => {
    state.createFile.mockRejectedValueOnce(new Error('文件已存在'));
    render(<QuestionsPage onOpenPage={state.onOpenPage} />);
    fireEvent.click(screen.getByRole('button', { name: '新建研究中主题' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '系统思维' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建主题' }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalledWith('文件已存在'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('系统思维');
    expect(state.onOpenPage).not.toHaveBeenCalled();
  });

  it('删除需要 AlertDialog 确认，取消不删除', async () => {
    render(<QuestionsPage onOpenPage={state.onOpenPage} />);
    fireEvent.click(screen.getByRole('button', { name: '删除阅读习惯' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(state.deleteFile).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/不会删除「全部资料」/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(state.deleteFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '删除阅读习惯' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: /删除/ }));
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledWith('/test-wiki', state.page.rel));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(state.refreshTree).toHaveBeenCalled();
    expect(state.refreshIndex).toHaveBeenCalled();
  });

  it('删除失败保留确认弹窗，允许再次确认', async () => {
    state.deleteFile.mockRejectedValueOnce(new Error('磁盘暂不可写'));
    render(<QuestionsPage onOpenPage={state.onOpenPage} />);
    fireEvent.click(screen.getByRole('button', { name: '删除阅读习惯' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /删除/ }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalledWith('磁盘暂不可写'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /删除/ })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: /删除/ }));
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});
