import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportResult } from '@/stores/bookStore';
import type { ParseSource } from '@/services/parsers/base';
import { ImportModal } from '../ImportModal';

const state = vi.hoisted(() => ({
  pickBookFiles: vi.fn<() => Promise<ParseSource[]>>(),
  importBooks: vi.fn<(sources: ParseSource[], ...args: unknown[]) => Promise<ImportResult[]>>(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }),
  onOpenChange: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/services/fileService', () => ({
  pickBookFiles: state.pickBookFiles,
  isSupportedImportPath: (path: string) => !path.endsWith('.mkv'),
  getExtension: (path: string) => path.split('.').pop() ?? '',
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector?: (value: { importBooks: typeof state.importBooks }) => unknown) => {
    const store = { importBooks: state.importBooks };
    return selector ? selector(store) : store;
  },
}));

const source = (path: string): ParseSource => ({ type: 'path', path });
const imported = (id: string, format: 'article' | 'epub' = 'epub'): ImportResult => ({
  filePath: `/${id}`,
  book: {
    id, filePath: `/${id}`, title: id, author: '', language: 'en', format, createdAt: 1,
  },
});

function renderModal(onImported?: (bookIds: string[]) => void | Promise<void>) {
  return render(<ImportModal open onOpenChange={state.onOpenChange} onImported={onImported} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.pickBookFiles.mockResolvedValue([]);
  state.importBooks.mockResolvedValue([]);
});

describe('ImportModal', () => {
  it('部分成功时只回调本次成功的文件 ID', async () => {
    state.pickBookFiles.mockResolvedValue([source('/one.epub'), source('/duplicate.epub'), source('/bad.epub')]);
    state.importBooks.mockResolvedValue([
      imported('book-one'),
      { filePath: '/duplicate.epub', error: 'DUPLICATE' },
      { filePath: '/bad.epub', error: 'PARSE_FAILED' },
    ]);
    const onImported = vi.fn();
    renderModal(onImported);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });

    await waitFor(() => expect(onImported).toHaveBeenCalledWith(['book-one']));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported.mock.calls[0][0]).not.toContain('duplicate');
    expect(onImported.mock.calls[0][0]).not.toContain('bad');
    expect(state.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('URL 成功时回调导入文章的 book ID', async () => {
    state.importBooks.mockResolvedValue([imported('url-book', 'article')]);
    const onImported = vi.fn();
    renderModal(onImported);

    fireEvent.click(screen.getByRole('button', { name: /粘贴链接/ }));
    fireEvent.change(screen.getByPlaceholderText('https://example.com/article'), {
      target: { value: 'https://example.com/article' },
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '导入文章' })); });

    await waitFor(() => expect(onImported).toHaveBeenCalledWith(['url-book']));
    expect(state.importBooks).toHaveBeenCalledWith(
      [{ type: 'path', path: 'https://example.com/article' }],
      expect.any(Function),
    );
  });

  it('全部重复或解析失败时不回调 onImported', async () => {
    state.pickBookFiles.mockResolvedValue([source('/duplicate.epub'), source('/bad.epub')]);
    state.importBooks.mockResolvedValue([
      { filePath: '/duplicate.epub', error: 'DUPLICATE' },
      { filePath: '/bad.epub', error: 'PARSE_FAILED' },
    ]);
    const onImported = vi.fn();
    renderModal(onImported);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith('1 个文件解析失败'));
    expect(onImported).not.toHaveBeenCalled();
    expect(state.onOpenChange).not.toHaveBeenCalled();
  });

  it('onImported 失败时提示已导入到未归类但关联失败，不提示导入失败', async () => {
    state.pickBookFiles.mockResolvedValue([source('/one.epub')]);
    state.importBooks.mockResolvedValue([imported('book-one')]);
    const onImported = vi.fn().mockRejectedValue(new Error('关联服务不可用'));
    renderModal(onImported);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });

    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith(expect.stringContaining('已导入到「未归类」')));
    expect(state.toast.error).not.toHaveBeenCalledWith('导入失败，请重试');
  });
});
