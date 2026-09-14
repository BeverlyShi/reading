/**
 * researchNote.test.ts — 研究笔记删除 / 新建的落盘口径，以及盘上带 `noResearchNote` 时其他写入点不丢标记。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage, setQuestionBookIds, setQuestionStatus } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { initialTopicDoc } from '../createTopic';
import { renameTopic } from '../renameTopic';
import { createResearchNote, deleteResearchNote, withoutResearchNote } from '../researchNote';
import { setBooksTopics } from '../setBooksTopics';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  markUserEdit: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
}));

vi.mock('@/services/wiki/wikiService', () => ({
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  },
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
  createFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if (fs.files.has(rel)) throw new Error('文件已存在');
    fs.files.set(rel, content);
  }),
  deleteFile: vi.fn(async (_root: string, rel: string) => { fs.files.delete(rel); }),
  seedWiki: vi.fn(),
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: fs.markUserEdit }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ refresh: fs.refresh }) } }));

const ROOT = '/wiki';
const REL = 'questions/主题.md';
const HEAD = '---\nstatus: 部分回答\nbook_ids: [b1] # 显式关联\n---\n\n';
const MATERIALS = { folders: [{ id: 'f1', name: '背景', parentId: null }], placements: { 'book:b1': 'f1' } };
const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] };

/** 带资料文件夹的原生主题：页头显式关联 b1，正文由调用方给 */
function topic(body: string) {
  return serializeNativeTopic({ ...migrateTopicMarkdown(HEAD + body), materials: MATERIALS });
}

const saved = (rel = REL) => parseNativeTopic(fs.files.get(rel)!)!;

const index = () => buildWikiIndex({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async rel => fs.files.get(rel)!,
});

beforeEach(() => {
  fs.files.clear();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('删除研究笔记', () => {
  it('doc 只剩一个空段落并打标记，head 与 materials 原样；正文引用的资料都已在页头时页头一个字不动；记人工编辑', async () => {
    const original = topic('正文提到 [[book:b1]]，还有一段话。');
    fs.files.set(REL, original);

    const next = await deleteResearchNote(ROOT, REL);

    expect(fs.files.get(REL)).toBe(next);
    const native = saved();
    expect(native.head).toBe(parseNativeTopic(original)!.head);
    expect(native.materials).toEqual(MATERIALS);
    expect(native.doc).toEqual(EMPTY_DOC);
    expect(native.noResearchNote).toBe(true);
    expect(fs.markUserEdit).toHaveBeenCalledWith(ROOT, REL, next);
  });

  it('只靠正文引用挂进来的资料并进 book_ids，已有的不重复', async () => {
    fs.files.set(REL, topic('见 [[book:b2]]、[[book:b1]]，再提一次 [[book:b2]]。'));
    await deleteResearchNote(ROOT, REL);
    expect(parsePage(fs.files.get(REL)!).meta.bookIds).toEqual(['b1', 'b2']);
    expect(saved().materials).toEqual(MATERIALS);
    expect(saved().doc).toEqual(EMPTY_DOC);
  });

  it('索引给主题页带上标记，作为工作台与主标签的判断来源', async () => {
    fs.files.set(REL, withoutResearchNote(topic('正文')));
    fs.files.set('questions/另一个.md', topic('正文'));
    const built = await index();
    expect(built.byRel.get(REL)?.noResearchNote).toBe(true);
    expect(built.byRel.get('questions/另一个.md')?.noResearchNote).toBeFalsy();
  });
});

describe('新建研究笔记', () => {
  it('去掉标记，doc 换回新建主题时的初始正文，页头与资料文件夹不动；记人工编辑', async () => {
    fs.files.set(REL, withoutResearchNote(topic('[[book:b2]]')));
    const before = saved();

    const next = await createResearchNote(ROOT, REL);

    const native = saved();
    expect('noResearchNote' in native).toBe(false);
    expect(native.doc).toEqual(initialTopicDoc());
    expect(native.head).toBe(before.head);
    expect(native.materials).toEqual(MATERIALS);
    expect(fs.markUserEdit).toHaveBeenCalledWith(ROOT, REL, next);
    expect((await index()).byRel.get(REL)?.noResearchNote).toBeFalsy();
  });
});

describe('盘上带标记时，其他写入点写完标记仍在', () => {
  const flagged = () => withoutResearchNote(topic('正文'));

  it('改状态、改 book_ids（页头定点写入）', () => {
    const status = parseNativeTopic(setQuestionStatus(flagged(), '已回答'))!;
    expect(status.noResearchNote).toBe(true);
    expect(status.doc).toEqual(EMPTY_DOC);
    const books = parseNativeTopic(setQuestionBookIds(flagged(), ['b1', 'b9']))!;
    expect(books.noResearchNote).toBe(true);
    expect(books.doc).toEqual(EMPTY_DOC);
  });

  it('放进 / 移出资料（连带资料文件夹位置）', async () => {
    fs.files.set(REL, flagged());
    await setBooksTopics(ROOT, ['b9'], [REL], []);
    expect(saved().noResearchNote).toBe(true);
    await setBooksTopics(ROOT, ['b1'], [], [REL]);
    expect(saved().noResearchNote).toBe(true);
    expect(saved().materials?.placements).toEqual({});
    expect(saved().doc).toEqual(EMPTY_DOC);
  });

  it('主题改名', async () => {
    fs.files.set(REL, flagged());
    const next = await renameTopic(ROOT, await index(), REL, '新主题');
    expect(saved(next).noResearchNote).toBe(true);
    expect(saved(next).doc).toEqual(EMPTY_DOC);
  });
});
