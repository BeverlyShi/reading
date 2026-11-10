// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listTree, readFile, type WikiEntry } from '@/services/wiki/wikiService';
import { useWikiStore } from '../wikiStore';
import { __resetWikiIndexScheduling, settleRenamedPages, useWikiIndexStore } from '../wikiIndexStore';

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

describe('wikiIndexStore · 编辑中的草稿立即并进索引', () => {
  const files: Record<string, string> = { 'questions/A.md': '# 内容', 'concepts/乙.md': '乙的正文' };
  beforeEach(() => {
    vi.mocked(listTree).mockResolvedValue(Object.keys(files).flatMap(tree));
    vi.mocked(readFile).mockImplementation(async (_root, rel) => files[rel]);
  });

  it('链接变了立刻更新：新目标出现在出链里，删掉链接又回去', async () => {
    await useWikiIndexStore.getState().refresh();
    const before = useWikiIndexStore.getState().index;
    useWikiIndexStore.getState().applyDraft('questions/A.md', '# 内容\n\n引用 [[乙]]');
    const after = useWikiIndexStore.getState().index;
    expect(after).not.toBe(before);
    expect(after.byRel.get('questions/A.md')!.outLinks).toEqual(['concepts/乙.md']);
    expect(after.backlinks.get('concepts/乙.md')).toEqual(['questions/A.md']);
    useWikiIndexStore.getState().applyDraft('questions/A.md', '# 内容\n\n引用');
    expect(useWikiIndexStore.getState().index.byRel.get('questions/A.md')!.outLinks).toEqual([]);
  });

  it('链接没变（只是打字）不重建，索引还是同一个对象', async () => {
    await useWikiIndexStore.getState().refresh();
    useWikiIndexStore.getState().applyDraft('questions/A.md', '# 内容\n\n引用 [[乙]]');
    const linked = useWikiIndexStore.getState().index;
    useWikiIndexStore.getState().applyDraft('questions/A.md', '# 内容改了几个字\n\n引用 [[乙]] 后面接着写');
    expect(useWikiIndexStore.getState().index).toBe(linked);
    // 与盘上那一版链接相同的草稿也不动
    await useWikiIndexStore.getState().refresh();
    const disk = useWikiIndexStore.getState().index;
    useWikiIndexStore.getState().applyDraft('questions/A.md', '# 改了标题行');
    expect(useWikiIndexStore.getState().index).toBe(disk);
  });

  it('索引还没建好、正在重建或根已换时不生效', async () => {
    const empty = useWikiIndexStore.getState().index;
    useWikiIndexStore.getState().applyDraft('questions/A.md', '[[乙]]');
    expect(useWikiIndexStore.getState().index).toBe(empty);

    await useWikiIndexStore.getState().refresh();
    const built = useWikiIndexStore.getState().index;
    useWikiIndexStore.setState({ loading: true });
    useWikiIndexStore.getState().applyDraft('questions/A.md', '[[乙]]');
    expect(useWikiIndexStore.getState().index).toBe(built);

    useWikiIndexStore.setState({ loading: false });
    useWikiStore.setState({ root: '/wiki/b' });
    useWikiIndexStore.getState().applyDraft('questions/A.md', '[[乙]]');
    expect(useWikiIndexStore.getState().index).toBe(built);
  });
});

describe('wikiIndexStore · 改名收尾', () => {
  it('只列一次目录、只重读改名那一页和改写过的页，树与索引一起换成新名字', async () => {
    vi.mocked(listTree).mockResolvedValue([...tree('questions/A.md'), ...tree('questions/C.md')]);
    vi.mocked(readFile).mockImplementation(async (_root, rel) => (rel === 'questions/C.md' ? '见 [[A]]' : '# 内容'));
    await useWikiIndexStore.getState().refresh();
    vi.mocked(listTree).mockClear().mockResolvedValue([...tree('questions/B.md'), ...tree('questions/C.md')]);
    vi.mocked(readFile).mockClear();

    await settleRenamedPages('/wiki/a', [{ from: 'questions/A.md', to: 'questions/B.md' }], [{ rel: 'questions/C.md', text: '见 [[B]]' }]);

    expect(listTree).toHaveBeenCalledTimes(1);
    expect(vi.mocked(readFile).mock.calls.map(call => call[1])).toEqual(['questions/B.md']);
    const { index } = useWikiIndexStore.getState();
    expect(index.byRel.has('questions/A.md')).toBe(false);
    expect(index.byRel.get('questions/B.md')?.title).toBe('B');
    expect(index.backlinks.get('questions/B.md')).toEqual(['questions/C.md']);
    expect(useWikiStore.getState().tree.map(entry => entry.relPath)).toEqual(['questions/B.md', 'questions/C.md']);
  });

  it('替身改名：sourceRefs 换成新路径，不整库重读', async () => {
    const ref = '---\ntype: source-ref\nbook_id: b1\n---\n\n"书" is stored in another topic.\n';
    vi.mocked(listTree).mockResolvedValue([...tree('T/主题.md'), ...tree('T/书 引用.md')]);
    vi.mocked(readFile).mockImplementation(async (_root, rel) => (rel === 'T/主题.md' ? '---\nstatus: 未解答\n---\n\n' : ref));
    await useWikiIndexStore.getState().refresh();
    expect(useWikiIndexStore.getState().index.sourceRefs?.get('T/书 引用.md')).toBe('b1');
    vi.mocked(listTree).mockClear().mockResolvedValue([...tree('T/主题.md'), ...tree('T/新书 引用.md')]);
    vi.mocked(readFile).mockClear();

    await settleRenamedPages('/wiki/a', [{ from: 'T/书 引用.md', to: 'T/新书 引用.md' }], []);

    const refs = useWikiIndexStore.getState().index.sourceRefs;
    expect(refs?.has('T/书 引用.md')).toBe(false);
    expect(refs?.get('T/新书 引用.md')).toBe('b1');
    expect(listTree).toHaveBeenCalledTimes(1);
    expect(vi.mocked(readFile).mock.calls.map(call => call[1])).toEqual(['T/新书 引用.md']);
  });

  it('索引还没建过：退回重列树、全量重建', async () => {
    vi.mocked(listTree).mockResolvedValue(tree('questions/B.md'));
    await settleRenamedPages('/wiki/a', [{ from: 'questions/A.md', to: 'questions/B.md' }], []);
    expect(useWikiIndexStore.getState().index.byRel.has('questions/B.md')).toBe(true);
    expect(listTree).toHaveBeenCalledTimes(2);
  });
});
