/**
 * bookStore.loadBooks.test.ts — 「至少成功加载过一次」标志：计数类展示靠它决定报不报数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as svc from '@/services/bookService';
import type { Book } from '@/types/book';
import { useBookStore } from '../bookStore';

vi.mock('@/services/bookService', () => ({ getAllBooks: vi.fn() }));
vi.mock('@/services/env', () => ({ isTauri: () => false }));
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
