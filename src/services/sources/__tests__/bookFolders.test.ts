// @vitest-environment node
/**
 * bookFolders（主题即文件夹 · 批 2b）：新布局下原文的去留——目标文件夹、挪动清单（撞名、摘录页占位、
 * 已在主题里的不动）、放进主题 / 移出 / 撤销走 relocate、删除原文删文件与摘录页、阅读器读哪个路径。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  locations: new Map<string, string>(),
  tree: [] as Array<{ relPath: string; isDir: boolean }>,
  relocate: vi.fn(async (_root: string, moves: Array<{ from: string; to: string }>) => moves),
  relocateRemoved: vi.fn(async () => {}),
  deleteFile: vi.fn(async () => {}),
  deleteSourceFile: vi.fn(async () => {}),
  removeDir: vi.fn(async () => true),
  commitWiki: vi.fn(async () => {}),
  index: {
    byRel: new Map<string, unknown>(),
    byType: { question: [] as Array<{ rel: string; bookIds: string[] }> },
  },
}));

vi.mock('@/services/bookLocationService', () => ({
  getBookLocations: async () => new Map(h.locations),
  wikiAbsPath: (root: string, rel: string) => `${root}/${rel}`,
}));
vi.mock('@/services/wiki/relocate', () => ({ relocate: h.relocate, relocateRemoved: h.relocateRemoved }));
vi.mock('@/services/wiki/wikiService', () => ({
  commitWiki: h.commitWiki,
  deleteFile: h.deleteFile,
  deleteSourceFile: h.deleteSourceFile,
  removeDir: h.removeDir,
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ tree: h.tree, root: '/wiki', refreshTree: async () => {} }) } }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index: h.index, refresh: async () => {} }) } }));

import {
  freeSourceRel, importDestDir, planBookMoves, removeBookFiles, resolveBookPath, topicFolderOfRel,
} from '../bookFolders';
import { moveBooksToTopic, revertBooksTopics, setBooksTopics } from '@/services/topics/setBooksTopics';
import { __resetWikiLayoutV2Cache, setWikiLayoutV2Cached } from '@/services/wiki/wikiLayoutFlag';

beforeEach(() => {
  vi.clearAllMocks();
  h.locations.clear();
  h.tree = [];
  h.index.byRel = new Map();
  h.index.byType.question = [];
  __resetWikiLayoutV2Cache();
  setWikiLayoutV2Cached('/wiki', true);
});

describe('目标文件夹与路径', () => {
  it('主题页 → 主题文件夹（可带子文件夹），没有主题 / 老布局主题页 → 待整理', () => {
    expect(topicFolderOfRel('AI/主题.md')).toBe('AI');
    expect(topicFolderOfRel('questions/AI.md')).toBeNull();
    expect(importDestDir('AI/主题.md')).toBe('AI');
    expect(importDestDir('AI/主题.md', '/论文/')).toBe('AI/论文');
    expect(importDestDir(null)).toBe('待整理');
    expect(importDestDir('questions/AI.md', '论文')).toBe('待整理');
  });

  it('撞名依次试「名字 2」；摘录页的名字也要空着；不分大小写', () => {
    const taken = new Set(['ai/memgpt.pdf', 'ai/paper 摘录.md']);
    expect(freeSourceRel('AI', 'MemGPT.pdf', taken)).toBe('AI/MemGPT 2.pdf');
    expect(freeSourceRel('AI', 'paper.pdf', taken)).toBe('AI/paper 2.pdf');
    // 用掉的位置记进去：再来一份同名的接着往后排
    expect(freeSourceRel('AI', 'MemGPT.pdf', taken)).toBe('AI/MemGPT 3.pdf');
  });

  it('挪动清单：没落盘的跳过、已在目标文件夹的跳过、给了 keepWithin 时子文件夹里的不动；挪走的位置让出来', () => {
    const locations = new Map([
      ['a', '待整理/A.pdf'],
      ['b', 'AI/论文/B.pdf'],
      ['c', 'AI/C.md'],
      ['d', '旧/C.md'],
    ]);
    const taken = new Set([...locations.values()].map(rel => rel.toLowerCase()));
    const plan = planBookMoves(['a', 'b', 'c', 'd', 'x'], locations, 'AI', taken, 'AI');
    expect(plan).toEqual([
      { bookId: 'a', from: '待整理/A.pdf', to: 'AI/A.pdf' },
      { bookId: 'd', from: '旧/C.md', to: 'AI/C 2.md' },
    ]);
    // 不给 keepWithin：子文件夹里的也挪到目标文件夹根上
    const flat = planBookMoves(['b'], locations, 'AI', new Set(), null);
    expect(flat).toEqual([{ bookId: 'b', from: 'AI/论文/B.pdf', to: 'AI/B.pdf' }]);
  });

  it('阅读器读文件：落了盘的 epub / pdf 读 root + rel_path，其余照旧 file_path', () => {
    expect(resolveBookPath({ format: 'pdf', filePath: '/old/a.pdf', relPath: 'AI/a.pdf' }, '/wiki')).toBe('/wiki/AI/a.pdf');
    expect(resolveBookPath({ format: 'pdf', filePath: '/old/a.pdf', relPath: null }, '/wiki')).toBe('/old/a.pdf');
    expect(resolveBookPath({ format: 'article', filePath: 'https://x', relPath: 'AI/x.md' }, '/wiki')).toBe('https://x');
    expect(resolveBookPath({ format: 'epub', filePath: '/old/a.epub', relPath: 'AI/a.epub' }, null)).toBe('/old/a.epub');
  });
});

describe('新布局下的放进主题 / 移出 / 撤销', () => {
  it('放进主题 = 把原文挪进主题文件夹；原来在别的主题的记一项 removed 供提示；撤销倒着挪回去', async () => {
    h.locations.set('a', '待整理/A.pdf');
    h.locations.set('b', '乙/B.md');
    h.index.byType.question = [{ rel: '乙/主题.md', bookIds: ['b'] }, { rel: '甲/主题.md', bookIds: [] }];

    const changes = await moveBooksToTopic('/wiki', ['a', 'b'], '甲/主题.md');

    expect(h.relocate).toHaveBeenCalledWith('/wiki', [
      { from: '待整理/A.pdf', to: '甲/A.pdf' },
      { from: '乙/B.md', to: '甲/B.md' },
    ], expect.anything());
    expect(changes[0]).toMatchObject({ rel: '甲/主题.md', added: ['a', 'b'], moves: [
      { from: '待整理/A.pdf', to: '甲/A.pdf' },
      { from: '乙/B.md', to: '甲/B.md' },
    ] });
    expect(changes[1]).toMatchObject({ rel: '乙/主题.md', removed: ['b'], moves: [] });

    h.relocate.mockClear();
    await revertBooksTopics('/wiki', changes);
    expect(h.relocate).toHaveBeenCalledTimes(1);
    expect(h.relocate.mock.calls[0][1]).toEqual([
      { from: '甲/B.md', to: '乙/B.md' },
      { from: '甲/A.pdf', to: '待整理/A.pdf' },
    ]);
  });

  it('已经在目标主题里（含子文件夹）的不动，不产生变化', async () => {
    h.locations.set('a', '甲/论文/A.pdf');
    expect(await moveBooksToTopic('/wiki', ['a'], '甲/主题.md')).toEqual([]);
    expect(h.relocate).not.toHaveBeenCalled();
  });

  it('移出主题 = 挪去待整理，只挪确实在那个主题里的；移回未归类（targetRel=null）同样落待整理', async () => {
    h.locations.set('a', '甲/A.pdf');
    h.locations.set('b', '乙/B.pdf');
    h.index.byType.question = [{ rel: '甲/主题.md', bookIds: ['a'] }, { rel: '乙/主题.md', bookIds: ['b'] }];

    await setBooksTopics('/wiki', ['a', 'b'], [], ['甲/主题.md']);
    expect(h.relocate.mock.calls[0][1]).toEqual([{ from: '甲/A.pdf', to: '待整理/A.pdf' }]);

    h.relocate.mockClear();
    const changes = await moveBooksToTopic('/wiki', ['b'], null);
    expect(h.relocate.mock.calls[0][1]).toEqual([{ from: '乙/B.pdf', to: '待整理/B.pdf' }]);
    expect(changes[0]).toMatchObject({ rel: '待整理', added: [] });
  });
});

describe('删除原文的文件', () => {
  it('删原文文件与旁边的摘录页，按 rel 记的状态摘掉，提交一次', async () => {
    await removeBookFiles('/wiki', { id: 'a', format: 'pdf', relPath: 'AI/A.pdf' }, { knownRels: ['AI/A 摘录.md'] });
    // deleteFile 只认 .md：PDF 这类原文文件要走 deleteSourceFile
    expect(h.deleteSourceFile.mock.calls.map(call => (call as unknown[])[1])).toEqual(['AI/A.pdf']);
    expect(h.deleteFile.mock.calls.map(call => (call as unknown[])[1])).toEqual(['AI/A 摘录.md']);
    expect(h.relocateRemoved).toHaveBeenCalledWith('/wiki', ['AI/A.pdf', 'AI/A 摘录.md']);
    expect(h.commitWiki).toHaveBeenCalledTimes(1);
  });

  it('照片集删整个相册文件夹；老布局 / 没落盘的什么都不做', async () => {
    await removeBookFiles('/wiki', { id: 'p', format: 'photos', relPath: 'AI/旅行' }, { knownRels: [] });
    expect(h.removeDir).toHaveBeenCalledWith('/wiki', 'AI/旅行', { recursive: true });

    vi.clearAllMocks();
    await removeBookFiles('/wiki', { id: 'x', format: 'pdf', relPath: null });
    setWikiLayoutV2Cached('/wiki', false);
    await removeBookFiles('/wiki', { id: 'y', format: 'pdf', relPath: 'AI/y.pdf' });
    expect(h.deleteFile).not.toHaveBeenCalled();
    expect(h.removeDir).not.toHaveBeenCalled();
  });
});
