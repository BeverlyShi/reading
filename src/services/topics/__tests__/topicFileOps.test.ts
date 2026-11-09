import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';
import type { Book } from '@/types/book';

const mocks = vi.hoisted(() => ({
  moveBooksToFolder: vi.fn(async (_root: string, _ids: string[], _dir: string, _opts: { alsoMove: Array<{ from: string; to: string }>; onDone: (done: Array<{ from: string; to: string }>) => void }) => [] as Array<{ bookId: string; from: string; to: string }>),
  undoBookMoves: vi.fn(async () => {}),
  refreshWikiViews: vi.fn(async () => {}),
  addBookRef: vi.fn(async (_root: string, _book: unknown, dir: string) => `${dir}/新替身 引用.md`),
  removeBookRefs: vi.fn(async () => {}),
  removeBookFromTopic: vi.fn(),
  relocate: vi.fn(async (_root: string, moves: Array<{ from: string; to: string }>, opts?: { onDone?: (done: Array<{ from: string; to: string }>) => void }) => {
    opts?.onDone?.(moves);
    return moves;
  }),
  readFile: vi.fn(async (_root: string, rel: string) => `正文 ${rel}`),
  deleteFile: vi.fn(async () => {}),
  ensureDir: vi.fn(async () => {}),
  removeDir: vi.fn(async () => true),
  renameOutput: vi.fn(async (_root: string, _index: unknown, rel: string, title: string) => `${rel.slice(0, rel.lastIndexOf('/') + 1)}${title}.md`),
  removeBook: vi.fn(async () => {}),
  forgetAlbums: vi.fn(),
  storeIndex: null as unknown,
}));

vi.mock('@/services/sources/bookFolders', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/sources/bookFolders')>(),
  moveBooksToFolder: mocks.moveBooksToFolder,
  undoBookMoves: mocks.undoBookMoves,
  refreshWikiViews: mocks.refreshWikiViews,
}));
vi.mock('@/services/sources/bookRefs', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/sources/bookRefs')>(),
  addBookRef: mocks.addBookRef,
  removeBookRefs: mocks.removeBookRefs,
  removeBookFromTopic: mocks.removeBookFromTopic,
}));
vi.mock('@/services/wiki/relocate', () => ({ relocate: mocks.relocate }));
vi.mock('@/services/wiki/wikiService', () => ({
  readFile: mocks.readFile, deleteFile: mocks.deleteFile, ensureDir: mocks.ensureDir, removeDir: mocks.removeDir,
}));
vi.mock('@/services/topics/renameOutput', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/topics/renameOutput')>(),
  renameOutput: mocks.renameOutput,
}));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => ({ books: [], removeBook: mocks.removeBook }) } }));
vi.mock('@/stores/photoStore', () => ({ usePhotoStore: { getState: () => ({ forgetAlbums: mocks.forgetAlbums }) } }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index: mocks.storeIndex }) } }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ tree: [] }) } }));

import {
  addAlias, deleteEntries, makeFolder, moveEntries, removeAlias, renameEntry, undoMoves,
} from '../topicFileOps';

const ROOT = '/wiki';

function page(rel: string, title: string, type: WikiPage['type'] = 'output'): WikiPage {
  return { rel, title, type, bookIds: [], linkNames: [], outLinks: [], danglingLinks: [], parseWarnings: [] } as unknown as WikiPage;
}

function makeIndex(pages: WikiPage[], opts: { refs?: Record<string, string>; backlinks?: Record<string, string[]> } = {}): WikiIndex {
  const byType = { question: [], output: [], concept: [], entity: [], excerpt: [] } as unknown as WikiIndex['byType'];
  for (const item of pages) (byType[item.type] as WikiPage[]).push(item);
  return {
    byRel: new Map(pages.map(item => [item.rel, item])),
    byType,
    backlinks: new Map(Object.entries(opts.backlinks ?? {})),
    sourceRefs: new Map(Object.entries(opts.refs ?? {})),
    bookIdToExcerpts: new Map(),
    warnings: [],
  } as unknown as WikiIndex;
}

function book(id: string, relPath: string | null, extra: Partial<Book> = {}): Book {
  return { id, title: `书${id}`, format: 'pdf', relPath, firstOpenedAt: 1, ...extra } as unknown as Book;
}

const dir = (relPath: string): WikiEntry => ({ relPath, name: relPath.split('/').pop()!, isDir: true });
const file = (relPath: string): WikiEntry => ({ relPath, name: relPath.split('/').pop()!, isDir: false });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.storeIndex = makeIndex([]);
});

describe('makeFolder', () => {
  const tree = [dir('甲'), dir('甲/新建文件夹'), dir('甲/论文')];

  it('不要求精确：撞名起「名字 2」，建出来留 .gitkeep', async () => {
    expect(await makeFolder(ROOT, '甲', '新建文件夹', { exact: false }, { tree, books: [] })).toBe('甲/新建文件夹 2');
    expect(mocks.ensureDir).toHaveBeenCalledWith(ROOT, '甲/新建文件夹 2', { keep: true });
  });

  it('精确：路径已经存在就拒绝（不分大小写），不存在就照名字建', async () => {
    await expect(makeFolder(ROOT, '甲', '论文', { exact: true }, { tree, books: [] })).rejects.toThrow('「甲/论文」已经存在');
    expect(mocks.ensureDir).not.toHaveBeenCalled();
    expect(await makeFolder(ROOT, '甲/', '笔记', { exact: true }, { tree, books: [] })).toBe('甲/笔记');
  });

  it('名字非法拒绝', async () => {
    await expect(makeFolder(ROOT, '甲', 'a/b', { exact: true }, { tree, books: [] })).rejects.toThrow('标题不能包含');
  });
});

describe('moveEntries', () => {
  const books = [book('b1', '甲/a.pdf'), book('b2', '乙/b.pdf')];
  const tree = [dir('甲'), dir('甲/论文'), file('甲/笔记.md'), file('甲/论文/笔记.md'), dir('乙'), file('甲/书b2 引用.md')];
  const ctx = { tree, books };
  const index = makeIndex([page('甲/笔记.md', '笔记')], { refs: { '甲/书b2 引用.md': 'b2' } });

  it('资料走 moveBooksToFolder；已经在那儿的算 unchanged', async () => {
    mocks.moveBooksToFolder.mockImplementationOnce(async (_root, _ids, _dir, opts) => {
      opts.onDone([{ from: '甲/a.pdf', to: '甲/论文/a.pdf' }]);
      return [{ bookId: 'b1', from: '甲/a.pdf', to: '甲/论文/a.pdf' }];
    });
    const { results, undo } = await moveEntries(ROOT, index, [{ kind: 'book', rel: '甲/a.pdf', bookId: 'b1' }], '甲/论文', ctx);
    expect(mocks.moveBooksToFolder).toHaveBeenCalledWith(ROOT, ['b1'], '甲/论文', expect.objectContaining({ index, alsoMove: [] }));
    expect(results).toEqual([{ rel: '甲/a.pdf', status: 'moved', to: '甲/论文/a.pdf' }]);
    expect(undo.bookMoves).toHaveLength(1);

    mocks.moveBooksToFolder.mockResolvedValueOnce([]);
    const again = await moveEntries(ROOT, index, [{ kind: 'book', rel: '甲/a.pdf' }], '甲', ctx);
    expect(again.results[0].status).toBe('unchanged');
  });

  it('页面走 relocate，目标撞名换「名字 2」；撤销倒着挪回去', async () => {
    const { results, undo } = await moveEntries(ROOT, index, [{ kind: 'page', rel: '甲/笔记.md' }], '甲/论文', ctx);
    expect(mocks.relocate).toHaveBeenCalledWith(ROOT, [{ from: '甲/笔记.md', to: '甲/论文/笔记 2.md' }], expect.objectContaining({ index }));
    expect(results[0]).toEqual({ rel: '甲/笔记.md', status: 'moved', to: '甲/论文/笔记 2.md' });

    mocks.relocate.mockClear();
    await undoMoves(ROOT, undo);
    expect(mocks.relocate).toHaveBeenCalledWith(ROOT, [{ from: '甲/论文/笔记 2.md', to: '甲/笔记.md' }], expect.anything());
    expect(mocks.undoBookMoves).toHaveBeenCalledWith(ROOT, []);
  });

  it('页面不能进待整理、文件夹不能进自己里面：这两项失败，其余照做', async () => {
    const { results } = await moveEntries(ROOT, index, [
      { kind: 'page', rel: '甲/笔记.md' },
      { kind: 'folder', rel: '甲/论文' },
      { kind: 'folder', rel: '甲/论文' },
    ], '待整理', ctx);
    expect(results[0]).toMatchObject({ status: 'failed', reason: '页面不能移到待整理' });
    expect(results[1]).toMatchObject({ status: 'moved', to: '待整理/论文' });

    const inside = await moveEntries(ROOT, index, [{ kind: 'folder', rel: '甲/论文' }], '甲/论文/子', ctx);
    expect(inside.results[0]).toMatchObject({ status: 'failed', reason: '不能把文件夹移到它自己里面' });
  });

  it('替身挪进资料本身所在的主题：直接删掉替身；撤销在原处重建', async () => {
    const { results, undo } = await moveEntries(ROOT, index, [{ kind: 'alias', rel: '甲/书b2 引用.md' }], '乙', ctx);
    expect(mocks.removeBookRefs).toHaveBeenCalledWith(ROOT, ['甲/书b2 引用.md']);
    expect(mocks.relocate).not.toHaveBeenCalled();
    expect(results[0]).toEqual({ rel: '甲/书b2 引用.md', status: 'alias_removed' });

    await undoMoves(ROOT, undo);
    expect(mocks.addBookRef).toHaveBeenCalledWith(ROOT, { id: 'b2', title: '书b2' }, '甲');
  });

  it('替身挪去别的地方走 relocate', async () => {
    const { results } = await moveEntries(ROOT, index, [{ kind: 'alias', rel: '甲/书b2 引用.md' }], '甲/论文', ctx);
    expect(mocks.relocate).toHaveBeenCalledWith(ROOT, [{ from: '甲/书b2 引用.md', to: '甲/论文/书b2 引用.md' }], expect.objectContaining({ index }));
    expect(results[0].status).toBe('moved');
  });

  it('一批只挪一次：页面和文件夹进同一次 relocate，结果和传入顺序对应', async () => {
    const { results } = await moveEntries(ROOT, index, [{ kind: 'page', rel: '甲/笔记.md' }, { kind: 'folder', rel: '甲/论文' }], '乙', ctx);
    expect(mocks.relocate).toHaveBeenCalledTimes(1);
    expect(mocks.relocate.mock.calls[0][1]).toEqual([{ from: '甲/笔记.md', to: '乙/笔记.md' }, { from: '甲/论文', to: '乙/论文' }]);
    expect(results.map(item => item.to)).toEqual(['乙/笔记.md', '乙/论文']);
  });

  it('资料和页面混在一起也只走一次：页面搭着资料那一次一起挪', async () => {
    mocks.moveBooksToFolder.mockImplementationOnce(async (_root, _ids, _dir, opts) => {
      opts.onDone([{ from: '甲/a.pdf', to: '乙/a.pdf' }, ...opts.alsoMove]);
      return [{ bookId: 'b1', from: '甲/a.pdf', to: '乙/a.pdf' }];
    });
    const { results, undo } = await moveEntries(ROOT, index, [{ kind: 'page', rel: '甲/笔记.md' }, { kind: 'book', rel: '甲/a.pdf', bookId: 'b1' }], '乙', ctx);
    expect(mocks.moveBooksToFolder).toHaveBeenCalledTimes(1);
    expect(mocks.relocate).not.toHaveBeenCalled();
    expect(results.map(item => item.status)).toEqual(['moved', 'moved']);
    expect(undo.moves).toEqual([{ from: '甲/笔记.md', to: '乙/笔记.md' }]);
    expect(undo.bookMoves).toEqual([{ from: '甲/a.pdf', to: '乙/a.pdf' }]);
  });

  it('前面动过替身，后面的挪动改用 store 里刷新过的索引', async () => {
    const fresh = makeIndex([]);
    mocks.storeIndex = fresh;
    await moveEntries(ROOT, index, [{ kind: 'alias', rel: '甲/书b2 引用.md' }, { kind: 'page', rel: '甲/笔记.md' }], '乙', ctx);
    expect(mocks.relocate.mock.calls[0][2]).toEqual(expect.objectContaining({ index: fresh }));
  });

  it('底层中途抛错：挪成的算成功、没挪成的记失败', async () => {
    mocks.relocate.mockImplementationOnce(async (_root, moves, opts) => {
      opts?.onDone?.([moves[1]]);
      throw new Error('目标已存在');
    });
    const { results } = await moveEntries(ROOT, index, [{ kind: 'page', rel: '甲/笔记.md' }, { kind: 'folder', rel: '甲/论文' }], '乙', ctx);
    expect(results.map(item => item.status)).toEqual(['failed', 'moved']);
    expect(results[0].reason).toBe('目标已存在');
    expect(results[0].reason).toBe('目标已存在');
  });
});

describe('renameEntry', () => {
  const tree = [dir('甲'), dir('甲/论文'), dir('甲/数据'), file('甲/稿.md'), file('甲/旧稿.md')];
  const index = makeIndex([page('甲/稿.md', '稿'), page('甲/旧稿.md', '旧稿'), page('甲/主题.md', '甲', 'question')], {
    backlinks: { '甲/稿.md': ['甲/旧稿.md', '乙/综述.md', '乙/综述.md', '甲/稿.md'] },
  });
  const ctx = { tree, books: [] };

  it('资料和替身不支持改名；名字非法拒绝', async () => {
    await expect(renameEntry(ROOT, index, { kind: 'book', rel: '甲/a.pdf' }, '新', {}, ctx)).rejects.toThrow('资料暂不支持改名');
    await expect(renameEntry(ROOT, index, { kind: 'alias', rel: '甲/a 引用.md' }, '新', {}, ctx)).rejects.toThrow('资料暂不支持改名');
    await expect(renameEntry(ROOT, index, { kind: 'folder', rel: '甲/论文' }, '.x', {}, ctx)).rejects.toThrow('标题不能包含');
  });

  it('页面：先 beforeWrite 再 renameOutput，返回新 rel 和链到它的页面数', async () => {
    const order: string[] = [];
    mocks.renameOutput.mockImplementationOnce(async () => { order.push('rename'); return '甲/终稿.md'; });
    const result = await renameEntry(ROOT, index, { kind: 'page', rel: '甲/稿.md' }, '终稿', {
      beforeWrite: async rel => { order.push(`before ${rel}`); },
    }, ctx);
    expect(order).toEqual(['before 甲/稿.md', 'rename']);
    expect(mocks.renameOutput).toHaveBeenCalledWith(ROOT, index, '甲/稿.md', '终稿');
    expect(result).toEqual({ rel: '甲/终稿.md', linkedPages: 2 });
  });

  it('页面：同主题重名、只改大小写拒绝，没变什么都不做', async () => {
    await expect(renameEntry(ROOT, index, { kind: 'page', rel: '甲/稿.md' }, '旧稿', {}, ctx)).rejects.toThrow('已有同名页面「旧稿」');
    await expect(renameEntry(ROOT, makeIndex([page('甲/Draft.md', 'Draft')]), { kind: 'page', rel: '甲/Draft.md' }, 'draft', {}, ctx))
      .rejects.toThrow('暂不支持只改大小写');
    expect(await renameEntry(ROOT, index, { kind: 'page', rel: '甲/稿.md' }, '稿', {}, ctx)).toEqual({ rel: '甲/稿.md', linkedPages: 0 });
    expect(mocks.renameOutput).not.toHaveBeenCalled();
  });

  it('文件夹：同一层撞名拒绝，否则 relocate；主题本身不能当文件夹改名', async () => {
    await expect(renameEntry(ROOT, index, { kind: 'folder', rel: '甲/论文' }, '数据', {}, ctx)).rejects.toThrow('这里已经有「数据」了');
    expect(await renameEntry(ROOT, index, { kind: 'folder', rel: '甲/论文' }, '文献', {}, ctx)).toEqual({ rel: '甲/文献', linkedPages: 0 });
    expect(mocks.relocate).toHaveBeenCalledWith(ROOT, [{ from: '甲/论文', to: '甲/文献' }], { index });
    await expect(renameEntry(ROOT, index, { kind: 'folder', rel: '甲' }, '乙', {}, ctx)).rejects.toThrow('「甲」是主题');
  });
});

describe('deleteEntries', () => {
  const books = [
    book('b1', '甲/论文/a.pdf'),
    book('b2', '乙/b.pdf'),
    book('b3', '甲/c.pdf', { format: 'photos' }),
  ];
  const tree = [
    dir('甲'), dir('甲/论文'), dir('甲/空'), dir('甲/论文/子'),
    file('甲/论文/笔记.md'), file('甲/论文/书b2 引用.md'), file('甲/论文/子/草稿.md'),
  ];
  const ctx = { tree, books };
  const index = makeIndex([page('甲/论文/笔记.md', '笔记'), page('甲/论文/子/草稿.md', '草稿')], {
    refs: { '甲/论文/书b2 引用.md': 'b2', '丙/书b1 引用.md': 'b1' },
    backlinks: { '甲/论文/笔记.md': ['乙/综述.md', '乙/综述.md', '甲/论文/笔记.md'] },
  });

  it('页面：删文件，返回删前全文和链到它的页面', async () => {
    const [result] = await deleteEntries(ROOT, index, [{ kind: 'page', rel: '甲/论文/笔记.md' }], {}, ctx);
    expect(mocks.deleteFile).toHaveBeenCalledWith(ROOT, '甲/论文/笔记.md');
    expect(result).toMatchObject({ status: 'deleted', content: '正文 甲/论文/笔记.md', danglingFrom: ['乙/综述.md'] });
  });

  it('资料别的主题还在用：交给第一个替身的位置，记为已交接', async () => {
    mocks.removeBookFromTopic.mockResolvedValueOnce('removed');
    const [result] = await deleteEntries(ROOT, index, [{ kind: 'book', rel: '甲/论文/a.pdf', bookId: 'b1' }], {}, ctx);
    expect(mocks.removeBookFromTopic).toHaveBeenCalledWith(ROOT, index, books[0], '甲');
    expect(result).toMatchObject({ status: 'handed_over', movedTo: '丙' });
    expect(mocks.removeBook).not.toHaveBeenCalled();
  });

  it('资料没人用：默认真删（照片集顺手清相册缓存）；deleteUnusedBooks: false 只报 needs_confirm', async () => {
    mocks.removeBookFromTopic.mockResolvedValue('delete');
    const [kept] = await deleteEntries(ROOT, index, [{ kind: 'book', rel: '甲/c.pdf', bookId: 'b3' }], { deleteUnusedBooks: false }, ctx);
    expect(kept.status).toBe('needs_confirm');
    expect(mocks.removeBook).not.toHaveBeenCalled();

    const [gone] = await deleteEntries(ROOT, index, [{ kind: 'book', rel: '甲/c.pdf', bookId: 'b3' }], {}, ctx);
    expect(gone.status).toBe('deleted');
    expect(mocks.removeBook).toHaveBeenCalledWith('b3');
    expect(mocks.forgetAlbums).toHaveBeenCalledWith(['b3']);
    mocks.removeBookFromTopic.mockReset();
  });

  it('左栏的替身行当资料删：只拿掉本主题的替身，记为已删', async () => {
    mocks.removeBookFromTopic.mockResolvedValueOnce('removed');
    const [result] = await deleteEntries(ROOT, index, [{ kind: 'book', rel: '甲/论文/书b2 引用.md', bookId: 'b2' }], {}, ctx);
    expect(mocks.removeBookFromTopic).toHaveBeenCalledWith(ROOT, index, books[1], '甲');
    expect(result.status).toBe('deleted');
  });

  it('替身：直接删替身文件', async () => {
    const [result] = await deleteEntries(ROOT, index, [{ kind: 'alias', rel: '甲/论文/书b2 引用.md' }], {}, ctx);
    expect(mocks.removeBookRefs).toHaveBeenCalledWith(ROOT, ['甲/论文/书b2 引用.md']);
    expect(result.status).toBe('deleted');
  });

  it('空文件夹直接删；不空不传 withContents 就不删，返回里面有什么', async () => {
    const [empty] = await deleteEntries(ROOT, index, [{ kind: 'folder', rel: '甲/空' }], {}, ctx);
    expect(empty.status).toBe('deleted');
    expect(mocks.removeDir).toHaveBeenCalledWith(ROOT, '甲/空', { recursive: true });

    mocks.removeDir.mockClear();
    const [full] = await deleteEntries(ROOT, index, [{ kind: 'folder', rel: '甲/论文' }], {}, ctx);
    expect(full.status).toBe('not_empty');
    expect(full.contents).toEqual(expect.arrayContaining([
      { name: '子', kind: 'folder' },
      { name: '笔记.md', kind: 'page' },
      { name: 'a.pdf', kind: 'book' },
      { name: '书b2 引用.md', kind: 'alias' },
    ]));
    expect(full.contents).toHaveLength(4);
    expect(mocks.removeDir).not.toHaveBeenCalled();
    expect(mocks.deleteFile).not.toHaveBeenCalled();
  });

  it('withContents：逐项删里面的东西（递归），都删掉了再删文件夹；子项结果排在前面', async () => {
    mocks.storeIndex = index;
    mocks.removeBookFromTopic.mockResolvedValueOnce('removed');
    const results = await deleteEntries(ROOT, index, [{ kind: 'folder', rel: '甲/论文' }], { withContents: true }, ctx);
    const last = results[results.length - 1];
    expect(last).toMatchObject({ rel: '甲/论文', status: 'deleted' });
    expect(results.map(item => item.rel)).toEqual(expect.arrayContaining([
      '甲/论文/子/草稿.md', '甲/论文/子', '甲/论文/笔记.md', '甲/论文/a.pdf', '甲/论文/书b2 引用.md',
    ]));
    expect(results.find(item => item.rel === '甲/论文/a.pdf')?.status).toBe('handed_over');
    expect(mocks.removeBookRefs).toHaveBeenCalledWith(ROOT, ['甲/论文/书b2 引用.md']);
    expect(mocks.removeDir).toHaveBeenCalledWith(ROOT, '甲/论文/子', { recursive: true });
    expect(mocks.removeDir).toHaveBeenLastCalledWith(ROOT, '甲/论文', { recursive: true });
  });

  it('withContents 时里面有一项删不掉：文件夹保留并报失败', async () => {
    mocks.removeBookFromTopic.mockResolvedValueOnce('removed');
    mocks.readFile.mockRejectedValueOnce(new Error('读不到'));
    const results = await deleteEntries(ROOT, index, [{ kind: 'folder', rel: '甲/论文/子' }], { withContents: true }, ctx);
    expect(results).toEqual([
      expect.objectContaining({ rel: '甲/论文/子/草稿.md', status: 'failed', reason: '读不到' }),
      expect.objectContaining({ rel: '甲/论文/子', status: 'failed', reason: '文件夹里有东西没删掉，文件夹保留' }),
    ]);
    expect(mocks.removeDir).not.toHaveBeenCalled();
  });

  it('逐项执行：一项失败不拦其他项；主题本身不能当文件夹删', async () => {
    mocks.deleteFile.mockRejectedValueOnce(new Error('删不动'));
    const results = await deleteEntries(ROOT, index, [
      { kind: 'page', rel: '甲/论文/笔记.md' },
      { kind: 'folder', rel: '甲' },
      { kind: 'alias', rel: '甲/论文/书b2 引用.md' },
      { kind: 'book', rel: '甲/不存在.pdf' },
    ], {}, ctx);
    expect(results.map(item => item.status)).toEqual(['failed', 'failed', 'deleted', 'failed']);
    expect(results[0].reason).toBe('删不动');
    expect(results[1].reason).toContain('「甲」是主题');
    expect(results[3].reason).toBe('找不到「甲/不存在.pdf」');
  });
});

describe('addAlias / removeAlias', () => {
  const index = makeIndex([], { refs: { '甲/论文/书b2 引用.md': 'b2' } });

  it('资料本来就在这个主题：拒绝', async () => {
    await expect(addAlias(ROOT, book('b2', '乙/b.pdf'), '乙/子', index)).rejects.toThrow('资料本来就在这个主题');
    expect(mocks.addBookRef).not.toHaveBeenCalled();
  });

  it('同一位置已有替身：返回已有的，不重复建；没有就建', async () => {
    expect(await addAlias(ROOT, book('b2', '乙/b.pdf'), '甲/论文', index)).toEqual({ rel: '甲/论文/书b2 引用.md', created: false });
    expect(mocks.addBookRef).not.toHaveBeenCalled();
    expect(await addAlias(ROOT, book('b2', '乙/b.pdf'), '甲/', index)).toEqual({ rel: '甲/新替身 引用.md', created: true });
    expect(mocks.addBookRef).toHaveBeenCalledWith(ROOT, expect.objectContaining({ id: 'b2' }), '甲');
  });

  it('removeAlias 只删替身', async () => {
    await removeAlias(ROOT, '甲/论文/书b2 引用.md');
    expect(mocks.removeBookRefs).toHaveBeenCalledWith(ROOT, ['甲/论文/书b2 引用.md']);
  });
});
