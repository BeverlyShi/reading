import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { AddMaterialsDialog } from '../AddMaterialsDialog';

const state = vi.hoisted(() => ({ books: [] as Book[] }));
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (value: { books: Book[] }) => unknown) => select({ books: state.books }),
}));

const book = (id: string, title: string): Book => ({
  id, filePath: `/${id}`, title, author: '', language: 'zh', format: 'article', createdAt: 1,
});

const files: Record<string, string> = {
  'questions/当前主题.md': '---\nstatus: 部分回答\nbook_ids: [b1]\n---\n\n',
  'questions/其他主题.md': '---\nstatus: 未解答\nbook_ids: [b3]\n---\n\n',
};

let index: WikiIndex;
beforeEach(async () => {
  state.books = [book('b1', '已在本主题'), book('b2', '未归类资料'), book('b3', '别处资料'), book('b4', '另一份未归类')];
  index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
});

function renderDialog(overrides: Partial<React.ComponentProps<typeof AddMaterialsDialog>> = {}) {
  const props = {
    open: true,
    topicTitle: '当前主题',
    topicRel: 'questions/当前主题.md',
    existingBookIds: ['b1'],
    index,
    onOpenChange: vi.fn(),
    onImport: vi.fn(),
    onConfirm: vi.fn(),
    ...overrides,
  };
  render(<AddMaterialsDialog {...props} />);
  return props;
}

describe('添加资料弹窗', () => {
  it('标题与说明照原型；候选先未归类后已在其他主题，本主题已有的不列', () => {
    renderDialog();
    const dialog = screen.getByRole('dialog', { name: '添加资料到「当前主题」' });
    expect(dialog).toHaveTextContent('从已有资料里挑；已在其他主题的会从原主题移过来。');
    expect(within(dialog).getByPlaceholderText('搜索资料')).toBeInTheDocument();

    const groups = within(dialog).getAllByRole('group');
    expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['未归类', '已在其他主题']);
    expect(within(groups[0]).getByText('未归类')).toBeInTheDocument();
    expect(groups[0].firstElementChild).not.toHaveTextContent(/\d/);
    expect(within(groups[0]).getAllByRole('checkbox').map(item => item.getAttribute('aria-label'))).toEqual(['未归类资料', '另一份未归类']);
    expect(within(groups[1]).getByRole('checkbox', { name: '别处资料' })).toHaveTextContent('已在其他主题');
    expect(within(groups[1]).getByRole('checkbox', { name: '别处资料' })).not.toHaveTextContent(/\d/);
    expect(within(dialog).queryByRole('checkbox', { name: '已在本主题' })).not.toBeInTheDocument();
  });

  it('没勾选时「添加」禁用；勾选后不写份数，确定报回勾选的资料', () => {
    const props = renderDialog();
    const add = screen.getByRole('button', { name: '添加' });
    expect(add).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '未归类资料' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '别处资料' }));
    expect(screen.getByRole('checkbox', { name: '未归类资料' })).toHaveAttribute('aria-checked', 'true');
    expect(add).toBeEnabled();
    expect(add).toHaveTextContent(/^添加$/);
    fireEvent.click(add);
    expect(props.onConfirm).toHaveBeenCalledWith(['b2', 'b3']);
  });

  it('搜索按标题过滤；导入新资料走主题内导入', () => {
    const props = renderDialog();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索资料' }), { target: { value: '别处' } });
    expect(screen.getAllByRole('checkbox').map(item => item.getAttribute('aria-label'))).toEqual(['别处资料']);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索资料' }), { target: { value: '没有这份' } });
    expect(screen.getByText('没有可添加的资料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '导入新资料' }));
    expect(props.onImport).toHaveBeenCalledOnce();
  });
});
