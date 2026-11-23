import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';

const mocks = vi.hoisted(() => ({
  importBook: vi.fn(),
  scan: vi.fn(),
  refresh: vi.fn(async () => {}),
  settle: vi.fn(),
  books: [] as Array<Partial<Book>>,
  addImportedBook: vi.fn(),
}));

vi.mock('@/services/bookService', () => ({ importBook: mocks.importBook }));
vi.mock('@/services/photoService', () => ({ scanImportPaths: mocks.scan }));
vi.mock('@/services/sources/bookFolders', () => ({ refreshWikiViews: mocks.refresh }));
vi.mock('@/services/sources/bookRefs', () => ({ settleDuplicates: mocks.settle }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: { getState: () => ({ books: mocks.books, addImportedBook: mocks.addImportedBook, patchBook: vi.fn() }) },
}));

import { useTreeImportStore, type DroppedFile, type TreeImportSummary } from '../treeImportStore';

const file = (name: string, isDir = false): DroppedFile => ({ path: `/d/${name}`, name, size: 10, isDir });
const book = (id: string, title: string, relPath: string) => ({ id, title, relPath }) as Book;

function drop(files: DroppedFile[], dir = '主题') {
  return new Promise<TreeImportSummary>(resolve => { useTreeImportStore.getState().enqueue('/wiki', dir, files, resolve); });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.books = [];
  useTreeImportStore.setState({ items: [], flashBookId: null });
});

describe('拖入导入队列', () => {
  it('放下立刻占位，一个一个导，全部结束才报一次结果', async () => {
    let finishFirst!: (value: Book) => void;
    mocks.importBook
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValueOnce(book('b2', '乙', '主题/乙.pdf'));
    const finished = drop([file('甲.pdf'), file('乙.pdf')]);
    expect(useTreeImportStore.getState().items.map(item => [item.name, item.status])).toEqual([['甲', 'importing'], ['乙', 'queued']]);
    expect(mocks.importBook).toHaveBeenCalledTimes(1);
    finishFirst(book('b1', '甲', '主题/甲.pdf'));
    const summary = await finished;
    expect(summary.imported.map(item => item.bookId)).toEqual(['b1', 'b2']);
    expect(summary.failed).toEqual([]);
    expect(mocks.refresh).toHaveBeenCalled();
    expect(mocks.importBook.mock.calls[0][5]).toEqual({ destDir: '主题', quiet: true });
  });

  it('失败的行留着，可以重试，重试成功再报一次', async () => {
    mocks.importBook.mockRejectedValueOnce(new Error('坏文件'));
    const summary = await drop([file('坏.pdf')]);
    expect(summary.failed).toHaveLength(1);
    const [item] = useTreeImportStore.getState().items;
    expect(item.status).toBe('failed');

    mocks.importBook.mockResolvedValueOnce(book('b1', '坏', '主题/坏.pdf'));
    const retried = new Promise<void>(resolve => {
      const stop = useTreeImportStore.subscribe(state => {
        if (state.items[0]?.status === 'done') { stop(); resolve(); }
      });
    });
    useTreeImportStore.getState().retry(item.id);
    await retried;
    expect(useTreeImportStore.getState().items[0].rel).toBe('主题/坏.pdf');
  });

  it('撞上已有的：不留占位，按重复规则处理；本主题已有的那一行闪一下', async () => {
    mocks.books = [{ id: 'old', title: '旧书' }];
    mocks.importBook.mockRejectedValueOnce(Object.assign(new Error('DUPLICATE'), { existingBookId: 'old' }));
    mocks.settle.mockResolvedValueOnce({ same: ['旧书'], moved: [], refs: [] });
    const summary = await drop([file('旧书.epub')]);
    expect(summary.outcome.same).toEqual(['旧书']);
    expect(useTreeImportStore.getState().items).toEqual([]);
    expect(useTreeImportStore.getState().flashBookId).toBe('old');
  });

  it('文件夹清点后换成里面的文件，子文件夹结构照搬', async () => {
    mocks.scan.mockResolvedValueOnce({ roots: ['/d/研报'], plan: { categories: [{ kind: 'doc', files: ['/d/研报/一季度/甲.pdf'] }] } });
    mocks.importBook.mockResolvedValueOnce(book('b1', '甲', '主题/研报/一季度/甲.pdf'));
    const finished = drop([file('研报', true)]);
    expect(useTreeImportStore.getState().items[0]).toMatchObject({ name: '研报', status: 'scanning', folder: true });
    const summary = await finished;
    expect(summary.imported[0].rel).toBe('主题/研报/一季度/甲.pdf');
    expect(mocks.importBook.mock.calls[0][5]).toEqual({ destDir: '主题/研报/一季度', quiet: true });
  });

  it('文件夹里什么都没有：报出来，不留行', async () => {
    mocks.scan.mockResolvedValueOnce({ roots: ['/d/空'], plan: { categories: [] } });
    const summary = await drop([file('空', true)]);
    expect(summary.emptyFolders).toEqual(['空']);
    expect(useTreeImportStore.getState().items).toEqual([]);
  });

  it('排队中的可以取消，正在导入的取消不了', async () => {
    let finishFirst!: (value: Book) => void;
    mocks.importBook.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
    const finished = drop([file('甲.pdf'), file('乙.pdf')]);
    const [first, second] = useTreeImportStore.getState().items;
    useTreeImportStore.getState().remove(first.id);
    useTreeImportStore.getState().remove(second.id);
    expect(useTreeImportStore.getState().items.map(item => item.id)).toEqual([first.id]);
    finishFirst(book('b1', '甲', '主题/甲.pdf'));
    expect((await finished).imported).toHaveLength(1);
    expect(mocks.importBook).toHaveBeenCalledTimes(1);
  });
});
