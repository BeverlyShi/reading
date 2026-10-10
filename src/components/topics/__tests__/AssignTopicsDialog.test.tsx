/**
 * AssignTopicsDialog.test.tsx — 放进主题弹窗：单选预选、按状态分组、移动语义（从原主题移出再放进）、
 * 移回未归类、toast 文案与撤销、没有变化、搜索与新建主题跳转。
 *
 * 索引用真的 buildWikiIndex，落盘走真实 moveBooksToTopic / createTopicFile，磁盘命令打桩成内存文件。
 */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { parsePage } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { AssignTopicsDialog } from '../AssignTopicsDialog';

const state = vi.hoisted(() => ({
  root: '/wiki',
  files: new Map<string, string>(),
  index: null as unknown as WikiIndex,
  books: [] as Book[],
  refresh: vi.fn(async () => {}),
  markUserEdit: vi.fn(async () => {}),
  onDone: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  wiki: {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    createFile: vi.fn(),
    deleteFile: vi.fn(),
    seedWiki: vi.fn(async () => {}),
    listTree: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: state.books }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (s: unknown) => unknown) => select({ root: state.root, refreshTree: async () => {} }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ index: state.index }),
    { getState: () => ({ refresh: state.refresh, index: state.index }) },
  ),
}));
vi.mock('@/services/wiki/wikiService', () => state.wiki);
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));

const head = (status: string, bookIds: string[] = []) => `---\nstatus: ${status}\nbook_ids: [${bookIds.join(', ')}]\n---\n\n`;
const book = (id: string): Book => ({ id, filePath: `/${id}`, title: `资料${id}`, author: '', language: 'zh', format: 'article', createdAt: 1 });

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.books = [book('a'), book('b'), book('c')];
  state.files = new Map(Object.entries({
    'questions/研究一.md': head('部分回答', ['a', 'b']),
    'questions/研究二.md': head('未解答'),
    'questions/研究三.md': `${head('已回答')}正文 [[book:a]]`,
    'questions/空主题.md': head('未解答'),
  }));
  state.index = await buildWikiIndex({
    listTree: async () => [...state.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
    readFile: async rel => state.files.get(rel)!,
  });
  state.wiki.readFile.mockImplementation(async (_root: string, rel: string) => state.files.get(rel)!);
  state.wiki.writeFile.mockImplementation(async (_root: string, rel: string, text: string) => { state.files.set(rel, text); });
  state.wiki.createFile.mockImplementation(async (_root: string, rel: string, text: string) => { state.files.set(rel, text); });
});

function Harness({ ids }: { ids: string[] }) {
  const [open, setOpen] = useState<string[] | null>(ids);
  return <AssignTopicsDialog bookIds={open} onOpenChange={next => { if (!next) setOpen(null); }} onDone={state.onDone} />;
}

const box = (name: string) => screen.getByRole('radio', { name });
const NONE = '不放进任何主题（未归类）';
const bookIdsOf = (rel: string) => parsePage(state.files.get(rel)!).meta.bookIds;
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '确定' }));

describe('预选与列表', () => {
  it('多份资料同在一个主题：预选那个主题；按研究中 → 待研究 → 阶段完成分组，不写份数', async () => {
    render(<Harness ids={['a', 'b']} />);
    const dialog = await screen.findByRole('dialog', { name: '放进主题' });
    expect(dialog).toHaveTextContent('选中的资料只能放进一个主题，放进新主题会从原主题移出。');
    expect(within(dialog).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['研究中', '待研究', '阶段完成']);
    expect(box('研究一')).toHaveAttribute('aria-checked', 'true');
    expect(box('研究二')).toHaveAttribute('aria-checked', 'false');
    expect(box(NONE)).toHaveAttribute('aria-checked', 'false');
    expect(box('研究一')).not.toHaveTextContent(/\d/);
    expect(box('空主题')).not.toHaveTextContent(/\d/);
  });

  it('单份资料：写资料标题；正文引用到它的主题不算归属、不预选', async () => {
    render(<Harness ids={['a']} />);
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toHaveTextContent('「资料a」只能放进一个主题');
    expect(box('研究一')).toHaveAttribute('aria-checked', 'true');
    expect(box('研究三')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getAllByRole('radio').filter(el => el.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  });

  it('未归类资料预选「不放进任何主题」；各在各处时不预选，确定按钮不可点', async () => {
    const { unmount } = render(<Harness ids={['c']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    expect(box(NONE)).toHaveAttribute('aria-checked', 'true');
    unmount();

    render(<Harness ids={['a', 'c']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    expect(screen.getAllByRole('radio').every(el => el.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(screen.getByRole('button', { name: '确定' })).toBeDisabled();
  });
});

describe('确定', () => {
  it('选另一个主题 = 从原主题移出再放进，toast 说明；撤销反向执行', async () => {
    render(<Harness ids={['a']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    fireEvent.click(box('空主题'));
    expect(box('研究一')).toHaveAttribute('aria-checked', 'false');
    confirm();

    await waitFor(() => expect(state.onDone).toHaveBeenCalledWith(['questions/空主题.md']));
    expect(bookIdsOf('questions/空主题.md')).toEqual(['a']);
    expect(bookIdsOf('questions/研究一.md')).toEqual(['b']);
    expect(state.files.get('questions/研究三.md')).toContain('正文 [[book:a]]');
    expect(state.wiki.writeFile).toHaveBeenCalledTimes(2);
    expect(state.refresh).toHaveBeenCalledOnce();
    const [message, options] = state.toast.mock.calls[0];
    expect(message).toBe('已放进「空主题」，并从原主题移出');
    expect(screen.queryByRole('dialog', { name: '放进主题' })).not.toBeInTheDocument();

    options.action.onClick();
    await waitFor(() => expect(bookIdsOf('questions/研究一.md').sort()).toEqual(['a', 'b']));
    expect(bookIdsOf('questions/空主题.md')).toEqual([]);
  });

  it('选「不放进任何主题」：移回未归类', async () => {
    render(<Harness ids={['a']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    fireEvent.click(box(NONE));
    confirm();
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(
      '已移出主题，资料回到了「未归类」',
      expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) }),
    ));
    expect(bookIdsOf('questions/研究一.md')).toEqual(['b']);
    expect(state.onDone).toHaveBeenCalledWith([]);
  });

  it('没有变化：toast「没有变化」，不写盘', async () => {
    render(<Harness ids={['a']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    confirm();
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('没有变化'));
    expect(state.wiki.writeFile).not.toHaveBeenCalled();
    expect(state.onDone).toHaveBeenCalledWith([]);
  });
});

describe('搜索与新建主题', () => {
  it('搜索过滤主题；「新建主题」切到新建弹窗，搜索词当标题，建好后带着资料', async () => {
    render(<Harness ids={['c']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    fireEvent.change(screen.getByPlaceholderText('搜索主题'), { target: { value: '研究二' } });
    expect(screen.getAllByRole('radio').map(el => el.getAttribute('aria-label'))).toEqual(['研究二']);
    fireEvent.change(screen.getByPlaceholderText('搜索主题'), { target: { value: '新问题' } });
    expect(screen.getByText('没有匹配的主题')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    const dialog = await screen.findByRole('dialog', { name: '新建主题' });
    expect(within(dialog).getByRole('textbox', { name: '主题名称' })).toHaveValue('新问题');
    expect(screen.queryByRole('dialog', { name: '放进主题' })).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '想弄清的新问题' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.onDone).toHaveBeenCalledWith(['questions/新问题.md']));
    expect(bookIdsOf('questions/新问题.md')).toEqual(['c']);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建主题' })).not.toBeInTheDocument());
  });

  it('新建主题并放入：资料从原主题移过来，撤销时删掉新主题并放回原主题', async () => {
    render(<Harness ids={['a']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    fireEvent.change(screen.getByPlaceholderText('搜索主题'), { target: { value: '另起' } });
    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    const dialog = await screen.findByRole('dialog', { name: '新建主题' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '另起一个问题' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.onDone).toHaveBeenCalledWith(['questions/另起.md']));
    expect(bookIdsOf('questions/另起.md')).toEqual(['a']);
    expect(bookIdsOf('questions/研究一.md')).toEqual(['b']);

    const [, options] = state.toast.mock.lastCall!;
    options.action.onClick();
    await waitFor(() => expect(state.wiki.deleteFile).toHaveBeenCalledWith('/wiki', 'questions/另起.md'));
    await waitFor(() => expect(bookIdsOf('questions/研究一.md').sort()).toEqual(['a', 'b']));
  });
});
