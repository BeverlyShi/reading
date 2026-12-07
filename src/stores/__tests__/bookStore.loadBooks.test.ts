// @vitest-environment node
/**
 * bookStore.loadBooks.test.ts — 「至少成功加载过一次」标志：计数类展示靠它决定报不报数；
 * 以及重读书单前先等没写完的进度落库，免得旧进度盖回内存里的新进度。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as svc from '@/services/bookService';
import type { Book, BookProgress } from '@/types/book';
import { useBookStore } from '../bookStore';
import { getProgress } from '../entityCache';

vi.mock('@/services/bookService', () => ({ getAllBooks: vi.fn(), saveProgress: vi.fn(), flushProgress: vi.fn(async () => {}) }));
vi.mock('@/services/env', () => ({ isDesktop: () => false }));
vi.mock('@/services/transcriptionService', () => ({
  startTranscription: vi.fn(),
  startPodcastTranscription: vi.fn(),
}));

const book = (id: string): Book => ({
  id, filePath: `/${id}.epub`, title: id, author: '作者', language: 'zh', format: 'epub', createdAt: 100,
});

beforeEach(() => {
  vi.clearAllMocks();
  useBookStore.setState({ books: [], loaded: false, loading: false, error: null });
});

describe('bookStore.loadBooks', () => {
  it('初始未加载；成功后置 loaded 并落书', async () => {
    expect(useBookStore.getState().loaded).toBe(false);
    vi.mocked(svc.getAllBooks).mockResolvedValueOnce([book('a')]);
    await useBookStore.getState().loadBooks();
    expect(useBookStore.getState()).toMatchObject({ loaded: true, loading: false, error: null });
    expect(useBookStore.getState().books.map(b => b.id)).toEqual(['a']);
  });

  it('失败只记 error，loaded 保持为假', async () => {
    vi.mocked(svc.getAllBooks).mockRejectedValueOnce(new Error('db locked'));
    await useBookStore.getState().loadBooks();
    expect(useBookStore.getState()).toMatchObject({ loaded: false, loading: false });
    expect(useBookStore.getState().error).toContain('db locked');
  });

  it('加载过一次后再失败，loaded 不回退', async () => {
    vi.mocked(svc.getAllBooks).mockResolvedValueOnce([book('a')]).mockRejectedValueOnce(new Error('x'));
    await useBookStore.getState().loadBooks();
    await useBookStore.getState().loadBooks();
    expect(useBookStore.getState().loaded).toBe(true);
  });
});

describe('bookStore.loadBooks 等进度落库', () => {
  const progress = (percent: number): BookProgress => ({
    cfiPosition: `epubcfi(/6/${percent})`, progressPercent: percent, lastReadAt: percent,
  });

  /** 手动控制 resolve / reject 的写库桩 */
  const deferredWrite = () => {
    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    vi.mocked(svc.saveProgress).mockReturnValueOnce(promise);
    return { resolve, reject };
  };

  const flush = () => new Promise(r => setTimeout(r, 0));

  it('写库没完成时调 loadBooks：等写完才读库，最终是新进度', async () => {
    useBookStore.setState({ books: [{ ...book('a'), progress: progress(10) }] });
    const write = deferredWrite();

    const before = useBookStore.getState().books;
    const saving = useBookStore.getState().saveProgress('a', progress(40));
    // 进度只进 progress 实体，不替换 books（存进度不牵动书库订阅方）
    expect(getProgress('a')?.progressPercent).toBe(40);
    expect(useBookStore.getState().books).toBe(before);

    vi.mocked(svc.getAllBooks).mockResolvedValueOnce([{ ...book('a'), progress: progress(40) }]);
    const loading = useBookStore.getState().loadBooks();
    await flush();
    expect(svc.getAllBooks).not.toHaveBeenCalled();

    // 读库前先把防抖中的进度写出去
    expect(svc.flushProgress).toHaveBeenCalledOnce();
    write.resolve();
    await Promise.all([saving, loading]);
    expect(svc.getAllBooks).toHaveBeenCalledOnce();
    expect(getProgress('a')?.progressPercent).toBe(40);
  });

  it('写库失败：loadBooks 照常读库不卡住，之后不再等待', async () => {
    useBookStore.setState({ books: [{ ...book('a'), progress: progress(10) }] });
    const write = deferredWrite();

    const saving = useBookStore.getState().saveProgress('a', progress(40));
    const saveResult = expect(saving).rejects.toThrow('disk full');

    vi.mocked(svc.getAllBooks).mockResolvedValue([{ ...book('a'), progress: progress(10) }]);
    const loading = useBookStore.getState().loadBooks();
    await flush();
    expect(svc.getAllBooks).not.toHaveBeenCalled();

    write.reject(new Error('disk full'));
    await saveResult;
    await loading;
    expect(svc.getAllBooks).toHaveBeenCalledOnce();
    expect(useBookStore.getState()).toMatchObject({ loaded: true, loading: false, error: null });

    // 集合已清空：再读一次不等任何写库，直接进到 getAllBooks
    void useBookStore.getState().loadBooks();
    await flush();
    expect(svc.getAllBooks).toHaveBeenCalledTimes(2);
  });
});
