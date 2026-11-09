import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/sources/bookFolders', () => ({ moveBooksToFolder: vi.fn(), refreshWikiViews: vi.fn() }));
vi.mock('@/services/wiki/relocate', () => ({ relocateRemoved: vi.fn() }));
vi.mock('@/services/wiki/wikiService', () => ({ createFile: vi.fn(), deleteFile: vi.fn(), ensureDir: vi.fn() }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index: {} }) } }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ tree: [] }) } }));
vi.mock('@/services/bookLocationService', () => ({ getBookLocations: vi.fn() }));

import { moveBooksToFolder } from '@/services/sources/bookFolders';
import { deleteFile } from '@/services/wiki/wikiService';
import {
  bookRefContent, classifyDuplicate, freeRefRel, otherTopicDirsOfBook, removeBookFromTopic,
} from '../bookRefs';
import { parsePage } from '@/services/wiki/frontmatter';

const index = { sourceRefs: new Map([['B/市场调研 引用.md', 'x'], ['C/子/市场调研 引用.md', 'x']]) };

describe('classifyDuplicate', () => {
  const book = (relPath: string | undefined, id = 'y') => ({ id, relPath });

  it('存放在本主题，或本主题已有替身：跳过', () => {
    expect(classifyDuplicate(book('A/a.pdf'), 'A', index)).toBe('same');
    expect(classifyDuplicate(book('A/子/a.pdf'), 'A/别的文件夹', index)).toBe('same');
    expect(classifyDuplicate(book('A/a.pdf', 'x'), 'B', index)).toBe('same');
  });

  it('在别的主题：加引用', () => {
    expect(classifyDuplicate(book('A/a.pdf'), 'B', index)).toBe('other');
  });

  it('还在待整理：挪过来', () => {
    expect(classifyDuplicate(book('待整理/a.pdf'), 'B', index)).toBe('inbox');
  });

  it('导入目标就是待整理，或书没落盘：跳过，不建替身', () => {
    expect(classifyDuplicate(book('A/a.pdf'), '待整理', index)).toBe('same');
    expect(classifyDuplicate(book('A/a.pdf'), null, index)).toBe('same');
    expect(classifyDuplicate(book(undefined), 'B', index)).toBe('same');
  });
});

describe('otherTopicDirsOfBook', () => {
  it('列出存放的主题和有替身的主题，去掉当前主题', () => {
    expect(otherTopicDirsOfBook({ id: 'x', relPath: 'A/a.pdf' }, index, 'B')).toEqual(['A', 'C']);
    expect(otherTopicDirsOfBook({ id: 'x', relPath: 'A/a.pdf' }, index, 'A')).toEqual(['B', 'C']);
  });

  it('别的主题都删了就没有提示', () => {
    expect(otherTopicDirsOfBook({ id: 'z', relPath: 'A/a.pdf' }, index, 'A')).toEqual([]);
  });

  it('待整理不算主题', () => {
    expect(otherTopicDirsOfBook({ id: 'z', relPath: '待整理/a.pdf' }, index, 'A')).toEqual([]);
  });
});

describe('替身文件', () => {
  it('页头能被索引认出来，标题带引号也不破坏页头', () => {
    const { meta } = parsePage(bookRefContent({ id: 'b-1', title: '带: "引号" 的名字' }));
    expect(meta.type).toBe('source-ref');
    expect(meta.bookId).toBe('b-1');
  });

  it('撞名时换下一个名字，不分大小写的盘也算撞', () => {
    expect(freeRefRel('A', 'Report', new Set(['a/report 引用.md'.toLowerCase(), 'A/Report 引用.md'.toLowerCase()]))).toBe('A/Report 引用 2.md');
  });
});

describe('removeBookFromTopic', () => {
  const full = (refs: Array<[string, string]>) => ({ sourceRefs: new Map(refs) }) as never;

  it('带箭头的那一行：只删替身', async () => {
    vi.mocked(deleteFile).mockClear();
    vi.mocked(moveBooksToFolder).mockClear();
    const result = await removeBookFromTopic('/w', full([['B/a 引用.md', 'x']]), { id: 'x', relPath: 'A/a.pdf' }, 'B');
    expect(result).toBe('removed');
    expect(deleteFile).toHaveBeenCalledWith('/w', 'B/a 引用.md');
    expect(moveBooksToFolder).not.toHaveBeenCalled();
  });

  it('存放的主题删，别的主题还在用：文件交给第一个替身的位置', async () => {
    vi.mocked(deleteFile).mockClear();
    vi.mocked(moveBooksToFolder).mockClear();
    const refs = full([['C/子/a 引用.md', 'x'], ['B/a 引用.md', 'x']]);
    const result = await removeBookFromTopic('/w', refs, { id: 'x', relPath: 'A/a.pdf' }, 'A');
    expect(result).toBe('removed');
    expect(deleteFile).toHaveBeenCalledWith('/w', 'B/a 引用.md');
    expect(vi.mocked(moveBooksToFolder).mock.calls[0].slice(0, 3)).toEqual(['/w', ['x'], 'B']);
  });

  it('没人用了：交给调用方走删除确认，不动文件', async () => {
    vi.mocked(deleteFile).mockClear();
    const result = await removeBookFromTopic('/w', full([]), { id: 'x', relPath: 'A/a.pdf' }, 'A');
    expect(result).toBe('delete');
    expect(deleteFile).not.toHaveBeenCalled();
  });
});
