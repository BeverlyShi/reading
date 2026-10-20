// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import type { TopicMaterialFolder } from '@/services/wiki/topicMaterials';
import { topicFileContent } from '../createTopic';
import { moveBooksToTopic, revertBooksTopics, setBooksTopics } from '../setBooksTopics';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  writeFile: vi.fn(),
  markUserEdit: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
  index: { byType: { question: [] as Array<{ rel: string; bookIds: string[] }> } },
}));

vi.mock('@/services/wiki/wikiService', () => ({
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  },
  writeFile: fs.writeFile,
  createFile: vi.fn(),
  seedWiki: vi.fn(),
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: fs.markUserEdit }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ refresh: fs.refresh, index: fs.index }) } }));

const FOLDER: TopicMaterialFolder = { id: 'f1', name: '文件夹', parentId: null };

function nativeTopic(bookIds: string[], placements: Record<string, string | null>, folders: TopicMaterialFolder[] = [FOLDER]) {
  const doc = parseNativeTopic(topicFileContent('部分回答', bookIds))!;
  return serializeNativeTopic({ ...doc, materials: { folders, placements } });
}

const bookIdsOf = (rel: string) => parsePage(fs.files.get(rel)!).meta.bookIds;
const placementsOf = (rel: string) => parseNativeTopic(fs.files.get(rel)!)!.materials!.placements;

/** 把盘上主题文件的 book_ids 同步进桩索引（moveBooksToTopic 按索引找书现在在哪个主题） */
function syncIndex() {
  fs.index.byType.question = [...fs.files.keys()]
    .filter(rel => rel.startsWith('questions/'))
    .map(rel => ({ rel, bookIds: bookIdsOf(rel) }));
}

beforeEach(() => {
  fs.files.clear();
  vi.clearAllMocks();
  fs.writeFile.mockImplementation(async (_root: string, rel: string, text: string) => { fs.files.set(rel, text); });
});

describe('setBooksTopics · markdown 页头', () => {
  it('加入去重追加、移出过滤，页头其余字段与正文不动；写完全部才刷新一次索引', async () => {
    fs.files.set('questions/甲.md', '---\nstatus: 部分回答\nbook_ids: [a]\nrelations:\n  parent: []\n---\n\n正文 [[book:z]]\n');
    fs.files.set('questions/乙.md', '---\nstatus: 未解答\nbook_ids:\n  - a\n  - b\n---\n\n');

    const changes = await setBooksTopics('/wiki', ['a', 'c', 'a'], ['questions/甲.md'], ['questions/乙.md']);

    expect(bookIdsOf('questions/甲.md')).toEqual(['a', 'c']);
    expect(fs.files.get('questions/甲.md')).toContain('relations:\n  parent: []');
    expect(fs.files.get('questions/甲.md')).toContain('正文 [[book:z]]');
    expect(bookIdsOf('questions/乙.md')).toEqual(['b']);
    expect(changes).toEqual([
      { rel: 'questions/甲.md', added: ['c'], removed: [], placements: {} },
      { rel: 'questions/乙.md', added: [], removed: ['a'], placements: {} },
    ]);
    expect(fs.markUserEdit).toHaveBeenCalledTimes(2);
    expect(fs.refresh).toHaveBeenCalledOnce();
    expect(fs.refresh.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...fs.writeFile.mock.invocationCallOrder));
  });

  it('一次放进两个主题直接拒绝，不写盘：一份资料只能属于一个主题', async () => {
    fs.files.set('questions/甲.md', '---\nbook_ids: []\n---\n');
    fs.files.set('questions/丙.md', '---\nbook_ids: []\n---\n');
    await expect(setBooksTopics('/wiki', ['a'], ['questions/甲.md', 'questions/丙.md'], [])).rejects.toThrow('只能属于一个主题');
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('没有实际变化的主题不写盘；同一主题同时在两边按移出处理', async () => {
    fs.files.set('questions/丙.md', '---\nbook_ids: [a]\n---\n');
    expect(await setBooksTopics('/wiki', ['b'], [], ['questions/丙.md'])).toEqual([]);
    expect(fs.writeFile).not.toHaveBeenCalled();

    await setBooksTopics('/wiki', ['a'], ['questions/丙.md'], ['questions/丙.md']);
    expect(bookIdsOf('questions/丙.md')).toEqual([]);
  });

  it('撤销只反做这次真改了的：原本就在的书不会被摘掉', async () => {
    fs.files.set('questions/甲.md', '---\nbook_ids: [a]\n---\n');
    fs.files.set('questions/乙.md', '---\nbook_ids: [a, b]\n---\n');
    const changes = await setBooksTopics('/wiki', ['a', 'c'], ['questions/甲.md'], ['questions/乙.md']);
    await revertBooksTopics('/wiki', changes);
    expect(bookIdsOf('questions/甲.md')).toEqual(['a']);
    expect(bookIdsOf('questions/乙.md')).toEqual(['b', 'a']);
    expect(fs.refresh).toHaveBeenCalledTimes(2);
  });
});

describe('setBooksTopics · 原生信封', () => {
  it('移出时删掉 materials.placements 的对应项，撤销时放回原文件夹', async () => {
    const rel = 'questions/原生.md';
    fs.files.set(rel, nativeTopic(['a', 'b'], { 'book:a': 'f1', 'book:b': null }));

    const changes = await setBooksTopics('/wiki', ['a'], [], [rel]);
    expect(bookIdsOf(rel)).toEqual(['b']);
    expect(placementsOf(rel)).toEqual({ 'book:b': null });
    expect(changes).toEqual([{ rel, added: [], removed: ['a'], placements: { 'book:a': 'f1' } }]);

    await revertBooksTopics('/wiki', changes);
    expect(bookIdsOf(rel)).toEqual(['b', 'a']);
    expect(placementsOf(rel)).toEqual({ 'book:b': null, 'book:a': 'f1' });
  });

  it('只在正文里引用、不在 book_ids 里的书，移出也清掉它的文件夹位置', async () => {
    const rel = 'questions/原生.md';
    fs.files.set(rel, nativeTopic(['b'], { 'book:a': null }));
    const changes = await setBooksTopics('/wiki', ['a'], [], [rel]);
    expect(bookIdsOf(rel)).toEqual(['b']);
    expect(placementsOf(rel)).toEqual({});
    expect(changes).toEqual([{ rel, added: [], removed: [], placements: { 'book:a': null } }]);
  });

  it('撤销时原文件夹已被删掉就不放回位置，book_ids 照样恢复', async () => {
    const rel = 'questions/原生.md';
    fs.files.set(rel, nativeTopic(['a'], { 'book:a': 'f1' }));
    const changes = await setBooksTopics('/wiki', ['a'], [], [rel]);
    fs.files.set(rel, nativeTopic([], {}, []));
    await revertBooksTopics('/wiki', changes);
    expect(bookIdsOf(rel)).toEqual(['a']);
    expect(placementsOf(rel)).toEqual({});
  });
});

describe('moveBooksToTopic', () => {
  beforeEach(() => {
    fs.files.set('questions/甲.md', '---\nbook_ids: [a, b]\n---\n\n正文 [[book:c]]\n');
    fs.files.set('questions/乙.md', '---\nbook_ids: [c]\n---\n');
    fs.files.set('questions/丙.md', '---\nbook_ids: []\n---\n');
    syncIndex();
  });

  it('从原主题摘掉再放进目标主题；正文引用不算归属，不会被当成「原主题」去改', async () => {
    const changes = await moveBooksToTopic('/wiki', ['a', 'c'], 'questions/丙.md');
    expect(bookIdsOf('questions/甲.md')).toEqual(['b']);
    expect(fs.files.get('questions/甲.md')).toContain('正文 [[book:c]]');
    expect(bookIdsOf('questions/乙.md')).toEqual([]);
    expect(bookIdsOf('questions/丙.md')).toEqual(['a', 'c']);
    expect(changes).toEqual([
      { rel: 'questions/甲.md', added: [], removed: ['a'], placements: {} },
      { rel: 'questions/乙.md', added: [], removed: ['c'], placements: {} },
      { rel: 'questions/丙.md', added: ['a', 'c'], removed: [], placements: {} },
    ]);
    expect(fs.refresh).toHaveBeenCalledOnce();
  });

  it('移到 null = 回未归类：只摘不放', async () => {
    const changes = await moveBooksToTopic('/wiki', ['b'], null);
    expect(bookIdsOf('questions/甲.md')).toEqual(['a']);
    expect(changes).toEqual([{ rel: 'questions/甲.md', added: [], removed: ['b'], placements: {} }]);
  });

  it('已经只在目标主题里的书不产生写入', async () => {
    expect(await moveBooksToTopic('/wiki', ['a', 'b'], 'questions/甲.md')).toEqual([]);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('revertBooksTopics 撤销回原状', async () => {
    const changes = await moveBooksToTopic('/wiki', ['a', 'c'], 'questions/丙.md');
    await revertBooksTopics('/wiki', changes);
    expect(bookIdsOf('questions/甲.md').sort()).toEqual(['a', 'b']);
    expect(bookIdsOf('questions/乙.md')).toEqual(['c']);
    expect(bookIdsOf('questions/丙.md')).toEqual([]);
  });
});
