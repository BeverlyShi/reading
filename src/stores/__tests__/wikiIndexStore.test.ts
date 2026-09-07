import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listTree, readFile, type WikiEntry } from '@/services/wiki/wikiService';
import { useWikiStore } from '../wikiStore';
import { __resetWikiIndexScheduling, useWikiIndexStore } from '../wikiIndexStore';

vi.mock('@/services/wiki/wikiService', () => ({ listTree: vi.fn(), readFile: vi.fn() }));
vi.mock('@/services/wiki/pageAttribution', () => ({ reconcile: vi.fn(async () => new Map()) }));
vi.mock('@/services/wiki/reviewEngine', () => ({
  isReviewable: () => false,
  loadReviewRows: vi.fn(async () => []),
  collectReviewStates: () => new Map(),
  getReviewRow: vi.fn(async () => null),
  pageReviewState: () => 'clean',
}));

const tree = (rel: string): WikiEntry[] => [{ relPath: rel, name: rel.split('/').pop()!, isDir: false }];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetWikiIndexScheduling();
  useWikiIndexStore.setState(useWikiIndexStore.getInitialState(), true);
  useWikiStore.setState({ root: '/wiki/a' });
  vi.mocked(listTree).mockReset().mockResolvedValue(tree('questions/A.md'));
  vi.mocked(readFile).mockReset().mockResolvedValue('# 内容');
});

describe('wikiIndexStore · 地图索引的根与失败状态', () => {
  it('同根列树失败保留上次索引，错误不伪装成成功空库，恢复后清除错误', async () => {
    await useWikiIndexStore.getState().refresh();
    const previous = useWikiIndexStore.getState().index;
    vi.mocked(listTree).mockRejectedValueOnce(new Error('断开'));
    await useWikiIndexStore.getState().refresh();
    expect(useWikiIndexStore.getState()).toMatchObject({ index: previous, indexedRoot: '/wiki/a', loading: false });
    expect(useWikiIndexStore.getState().index).toBe(previous);
    expect(useWikiIndexStore.getState().error).toContain('读取失败');
    await useWikiIndexStore.getState().refresh();
    expect(useWikiIndexStore.getState().error).toBeNull();
  });

  it('切根先清旧内容，新根读取失败也不会展示上一个库', async () => {
    await useWikiIndexStore.getState().refresh();
    const pending = deferred<WikiEntry[]>();
    vi.mocked(listTree).mockReturnValueOnce(pending.promise);
    useWikiStore.setState({ root: '/wiki/b' });
    const refresh = useWikiIndexStore.getState().refresh();
    expect(useWikiIndexStore.getState().index.byRel.size).toBe(0);
    expect(useWikiIndexStore.getState().indexedRoot).toBeNull();
    expect(useWikiIndexStore.getState().loading).toBe(true);
    pending.reject(new Error('新根不可读'));
    await refresh;
    expect(useWikiIndexStore.getState().index.byRel.size).toBe(0);
    expect(useWikiIndexStore.getState().indexedRoot).toBeNull();
    expect(useWikiIndexStore.getState().error).toContain('读取失败');
  });

  it('旧根的迟到成功或失败都不能覆盖新根成功结果', async () => {
    for (const fails of [false, true]) {
      useWikiStore.setState({ root: '/wiki/a' });
      const oldTree = deferred<WikiEntry[]>();
      vi.mocked(listTree).mockReturnValueOnce(oldTree.promise).mockResolvedValueOnce(tree('questions/B.md'));
      const oldRefresh = useWikiIndexStore.getState().refresh();
      useWikiStore.setState({ root: '/wiki/b' });
      await useWikiIndexStore.getState().refresh();
      if (fails) oldTree.reject(new Error('旧根失败'));
      else oldTree.resolve(tree('questions/A.md'));
      await oldRefresh;
      expect([...useWikiIndexStore.getState().index.byRel.keys()]).toEqual(['questions/B.md']);
      expect(useWikiIndexStore.getState()).toMatchObject({ indexedRoot: '/wiki/b', error: null, loading: false });
    }
  });

  it('同根并发刷新只接受最后发起的一次', async () => {
    const first = deferred<WikiEntry[]>();
    vi.mocked(listTree).mockReturnValueOnce(first.promise).mockResolvedValueOnce(tree('questions/最新.md'));
    const firstRefresh = useWikiIndexStore.getState().refresh();
    await useWikiIndexStore.getState().refresh();
    first.resolve(tree('questions/过期.md'));
    await firstRefresh;
    expect([...useWikiIndexStore.getState().index.byRel.keys()]).toEqual(['questions/最新.md']);
  });

  it('部分页读取失败保留失败名单，供地图阻止坐标清理', async () => {
    vi.mocked(listTree).mockResolvedValue([...tree('questions/好页.md'), ...tree('questions/坏页.md')]);
    vi.mocked(readFile).mockImplementation(async (_root, rel) => {
      if (rel === 'questions/坏页.md') throw new Error('文件暂不可读');
      return '# 内容';
    });
    await useWikiIndexStore.getState().refresh();
    expect(useWikiIndexStore.getState().indexedRoot).toBe('/wiki/a');
    expect([...useWikiIndexStore.getState().index.byRel.keys()]).toEqual(['questions/好页.md']);
    expect(useWikiIndexStore.getState().index.readFailures).toEqual(['questions/坏页.md']);
  });

  it('取消根目录后丢弃在途结果并清空索引归属', async () => {
    const pending = deferred<WikiEntry[]>();
    vi.mocked(listTree).mockReturnValueOnce(pending.promise);
    const oldRefresh = useWikiIndexStore.getState().refresh();
    useWikiStore.setState({ root: null });
    await useWikiIndexStore.getState().refresh();
    pending.resolve(tree('questions/A.md'));
    await oldRefresh;
    expect(useWikiIndexStore.getState().index.byRel.size).toBe(0);
    expect(useWikiIndexStore.getState()).toMatchObject({ indexedRoot: null, error: null, loading: false });
  });
});
