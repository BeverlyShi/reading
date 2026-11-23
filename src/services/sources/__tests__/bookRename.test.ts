import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  books: [] as Array<{ id: string; title: string; relPath: string | null; format: string }>,
  locations: new Map<string, string>(),
  refs: new Map<string, string>(),
  relocate: vi.fn(),
  writeFile: vi.fn(async () => {}),
  commitWiki: vi.fn(async () => {}),
  settle: vi.fn(async () => {}),
}));

vi.mock('@/services/bookLocationService', () => ({ getBookLocations: async () => h.locations }));
vi.mock('@/services/sources/bookFolders', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/sources/bookFolders')>()),
  isFolderLayout: () => true,
}));
vi.mock('@/services/wiki/relocate', () => ({ relocate: h.relocate }));
vi.mock('@/services/wiki/wikiService', () => ({ writeFile: h.writeFile, commitWiki: h.commitWiki }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => ({ books: h.books }) } }));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index: { sourceRefs: h.refs } }) },
  settleRenamedPages: h.settle,
}));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ tree: [] }) } }));

import { planBookRename, renameBookFiles } from '../bookRename';

describe('planBookRename', () => {
  it('原文保留扩展名；标题里已经带着就不重复加；照片集是文件夹没有扩展名', () => {
    expect(planBookRename({ title: '新书', relPath: 'A/论文/旧书.pdf', format: 'pdf' }, [], new Set()).source)
      .toEqual({ from: 'A/论文/旧书.pdf', to: 'A/论文/新书.pdf' });
    expect(planBookRename({ title: 'IMG_2.JPG', relPath: 'A/IMG_1.JPG', format: 'image' }, [], new Set()).source)
      .toEqual({ from: 'A/IMG_1.JPG', to: 'A/IMG_2.JPG' });
    expect(planBookRename({ title: '冬天', relPath: 'A/京都', format: 'photos' }, [], new Set()).source)
      .toEqual({ from: 'A/京都', to: 'A/冬天' });
  });

  it('同一个文件夹里撞名加序号；名字没变不挪', () => {
    expect(planBookRename({ title: '乙', relPath: 'A/甲.pdf', format: 'pdf' }, [], new Set(['a/乙.pdf'])).source)
      .toEqual({ from: 'A/甲.pdf', to: 'A/乙 2.pdf' });
    expect(planBookRename({ title: '甲', relPath: 'A/甲.pdf', format: 'pdf' }, [], new Set(['a/甲.pdf'])).source).toBeNull();
  });

  it('各主题的替身一起换成新名字，原文不在磁盘上也照样换替身', () => {
    const plan = planBookRename({ title: '新书', relPath: null, format: 'pdf' }, ['B/旧书 引用.md', 'C/子/旧书 引用.md'], new Set());
    expect(plan.source).toBeNull();
    expect(plan.refs).toEqual([
      { from: 'B/旧书 引用.md', to: 'B/新书 引用.md' },
      { from: 'C/子/旧书 引用.md', to: 'C/子/新书 引用.md' },
    ]);
  });
});

describe('renameBookFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.books = [{ id: 'b1', title: '新书', relPath: 'A/旧书.pdf', format: 'pdf' }];
    h.locations = new Map([['b1', 'A/旧书.pdf']]);
    h.refs = new Map([['B/旧书 引用.md', 'b1']]);
    h.relocate.mockImplementation(async (_root, moves, opts) => {
      opts.onRewritten?.([{ rel: 'B/笔记.md', text: '见 A/新书.pdf' }]);
      opts.onDone?.(moves);
      return moves;
    });
  });

  it('一次挪完原文和替身，不提交、不整库刷新；替身改写标题；只提交一次 git，树和索引只对改到的文件', async () => {
    await renameBookFiles('/wiki', 'b1');
    const moves = [{ from: 'A/旧书.pdf', to: 'A/新书.pdf' }, { from: 'B/旧书 引用.md', to: 'B/新书 引用.md' }];
    expect(h.relocate).toHaveBeenCalledWith('/wiki', moves, expect.objectContaining({ commit: false, refresh: false }));
    expect(h.writeFile).toHaveBeenCalledWith('/wiki', 'B/新书 引用.md', expect.stringContaining('"新书"'), { commit: false });
    expect(h.commitWiki).toHaveBeenCalledTimes(1);
    expect(h.settle).toHaveBeenCalledWith('/wiki', moves, [{ rel: 'B/笔记.md', text: '见 A/新书.pdf' }]);
  });

  it('连着改两次：按顺序做，第二次按库里当时的名字算', async () => {
    const first = renameBookFiles('/wiki', 'b1');
    h.books = [{ id: 'b1', title: '再改', relPath: 'A/旧书.pdf', format: 'pdf' }];
    await Promise.all([first, renameBookFiles('/wiki', 'b1')]);
    expect(h.relocate).toHaveBeenCalledTimes(2);
    expect(h.relocate.mock.calls[1][1][0]).toEqual({ from: 'A/旧书.pdf', to: 'A/再改.pdf' });
  });

  it('名字没变：什么都不动', async () => {
    h.books = [{ id: 'b1', title: '旧书', relPath: 'A/旧书.pdf', format: 'pdf' }];
    h.refs = new Map([['B/旧书 引用.md', 'b1']]);
    await renameBookFiles('/wiki', 'b1');
    expect(h.relocate).not.toHaveBeenCalled();
    expect(h.commitWiki).not.toHaveBeenCalled();
  });
});
