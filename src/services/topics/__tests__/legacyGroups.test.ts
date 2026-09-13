import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNativeTopic } from '@/services/wiki/nativeTopic';
import { parsePage } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import {
  legacyGroups, legacyGroupTitle, migrateLegacyGroups, readLegacyGroupsMark, writeLegacyGroupsMark,
} from '../legacyGroups';

const state = vi.hoisted(() => ({
  files: new Map<string, string>(),
  topics: [] as Array<{ id: string; name: string; source: 'user' | 'ai' }>,
  books: [] as Book[],
  seedWiki: vi.fn(async () => {}),
  markUserEdit: vi.fn(async () => {}),
}));

vi.mock('@/services/bookService', () => ({ getAllTopics: async () => state.topics }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => ({ books: state.books }) } }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));
vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...state.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
  seedWiki: state.seedWiki,
  createFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if (state.files.has(rel)) throw new Error('文件已存在');
    state.files.set(rel, content);
  }),
}));

const book = (id: string, topicId: string | null): Book => ({
  id, filePath: `/${id}`, title: id, author: '', language: 'zh', format: 'epub', createdAt: 1, topicId,
});

beforeEach(() => {
  state.files.clear();
  state.topics = [];
  state.books = [];
  vi.clearAllMocks();
  localStorage.clear();
});

describe('legacyGroups', () => {
  it('按旧分组汇总组内的书，空组也保留', async () => {
    state.topics = [{ id: 't1', name: '投资', source: 'user' }, { id: 't2', name: '空组', source: 'ai' }];
    state.books = [book('b1', 't1'), book('b2', null), book('b3', 't1')];
    expect(await legacyGroups()).toEqual([
      { id: 't1', name: '投资', bookIds: ['b1', 'b3'] },
      { id: 't2', name: '空组', bookIds: [] },
    ]);
  });
});

describe('migrateLegacyGroups', () => {
  it('每组建一个未解答主题并写 book_ids；重名（含本批内）与清洗后为空的跳过', async () => {
    state.files.set('questions/已有.md', '{}');
    const result = await migrateLegacyGroups('/wiki', [
      { id: 'a', name: '宏观/利率: 观察?', bookIds: ['b1', 'b2'] },
      { id: 'b', name: '已有', bookIds: ['b3'] },
      { id: 'c', name: '  宏观 利率  观察 ', bookIds: [] },
      { id: 'd', name: '..隐藏', bookIds: [] },
      { id: 'e', name: '///', bookIds: ['b4'] },
    ]);

    expect(result).toEqual({ createdRels: ['questions/宏观 利率  观察.md', 'questions/隐藏.md'], skipped: 3 });
    expect(state.seedWiki).toHaveBeenCalledOnce();
    const native = parseNativeTopic(state.files.get('questions/宏观 利率  观察.md')!)!;
    const meta = parsePage(native.head).meta;
    expect(meta.status).toBe('未解答');
    expect(meta.bookIds).toEqual(['b1', 'b2']);
    expect(state.markUserEdit).toHaveBeenCalledTimes(2);
  });

  it('legacyGroupTitle 清洗非法字符', () => {
    expect(legacyGroupTitle(' a:b*c ')).toBe('a b c');
    expect(legacyGroupTitle('.x')).toBe('x');
  });
});

describe('横幅标记', () => {
  it('按根分开记，null 清掉', () => {
    writeLegacyGroupsMark('/a', 'dismissed');
    writeLegacyGroupsMark('/b', 'migrated');
    expect(readLegacyGroupsMark('/a')).toBe('dismissed');
    expect(readLegacyGroupsMark('/b')).toBe('migrated');
    expect(JSON.parse(localStorage.getItem('wenji.legacyGroups')!)).toEqual({ '/a': 'dismissed', '/b': 'migrated' });
    writeLegacyGroupsMark('/a', null);
    expect(readLegacyGroupsMark('/a')).toBeNull();
    localStorage.setItem('wenji.legacyGroups', 'not json');
    expect(readLegacyGroupsMark('/b')).toBeNull();
  });
});
