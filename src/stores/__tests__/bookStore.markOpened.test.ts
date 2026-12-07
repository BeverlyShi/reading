// @vitest-environment node
/**
 * bookStore.markOpened.test.ts — 未读红点的「点开即消」（资料库未读提示）
 *
 * 覆盖：未读的书本地立刻置时间戳 + 落库；已读的书直接返回，不再发请求。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as svc from '@/services/bookService';
import type { Book } from '@/types/book';
import { useBookStore } from '../bookStore';

vi.mock('@/services/bookService', () => ({ markBookOpened: vi.fn(async () => {}) }));
vi.mock('@/services/env', () => ({ isDesktop: () => false }));
vi.mock('@/services/transcriptionService', () => ({
  startTranscription: vi.fn(),
  startPodcastTranscription: vi.fn(),
}));

const book = (id: string, firstOpenedAt: number | null): Book => ({
  id, filePath: `/${id}.epub`, title: id, author: '作者', language: 'zh',
  format: 'epub', createdAt: 100, firstOpenedAt,
});

beforeEach(() => {
  vi.clearAllMocks();
  useBookStore.setState({ books: [book('fresh', null), book('read', 500)] });
});

describe('bookStore.markOpened', () => {
  it('未读的书：本地立刻标已读并落库', () => {
    useBookStore.getState().markOpened('fresh');

    const updated = useBookStore.getState().books.find(b => b.id === 'fresh')!;
    expect(updated.firstOpenedAt).toEqual(expect.any(Number));
    // 内存与库用同一个时间戳
    expect(svc.markBookOpened).toHaveBeenCalledExactlyOnceWith('fresh', updated.firstOpenedAt);
  });

  it('已读的书：不改状态也不发请求', () => {
    useBookStore.getState().markOpened('read');

    expect(useBookStore.getState().books.find(b => b.id === 'read')!.firstOpenedAt).toBe(500);
    expect(svc.markBookOpened).not.toHaveBeenCalled();
  });

  it('书不在库里：静默返回', () => {
    useBookStore.getState().markOpened('missing');

    expect(svc.markBookOpened).not.toHaveBeenCalled();
  });
});
