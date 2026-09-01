/**
 * wikiIndexStore.test.ts — 索引的合并刷新（wiki 编辑器 · 自动保存联动）
 *
 * 自动保存每停笔一次就落一次盘，而索引重建是全库扫盘。两者直连会把打字变成连环扫盘，
 * 所以中间垫了 refreshSoon()：窗口内重复调用只留最后一次，正在重建时让到下一轮。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { emptyWikiIndex } from '@/services/wiki/wikiIndex';

const buildWikiIndex = vi.fn(async () => emptyWikiIndex());

vi.mock('@/services/wiki/wikiIndex', async () => {
  const actual = await vi.importActual<typeof import('@/services/wiki/wikiIndex')>('@/services/wiki/wikiIndex');
  return {
    ...actual,
    createWikiIndexPorts: () => ({ listTree: async () => [], readFile: async () => '' }),
    buildWikiIndex: (...args: unknown[]) => buildWikiIndex(...(args as [])),
  };
});
vi.mock('@/services/wiki/pageAttribution', () => ({
  reconcile: async () => new Map(),
}));
vi.mock('@/services/wiki/reviewEngine', () => ({
  isReviewable: () => false,
  collectReviewStates: () => new Map(),
  loadReviewRows: async () => [],
}));
vi.mock('@/services/wiki/wikiService', () => ({}));

const { useWikiIndexStore } = await import('@/stores/wikiIndexStore');
const { useWikiStore } = await import('@/stores/wikiStore');

beforeEach(() => {
  vi.useFakeTimers();
  buildWikiIndex.mockClear();
  useWikiStore.setState({ root: '/wiki' });
});
afterEach(() => { vi.useRealTimers(); });

describe('refreshSoon', () => {
  it('连着存好几次只重建一次，且要等窗口过去才动手', async () => {
    const { refreshSoon } = useWikiIndexStore.getState();
    refreshSoon();
    await vi.advanceTimersByTimeAsync(1000);
    refreshSoon();
    await vi.advanceTimersByTimeAsync(1000);
    // 第二次把闹钟推后了，这会儿还不该扫盘
    expect(buildWikiIndex).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);
    expect(buildWikiIndex).toHaveBeenCalledTimes(1);
  });

  it('正在重建时不抢，排到下一轮', async () => {
    let release = () => {};
    buildWikiIndex.mockImplementationOnce(
      () => new Promise(resolve => { release = () => resolve(emptyWikiIndex()); }),
    );
    void useWikiIndexStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(useWikiIndexStore.getState().loading).toBe(true);

    useWikiIndexStore.getState().refreshSoon();
    await vi.advanceTimersByTimeAsync(1600);
    expect(buildWikiIndex).toHaveBeenCalledTimes(1); // 上一趟还没跑完，让路

    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1600);
    expect(buildWikiIndex).toHaveBeenCalledTimes(2);
  });
});
