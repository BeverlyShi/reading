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
  bookPageFileName, checkKnowledgeName, createExcerptPage, createKnowledgePage, createLegacySourcePage, excerptPageContent,
  bookReferencesLine, knowledgePageContent, folderKnowledgePageContent, folderKnowledgeRelOf,
} = await import('../createKnowledge');
const { setWikiLayoutV2Cached, __resetWikiLayoutV2Cache } = await import('@/services/wiki/wikiLayoutFlag');
const { parsePage: parseKnowledgePage } = await import('@/services/wiki/frontmatter');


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

const library = {
  'questions/主题一.md': '---\nbook_ids: [b1]\n---\n\n',
  'questions/主题二.md': '---\nbook_ids: [b1]\n---\n\n',
  'questions/Harness 是什么.md': '---\n---\n\n',
  '输出/读书笔记.md': '[[book:b1]]\n\n[[上下文工程]]',
  'excerpts/第二本书.md': '---\nbook_id: b2\n---\n\n',
  'concepts/上下文工程.md': '正文',
  'concepts/Harness.md': '---\nbook_ids:\n  - b2\n---\n\n正文',
  'concepts/Harness 层.md': '正文',
  'concepts/工程.md': '---\nbook_ids: [b1]\n---\n\n正文',
  'entities/Anthropic.md': '正文',
  '输出/周报.md': '[[主题一]]\n\n',
};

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

describe('checkKnowledgeName', () => {
  const check = async (name: string, kind: 'concept' | 'entity' = 'concept', extraTitles?: string[]) => (
    checkKnowledgeName({ index: await indexOf(library), kind, name, extraTitles })
  );

  it('空 / 不合法三种', async () => {
    expect(await check('   ')).toMatchObject({ state: 'empty', message: '名字就是这一页的身份，全库唯一。' });
    expect(await check('a/b')).toMatchObject({ state: 'invalid', message: '名字里不能有 / \\ : * ? " < > |，也不能以 . 开头' });
    expect(await check('.hidden')).toMatchObject({ state: 'invalid' });
    expect(await check('字'.repeat(81))).toMatchObject({ state: 'invalid', message: '名字最多 80 个字' });
    expect(await check(' Claude ')).toMatchObject({ state: 'invalid', message: '这个名字留给规范文件了，换一个吧' });
  });

  it('同类同名一律是「已存在」：「已挂在这份资料下」已退役', async () => {
    const exists = await check(' harness ');
    expect(exists).toMatchObject({ state: 'exists', name: 'harness', message: '库里已有概念「Harness」。' });
    expect(exists.hit?.rel).toBe('concepts/Harness.md');
    const used = await check('上下文工程');
    expect(used).toMatchObject({ state: 'exists' });
    expect(used.hit?.rel).toBe('concepts/上下文工程.md');
    expect(await check('工程')).toMatchObject({ state: 'exists' });
  });

  it('「已存在」的提示不报主题数，被多个主题在用也一样', async () => {
    const index = await indexOf(library);
    const message = checkKnowledgeName({ index, kind: 'concept', name: '上下文工程' }).message;
    expect(message).toBe('库里已有概念「上下文工程」。');
    expect(message).not.toMatch(/\d/);
  });

  it('被占用：类型词随占用方；文件树里有、索引里没有的写「页面」', async () => {
    expect(await check('harness 是什么')).toMatchObject({
      state: 'taken', owner: { label: '主题', title: 'Harness 是什么' },
      message: '「Harness 是什么」已经是一个主题的名字。页面名字全库不能重复，换一个吧。',
    });
    expect((await check('第二本书')).owner).toEqual({ label: '摘录', title: '第二本书' });
    expect((await check('anthropic')).owner).toEqual({ label: '实体', title: 'Anthropic' });
    expect((await check('Harness', 'entity')).owner).toEqual({ label: '概念', title: 'Harness' });
    expect((await check('周报')).owner).toEqual({ label: '页面', title: '周报' });
    expect(await check('草稿', 'concept', ['草稿'])).toMatchObject({ state: 'taken', owner: { label: '页面', title: '草稿' } });
  });

  it('可新建', async () => {
    expect(await check(' 提示词 ', 'entity')).toMatchObject({ state: 'new', name: '提示词', message: '会新建实体「提示词」，建好直接打开编辑。' });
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

  it('概念 / 实体：topic 写主题，不写 book_ids；书写成正文开头的一行书引用', async () => {
    const content = knowledgePageContent('主题一', [], today);
    expect(content).toBe('---\ncreated_at: 2026-09-04\ntopic: 主题一\n---\n\n');
    const withBooks = knowledgePageContent('主题一', ['b1', 'b2', 'b1'], today);
    expect(withBooks).toBe(`${content}[[book:b1]] [[book:b2]]\n`);
    const index = await indexOf({ 'questions/主题一.md': '---\n---\n\n', 'concepts/新.md': withBooks });
    expect(index.byRel.get('concepts/新.md')).toMatchObject({ bookIds: [], parseWarnings: [], topic: '主题一' });
    expect(index.byRel.get('concepts/新.md')!.linkNames).toEqual(['book:b1', 'book:b2']);
  });

  it('推不出主题（空串）就不写 topic', () => {
    expect(knowledgePageContent('  ', [], today)).toBe('---\ncreated_at: 2026-09-04\n---\n\n');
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

  it('新建概念 / 实体：seed → 建 → 记人工编辑；文件已存在透传报错', async () => {
    const rel = await createKnowledgePage('/wiki', { kind: 'entity', name: ' Anthropic ', topicTitle: '主题一', bookIds: ['b1'] });
    expect(rel).toBe('entities/Anthropic.md');
    expect(state.calls).toEqual(['seed', 'create:entities/Anthropic.md', 'mark:entities/Anthropic.md']);
    expect(state.files.get(rel)).toContain('topic: 主题一\n');
    expect(state.files.get(rel)).not.toContain('book_ids');
    expect(state.files.get(rel)).toMatch(/---\n\n\[\[book:b1\]\]\n$/);

    await expect(createKnowledgePage('/wiki', { kind: 'entity', name: 'anthropic', topicTitle: '主题一' })).rejects.toThrow('文件已存在');
    expect(state.markUserEdit).toHaveBeenCalledTimes(1);
  });
});

describe('概念 / 实体 · 主题即文件夹', () => {
  it('落在主题文件夹里（可指定子文件夹），页头写 type 不写 topic；没有主题落待整理', async () => {
    expect(folderKnowledgeRelOf('甲', ' 记忆 ')).toBe('甲/记忆.md');
    expect(folderKnowledgeRelOf('甲', '记忆', '甲/论文/')).toBe('甲/论文/记忆.md');
    expect(folderKnowledgeRelOf('', 'X')).toBe('待整理/X.md');
    const meta = parseKnowledgePage(folderKnowledgePageContent('entity', ['b1'])).meta;
    expect(meta.type).toBe('entity');
    expect(meta.topic).toBeNull();
    setWikiLayoutV2Cached('/wiki', true);
    try {
      state.createFile.mockImplementation(async () => {});
      state.markUserEdit.mockImplementation(async () => {});
      state.seedWiki.mockImplementation(async () => {});
      expect(await createKnowledgePage('/wiki', { kind: 'concept', name: '记忆', topicTitle: '甲' })).toBe('甲/记忆.md');
    } finally {
      __resetWikiLayoutV2Cache();
    }
  });
});
