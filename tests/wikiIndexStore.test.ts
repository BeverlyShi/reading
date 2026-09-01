/**
 * wikiIndexStore.test.ts — 索引的合并刷新（wiki 编辑器 · 自动保存联动）
 *
 * 自动保存每停笔一次就落一次盘，而全量重建是全库扫盘。两者直连会把打字变成连环扫盘，
 * 所以中间垫了合并窗口：窗口内重复调用只留最后一次，正在重建时让到下一轮。
 * 自己存的那一页还能更省——updatePageSoon 只重读这一页，全量留给外部改动兜底。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { emptyWikiIndex } from '@/services/wiki/wikiIndex';

const buildWikiIndex = vi.fn(async () => emptyWikiIndex());
const updateWikiIndexPage = vi.fn(() => emptyWikiIndex());
const readFile = vi.fn(async () => '正文');

vi.mock('@/services/wiki/wikiIndex', async () => {
  const actual = await vi.importActual<typeof import('@/services/wiki/wikiIndex')>('@/services/wiki/wikiIndex');
  return {
    ...actual,
    createWikiIndexPorts: () => ({ listTree: async () => [], readFile: (rel: string) => readFile(...([rel] as [])) }),
    buildWikiIndex: (...args: unknown[]) => buildWikiIndex(...(args as [])),
    updateWikiIndexPage: (...args: unknown[]) => updateWikiIndexPage(...(args as [])),
  };
});
vi.mock('@/services/wiki/pageAttribution', () => ({
  reconcile: async () => new Map(),
}));
vi.mock('@/services/wiki/reviewEngine', () => ({
  isReviewable: () => false,
  collectReviewStates: () => new Map(),
  loadReviewRows: async () => [],
  getReviewRow: async () => null,
  pageReviewState: () => 'never',
}));
vi.mock('@/services/wiki/wikiService', () => ({}));

const { useWikiIndexStore, __resetWikiIndexScheduling } = await import('@/stores/wikiIndexStore');
const { useWikiStore } = await import('@/stores/wikiStore');

beforeEach(() => {
  vi.useFakeTimers();
  buildWikiIndex.mockClear();
  updateWikiIndexPage.mockClear();
  readFile.mockClear();
  readFile.mockImplementation(async () => '正文');
  __resetWikiIndexScheduling();
  useWikiIndexStore.setState({ index: emptyWikiIndex(), loading: false });
  useWikiStore.setState({ root: '/wiki' });
});
afterEach(() => { vi.useRealTimers(); });

/** 走一趟全量，让后续的单页保存有底可增量改 */
async function seedFullIndex() {
  await useWikiIndexStore.getState().refresh();
  await vi.advanceTimersByTimeAsync(0);
  buildWikiIndex.mockClear();
  readFile.mockClear();
}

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

describe('updatePageSoon', () => {
  it('还没建过索引时退回全量：增量得有底才谈得上', async () => {
    useWikiIndexStore.getState().updatePageSoon('questions/a.md');
    await vi.advanceTimersByTimeAsync(1600);
    expect(buildWikiIndex).toHaveBeenCalledTimes(1);
  });

  it('连着存好几次只重读那一页一次，不再扫全库', async () => {
    await seedFullIndex();

    const { updatePageSoon } = useWikiIndexStore.getState();
    updatePageSoon('questions/a.md');
    updatePageSoon('questions/a.md');
    updatePageSoon('questions/a.md');
    await vi.advanceTimersByTimeAsync(1600);

    expect(buildWikiIndex).not.toHaveBeenCalled();
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledWith('questions/a.md');
    expect(updateWikiIndexPage).toHaveBeenCalledTimes(1);
  });

  it('这一页读不出来（改名/删掉）就退回全量', async () => {
    await seedFullIndex();
    readFile.mockRejectedValueOnce(new Error('读取失败'));

    useWikiIndexStore.getState().updatePageSoon('questions/a.md');
    await vi.advanceTimersByTimeAsync(1600);

    expect(updateWikiIndexPage).not.toHaveBeenCalled();
    expect(buildWikiIndex).toHaveBeenCalledTimes(1);
  });

  it('窗口里掺进一次全量请求，就整窗走全量', async () => {
    await seedFullIndex();

    const store = useWikiIndexStore.getState();
    store.updatePageSoon('questions/a.md');
    store.refreshSoon();
    await vi.advanceTimersByTimeAsync(1600);

    expect(buildWikiIndex).toHaveBeenCalledTimes(1);
    expect(updateWikiIndexPage).not.toHaveBeenCalled();
  });

  it('正在全量重建时不抢，排到下一轮', async () => {
    await seedFullIndex();
    let release = () => {};
    buildWikiIndex.mockImplementationOnce(
      () => new Promise(resolve => { release = () => resolve(emptyWikiIndex()); }),
    );
    void useWikiIndexStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(useWikiIndexStore.getState().loading).toBe(true);

    useWikiIndexStore.getState().updatePageSoon('questions/a.md');
    await vi.advanceTimersByTimeAsync(1600);
    expect(updateWikiIndexPage).not.toHaveBeenCalled(); // 那一趟读的盘面更新，让路

    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1600);
    expect(updateWikiIndexPage).toHaveBeenCalledTimes(1);
  });
});
