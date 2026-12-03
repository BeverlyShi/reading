// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiIndex } from '@/services/wiki/wikiIndex';

const state = vi.hoisted(() => ({
  files: new Map<string, string>(),
  calls: [] as string[],
  seedWiki: vi.fn(),
  createFile: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  markUserEdit: vi.fn(),
}));

vi.mock('@/services/wiki/wikiService', () => ({
  seedWiki: state.seedWiki,
  createFile: state.createFile,
  readFile: state.readFile,
  writeFile: state.writeFile,
  listTree: vi.fn(async () => []),
  ensureDir: vi.fn(async () => {}),
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));

const { buildWikiIndex } = await import('@/services/wiki/wikiIndex');
const {
  bookPageFileName, createExcerptPage, createLegacySourcePage, excerptPageContent, bookReferencesLine,
} = await import('../pageFiles');


beforeEach(() => {
  vi.clearAllMocks();
  state.files = new Map();
  state.calls = [];
  state.seedWiki.mockImplementation(async () => { state.calls.push('seed'); });
  state.createFile.mockImplementation(async (_root: string, rel: string, content: string) => {
    state.calls.push(`create:${rel}`);
    if ([...state.files.keys()].some(key => key.toLowerCase() === rel.toLowerCase())) throw new Error('文件已存在');
    state.files.set(rel, content);
  });
  state.readFile.mockImplementation(async (_root: string, rel: string) => state.files.get(rel) ?? '');
  state.writeFile.mockImplementation(async (_root: string, rel: string, content: string) => {
    state.calls.push(`write:${rel}`);
    state.files.set(rel, content);
  });
  state.markUserEdit.mockImplementation(async (_root: string, rel: string) => { state.calls.push(`mark:${rel}`); });
});

async function indexOf(files: Record<string, string>): Promise<WikiIndex> {
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
}


describe('bookPageFileName', () => {
  it('非法字符换空格、空白合一、去开头的点、最长 80 字', () => {
    expect(bookPageFileName('  ..利率/估值:*入门?  "指南"  ', [])).toBe('利率 估值 入门 指南');
    expect(bookPageFileName('a'.repeat(100), [])).toBe('a'.repeat(80));
    expect(bookPageFileName('/:*', [])).toBe('未命名资料');
  });

  it('撞名不分大小写，依次加「 2」「 3」；CLAUDE 留给规范文件', () => {
    expect(bookPageFileName('Harness', ['harness'])).toBe('Harness 2');
    expect(bookPageFileName('Harness', ['HARNESS', 'harness 2'])).toBe('Harness 3');
    expect(bookPageFileName('claude', [])).toBe('claude 2');
  });
});


describe('页头模板', () => {
  const today = new Date(2026, 8, 4);

  it('摘录页：created_at + book_id，正文空', async () => {
    const content = excerptPageContent('b1', today);
    expect(content).toBe('---\ncreated_at: 2026-09-04\nbook_id: b1\n---\n\n');
    const index = await indexOf({ 'excerpts/新.md': content });
    expect(index.byRel.get('excerpts/新.md')).toMatchObject({ bookId: 'b1', parseWarnings: [] });
  });



  it('书引用行：去重、去空白、同一行空格隔开；没有书是空串', () => {
    expect(bookReferencesLine(['a', ' b ', 'a', ''])).toBe('[[book:a]] [[book:b]]');
    expect(bookReferencesLine([])).toBe('');
  });
});

describe('落盘', () => {
  it('新建摘录页：seed → 按资料标题建 → 记人工编辑', async () => {
    const rel = await createExcerptPage('/wiki', { bookId: 'b1', bookTitle: '利率/估值', takenTitles: ['利率 估值'] });
    expect(rel).toBe('excerpts/利率 估值 2.md');
    expect(state.calls).toEqual(['seed', 'create:excerpts/利率 估值 2.md', 'mark:excerpts/利率 估值 2.md']);
    expect(state.files.get(rel)).toContain('book_id: b1\n');
  });

  it('新建摘录页时盘上有索引不知道的同名文件：换下一个名字', async () => {
    state.files.set('excerpts/利率.md', '');
    state.files.set('excerpts/利率 2.md', '');
    const rel = await createExcerptPage('/wiki', { bookId: 'b1', bookTitle: '利率', takenTitles: [] });
    expect(rel).toBe('excerpts/利率 3.md');
    expect(state.createFile).toHaveBeenCalledTimes(3);
  });

  it('遗留：MCP 经桥建内容总结仍落 sources/（等迁移转走），attribution none 不记人工编辑', async () => {
    const rel = await createLegacySourcePage('/wiki', { bookId: 'b1', bookTitle: '利率', takenTitles: [], attribution: 'none' });
    expect(rel).toBe('sources/利率.md');
    expect(state.calls).toEqual(['seed', 'create:sources/利率.md']);
    expect(state.files.get(rel)).toContain('book_id: b1\n');
  });

});
