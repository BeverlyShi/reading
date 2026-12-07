import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportResult } from '@/stores/bookStore';
import type { ParseSource } from '@/services/parsers/base';
import type { ScanImportResult } from '@/services/photoService';
import { ImportModal } from '../ImportModal';

const state = vi.hoisted(() => ({
  desktop: false,
  pickBookFiles: vi.fn<() => Promise<ParseSource[]>>(),
  pickImportPaths: vi.fn<() => Promise<string[]>>(),
  scanImportPaths: vi.fn<(paths: string[]) => Promise<unknown>>(),
  createAlbum: vi.fn(),
  addAlbumVideos: vi.fn(),
  runImport: vi.fn(),
  importBook: vi.fn(),
  addImportedBook: vi.fn(),
  importBooks: vi.fn<(sources: ParseSource[], ...args: unknown[]) => Promise<ImportResult[]>>(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }),
  onOpenChange: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/services/env', () => ({ isDesktop: () => state.desktop }));
vi.mock('@/services/fileService', () => ({
  pickBookFiles: state.pickBookFiles,
  pickImportPaths: state.pickImportPaths,
  isSupportedImportPath: (path: string) => !path.endsWith('.mkv'),
  getExtension: (path: string) => path.split('.').pop() ?? '',
}));
vi.mock('@/services/photoService', () => ({
  scanImportPaths: state.scanImportPaths,
  createAlbum: state.createAlbum,
  addAlbumVideos: state.addAlbumVideos,
}));
vi.mock('@/services/bookService', () => ({ importBook: state.importBook }));
vi.mock('@/stores/bookStore', () => {
  const store = () => ({ importBooks: state.importBooks, books: [], addImportedBook: state.addImportedBook, patchBook: vi.fn() });
  return {
    useBookStore: Object.assign(
      (selector?: (value: ReturnType<typeof store>) => unknown) => (selector ? selector(store()) : store()),
      { getState: store },
    ),
  };
});
vi.mock('@/stores/photoStore', () => {
  const store = () => ({ importing: {}, runImport: state.runImport });
  return {
    usePhotoStore: Object.assign(
      (selector: (value: ReturnType<typeof store>) => unknown) => selector(store()),
      { getState: store },
    ),
  };
});
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: (selector: (value: { index: { byType: { question: [] } } }) => unknown) =>
    selector({ index: { byType: { question: [] } } }),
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
  state.desktop = false;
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
      undefined,
      { destDir: undefined },
    );
  });

  it('主题即文件夹：给了目标文件夹就原样交给导入（落进那个主题文件夹）', async () => {
    state.importBooks.mockResolvedValue([imported('url-book', 'article')]);
    render(<ImportModal open onOpenChange={state.onOpenChange} destDir="AI/论文" />);

    fireEvent.click(screen.getByRole('button', { name: /粘贴链接/ }));
    fireEvent.change(screen.getByPlaceholderText('https://example.com/article'), {
      target: { value: 'https://example.com/article' },
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '导入文章' })); });

    await waitFor(() => expect(state.importBooks).toHaveBeenCalledWith(
      [{ type: 'path', path: 'https://example.com/article' }],
      expect.any(Function),
      undefined,
      { destDir: 'AI/论文' },
    ));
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

  it('onImported 失败时提示已导入到待整理但关联失败，不提示导入失败', async () => {
    state.pickBookFiles.mockResolvedValue([source('/one.epub')]);
    state.importBooks.mockResolvedValue([imported('book-one')]);
    const onImported = vi.fn().mockRejectedValue(new Error('关联服务不可用'));
    renderModal(onImported);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });

    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith(expect.stringContaining('已导入到「待整理」')));
    expect(state.toast.error).not.toHaveBeenCalledWith('导入失败，请重试');
  });
});

const scanResult = (over: Partial<ScanImportResult> = {}): ScanImportResult => ({
  plan: {
    categories: [
      { kind: 'photo', count: 3, files: ['/trip/a.jpg', '/trip/b.jpg', '/trip/c.heic'] },
      { kind: 'video', count: 1, files: ['/trip/v.mp4'] },
      { kind: 'audio', count: 1, files: ['/trip/a.m4a'] },
      { kind: 'doc', count: 1, files: ['/trip/n.pdf'] },
      { kind: 'book', count: 1, files: ['/trip/b.epub'] },
    ],
    livePairs: {},
    skips: [
      { reason: 'system', count: 2, detail: '.DS_Store' },
      { reason: 'unsupported', count: 1, detail: 'ZIP' },
    ],
  },
  roots: ['/trip'],
  suggestedName: '京都',
  existingAlbumId: null,
  mtimes: { '/trip/v.mp4': 1000 },
  ...over,
});

describe('ImportModal 清点', () => {
  beforeEach(() => {
    state.desktop = true;
  });

  it('选了文件夹：出清点面板，五类默认全勾、自动跳过可展开、照片默认放进新建照片集', async () => {
    state.pickImportPaths.mockResolvedValue(['/trip']);
    state.scanImportPaths.mockResolvedValue(scanResult());
    renderModal();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });

    const rows = await screen.findAllByRole('checkbox');
    expect(rows.map(r => r.textContent)).toEqual(['照片3', '视频1', '音频1', '文档1', '书籍1']);
    expect(rows.every(r => r.getAttribute('aria-checked') === 'true')).toBe(true);

    expect(screen.queryByText('系统文件')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '自动跳过' }));
    expect(screen.getByText('系统文件')).toBeTruthy();
    expect(screen.getByText('.DS_Store 这类看不见的系统记录')).toBeTruthy();
    expect(screen.getByText('不支持的格式')).toBeTruthy();
    expect(screen.getByText('ZIP')).toBeTruthy();

    expect(screen.getByText('照片放进')).toBeTruthy();
    expect(screen.getByText('新建「京都」')).toBeTruthy();

    // 取消勾选照片：「照片放进」随之收起
    fireEvent.click(rows[0]);
    expect(rows[0].getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText('照片放进')).toBeNull();
    expect(state.importBooks).not.toHaveBeenCalled();
  });

  it('只选了几张照片和视频：不出面板，直接新建照片集导入并登记视频', async () => {
    const album = { id: 'album-1', title: '照片 2026-10-28', format: 'photos' };
    const video = { id: 'video-1', title: 'v', format: 'transcript' };
    state.pickImportPaths.mockResolvedValue(['/x/a.jpg', '/x/v.mp4']);
    state.scanImportPaths.mockResolvedValue(scanResult({
      plan: {
        categories: [
          { kind: 'photo', count: 1, files: ['/x/a.jpg'] },
          { kind: 'video', count: 1, files: ['/x/v.mp4'] },
        ],
        livePairs: {},
        skips: [],
      },
      roots: [],
      suggestedName: '照片 2026-10-28',
      mtimes: { '/x/v.mp4': 1000 },
    }));
    state.createAlbum.mockResolvedValue(album);
    state.runImport.mockResolvedValue({ imported: 1, failed: [] });
    state.importBook.mockResolvedValue(video);
    const onImported = vi.fn();
    renderModal(onImported);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });

    await waitFor(() => expect(onImported).toHaveBeenCalledWith(['album-1', 'video-1']));
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(state.createAlbum).toHaveBeenCalledWith({ title: '照片 2026-10-28', sourceDir: undefined });
    expect(state.runImport).toHaveBeenCalledWith({ albumId: 'album-1', files: ['/x/a.jpg'], livePairs: {} });
    expect(state.addAlbumVideos).toHaveBeenCalledWith('album-1', [{ bookId: 'video-1', takenAt: 1000 }]);
    expect(state.toast.success).toHaveBeenCalledWith('已导入 1 张照片到「照片 2026-10-28」，1 个文件');
    expect(state.importBooks).not.toHaveBeenCalled();
  });

  it('只选了文件、没有照片：照旧走 importBooks', async () => {
    state.pickImportPaths.mockResolvedValue(['/one.epub']);
    state.scanImportPaths.mockResolvedValue(scanResult({
      plan: { categories: [{ kind: 'book', count: 1, files: ['/one.epub'] }], livePairs: {}, skips: [] },
      roots: [],
    }));
    state.importBooks.mockResolvedValue([imported('book-one')]);
    const onImported = vi.fn();
    renderModal(onImported);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /点击选择文件/ })); });

    await waitFor(() => expect(onImported).toHaveBeenCalledWith(['book-one']));
    expect(state.importBooks).toHaveBeenCalledWith([{ type: 'path', path: '/one.epub' }], expect.any(Function), undefined, { destDir: undefined });
  });
});
