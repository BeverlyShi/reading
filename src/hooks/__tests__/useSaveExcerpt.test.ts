/**
 * useSaveExcerpt.test — 阅读器「摘录」动作的入口（阅读器摘录 · 批 2）
 *
 * 盯三件事：没设 wiki 根就只提示不写盘；索引不是当前根建的先重建一次（不然找不到已有摘录页，
 * 会白建第二页）；写成之后通知那一页重读、刷新文件树与索引。
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appendExcerpt } from '@/services/wiki/excerpts';
import { emptyWikiIndex } from '@/services/wiki/wikiIndex';
import { __resetWikiIndexScheduling, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useSaveExcerpt } from '../useSaveExcerpt';

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/services/wiki/excerpts', () => ({ appendExcerpt: vi.fn() }));

const entry = { bookId: 'b1', bookTitle: '深度学习', text: '划下的一段', position: 'para:12' };

beforeEach(() => {
  vi.clearAllMocks();
  __resetWikiIndexScheduling();
  vi.mocked(appendExcerpt).mockResolvedValue({ rel: 'excerpts/深度学习.md', blockId: 'k3f9a2', blockIds: ['k3f9a2'] });
  useWikiIndexStore.setState({ index: emptyWikiIndex(), indexedRoot: '/wiki', loading: false, error: null });
  useWikiStore.setState({ root: '/wiki', tree: [] });
});

describe('useSaveExcerpt', () => {
  it('没设知识库目录：提示一句，不写盘', async () => {
    useWikiStore.setState({ root: null });
    const { result } = renderHook(() => useSaveExcerpt());
    expect(await result.current(entry)).toBeNull();
    expect(appendExcerpt).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('请先在知识库里设置目录，才能保存摘录');
  });

  it('写成：条目带上占用的页面名，写完通知重读并刷新树与索引', async () => {
    const refresh = vi.fn(async () => {});
    const refreshTree = vi.fn(async () => {});
    useWikiIndexStore.setState({ refresh });
    useWikiStore.setState({ refreshTree });
    const { result } = renderHook(() => useSaveExcerpt());
    expect(await result.current(entry)).toMatchObject({ rel: 'excerpts/深度学习.md', blockId: 'k3f9a2' });
    expect(vi.mocked(appendExcerpt).mock.calls[0][2]).toMatchObject({ ...entry, takenTitles: [] });
    expect(useWikiStore.getState().lastExternalWrite?.rel).toBe('excerpts/深度学习.md');
    expect(refreshTree).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('已加入摘录');
  });

  it('索引不是当前根建出来的：先重建一次再追加', async () => {
    const refresh = vi.fn(async () => { useWikiIndexStore.setState({ indexedRoot: '/wiki' }); });
    useWikiIndexStore.setState({ indexedRoot: null, refresh });
    const { result } = renderHook(() => useSaveExcerpt());
    await result.current(entry);
    expect(refresh).toHaveBeenCalledTimes(2); // 追加前重建一次，写完刷新一次
    expect(appendExcerpt).toHaveBeenCalled();
  });

  it('写盘失败：提示原因，返回 null', async () => {
    vi.mocked(appendExcerpt).mockRejectedValue(new Error('磁盘满了'));
    const { result } = renderHook(() => useSaveExcerpt());
    expect(await result.current(entry)).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('磁盘满了');
  });
});
