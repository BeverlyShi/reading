/**
 * AssignTopicsDialog.test.tsx — 放进主题弹窗：预勾选、按状态分组、加入与移出差集、toast 文案与撤销、
 * 正文引用提示、没有变化、搜索与新建主题跳转。
 *
 * 索引用真的 buildWikiIndex，落盘走真实 setBooksTopics / createTopicFile，磁盘命令打桩成内存文件。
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
    { getState: () => ({ refresh: state.refresh }) },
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
    'questions/研究二.md': head('未解答', ['a']),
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

const box = (name: string) => screen.getByRole('checkbox', { name });
const bookIdsOf = (rel: string) => parsePage(state.files.get(rel)!).meta.bookIds;
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '确定' }));

describe('预勾选与列表', () => {
  it('多份资料：只勾同时包含全部选中资料的主题；按研究中 → 待研究 → 阶段完成分组，不写份数', async () => {
    render(<Harness ids={['a', 'b']} />);
    const dialog = await screen.findByRole('dialog', { name: '放进主题' });
    expect(dialog).toHaveTextContent('选中的资料可以同时放进多个主题，资料本身始终只有一份。');
    expect(within(dialog).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['研究中', '待研究', '阶段完成']);
    expect(box('研究一')).toHaveAttribute('aria-checked', 'true');
    expect(box('研究二')).toHaveAttribute('aria-checked', 'false');
    expect(box('研究三')).toHaveAttribute('aria-checked', 'false');
    expect(box('研究一')).not.toHaveTextContent(/\d/);
    expect(box('空主题')).not.toHaveTextContent(/\d/);
  });

  it('单份资料：写资料标题；正文引用到它的主题也算已勾', async () => {
    render(<Harness ids={['a']} />);
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toHaveTextContent('「资料a」可以同时放进多个主题');
    expect(box('研究一')).toHaveAttribute('aria-checked', 'true');
    expect(box('研究二')).toHaveAttribute('aria-checked', 'true');
    expect(box('研究三')).toHaveAttribute('aria-checked', 'true');
    expect(box('空主题')).toHaveAttribute('aria-checked', 'false');
  });
});

describe('确定', () => {
  it('新勾上的加入、取消勾选的移出，toast 汇总；撤销反向执行', async () => {
    render(<Harness ids={['a']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    fireEvent.click(box('研究二'));
    fireEvent.click(box('空主题'));
    confirm();

    await waitFor(() => expect(state.onDone).toHaveBeenCalledWith(['questions/空主题.md']));
    expect(bookIdsOf('questions/空主题.md')).toEqual(['a']);
    expect(bookIdsOf('questions/研究二.md')).toEqual([]);
    expect(state.wiki.writeFile).toHaveBeenCalledTimes(2);
    expect(state.refresh).toHaveBeenCalledOnce();
    const [message, options] = state.toast.mock.calls[0];
    expect(message).toBe('已放进「空主题」，并移出 1 个主题');
    expect(screen.queryByRole('dialog', { name: '放进主题' })).not.toBeInTheDocument();

    options.action.onClick();
    await waitFor(() => expect(bookIdsOf('questions/研究二.md')).toEqual(['a']));
    expect(bookIdsOf('questions/空主题.md')).toEqual([]);
  });

  it('只有移出：「已从 N 个主题移出，资料还在」，正文还引用着时追加说明', async () => {
    render(<Harness ids={['a']} />);
    await screen.findByRole('dialog', { name: '放进主题' });
    fireEvent.click(box('研究三'));
    confirm();
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(
      '已从 1 个主题移出，资料还在（正文里还引用着它，仍会算在主题里）',
      expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) }),
    ));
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
    expect(screen.getAllByRole('checkbox').map(el => el.getAttribute('aria-label'))).toEqual(['研究二']);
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
});
