// @vitest-environment node
/**
 * migrateTopicNote.test.ts — 存量主题正文转成工作台里的一篇文档：转出来的文件、清空后的主题、已迁过不再动盘。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { withoutResearchNote } from '../researchNote';
import { isEmptyTopicDoc, migrateTopicNote } from '../migrateTopicNote';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  markUserEdit: vi.fn(async () => {}),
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
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: fs.markUserEdit }));

const ROOT = '/wiki';
const REL = 'questions/主题.md';
const TITLE = '主题';
const HEAD = '---\nstatus: 部分回答\nbook_ids: [b1]\n---\n\n';

/** 带资料文件夹的原生主题：正文由调用方给 */
const topic = (body: string) => serializeNativeTopic({
  ...migrateTopicMarkdown(HEAD + body),
  materials: { folders: [], placements: { 'book:b1': null } },
});

const saved = (rel: string) => fs.files.get(rel)!;

beforeEach(() => {
  fs.files.clear();
  vi.clearAllMocks();
});

describe('正文算不算空', () => {
  const docOf = (body: string) => migrateTopicMarkdown(HEAD + body).doc;

  it('只有空段落算空', () => {
    expect(isEmptyTopicDoc(docOf(''))).toBe(true);
    expect(isEmptyTopicDoc({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph' }] })).toBe(true);
    expect(isEmptyTopicDoc(undefined)).toBe(true);
  });

  it('有文字、有图片、有标题都不算空', () => {
    expect(isEmptyTopicDoc(docOf('一句话'))).toBe(false);
    expect(isEmptyTopicDoc(docOf('## 小标题'))).toBe(false);
    expect(isEmptyTopicDoc(docOf('![图](a.png)'))).toBe(false);
  });
});

describe('迁移存量主题', () => {
  it('正文非空：转成「研究笔记」文档挂在主题下，主题只剩页头与标记', async () => {
    fs.files.set(REL, topic('第一段。\n\n第二段提到 [[book:b2]]。'));

    const result = await migrateTopicNote(ROOT, REL, TITLE, []);

    expect(result?.outputRel).toBe('输出/研究笔记.md');
    const parsed = parsePage(saved('输出/研究笔记.md'));
    expect(parsed.meta.topic).toBe(TITLE);
    expect(parsed.body).toContain('第一段。');
    expect(parsed.body).toContain('[[book:b2]]');
    expect(fs.markUserEdit).toHaveBeenCalledWith(ROOT, '输出/研究笔记.md', saved('输出/研究笔记.md'));

    const native = parseNativeTopic(saved(REL))!;
    expect(native.noResearchNote).toBe(true);
    expect(native.doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(result?.topic).toBe(saved(REL));
    // 只靠正文引用挂进来的资料并进页头，转走正文也不会丢
    expect(parsePage(saved(REL)).meta.bookIds).toEqual(['b1', 'b2']);
  });

  it('正文里的交互模块迁成文档后，源码与状态都还在', async () => {
    const attrs = {
      version: 1, title: '计数器', format: 'react', code: 'export function Pattern() {\n  return <b>`1`</b>;\n}',
      html: '<button>旧版</button>', state: { count: 3 }, texts: { label: '加一' }, layout: 'right', width: 45,
    };
    fs.files.set(REL, serializeNativeTopic({
      ...migrateTopicMarkdown(HEAD),
      doc: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: '前文' }] },
        { type: 'interactiveModule', attrs },
      ] },
    }));

    await migrateTopicNote(ROOT, REL, TITLE, []);

    const doc = markdownToDoc(parsePage(saved('输出/研究笔记.md')).body);
    expect(doc.content?.map(node => node.type)).toEqual(['paragraph', 'interactiveModule']);
    expect(doc.content?.[1].attrs).toEqual({ ...attrs, id: null, permissions: [] });
  });

  it('「研究笔记」被占用时依次往后取名', async () => {
    fs.files.set(REL, topic('正文'));
    fs.files.set('输出/研究笔记 2.md', '');

    const result = await migrateTopicNote(ROOT, REL, TITLE, ['输出/研究笔记.md']);

    expect(result?.outputRel).toBe('输出/研究笔记 3.md');
  });

  it('正文为空：不建文档，只给主题打标记', async () => {
    fs.files.set(REL, topic(''));

    const result = await migrateTopicNote(ROOT, REL, TITLE, []);

    expect(result?.outputRel).toBeNull();
    expect([...fs.files.keys()]).toEqual([REL]);
    expect(parseNativeTopic(saved(REL))!.noResearchNote).toBe(true);
  });

  it('已经迁过（盘上带标记）：返回 null，一个字节都不写', async () => {
    const flagged = withoutResearchNote(topic('正文'));
    fs.files.set(REL, flagged);

    expect(await migrateTopicNote(ROOT, REL, TITLE, [])).toBeNull();
    expect(saved(REL)).toBe(flagged);
    expect(fs.markUserEdit).not.toHaveBeenCalled();
  });
});
