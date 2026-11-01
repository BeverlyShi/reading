import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { buildNameIndex } from '@/services/wiki/pageView';
import { renameTopic, rewriteFrontmatterRefs, rewriteLinkInner, rewriteMarkdownLinks } from '../renameTopic';
import { outputFileContent } from '../createOutput';
import { __resetTodoStore, useTodoStore } from '@/stores/todoStore';

const fs = vi.hoisted(() => ({ files: new Map<string, string>(), markUserEdit: vi.fn(async () => {}) }));

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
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
  // 主题即文件夹：挪整个文件夹（按前缀）
  moveEntry: vi.fn(async (_root: string, from: string, to: string) => {
    for (const rel of [...fs.files.keys()]) {
      if (rel === from || rel.startsWith(`${from}/`)) {
        fs.files.set(`${to}${rel.slice(from.length)}`, fs.files.get(rel)!);
        fs.files.delete(rel);
      }
    }
  }),
  commitWiki: vi.fn(async () => {}),
}));
// 收尾改键（relocate.rekeyRelState）要用到其余导出：非桌面环境下它们读空写空
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit: fs.markUserEdit,
}));

const index = () => buildWikiIndex({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async rel => fs.files.get(rel)!,
});

const nativeTopic = (links: Array<{ raw: string; target: string; alias?: string | null; blockId?: string | null }>) => serializeNativeTopic({
  format: 'reading-topic', version: 1, head: '---\nstatus: 未解答\n---\n\n',
  doc: { type: 'doc', content: [{ type: 'paragraph', content: links.map(attrs => ({ type: 'wikiLink', attrs: { alias: null, blockId: null, ...attrs } })) }] },
});

beforeEach(() => {
  fs.files.clear();
  vi.clearAllMocks();
  localStorage.clear();
  __resetTodoStore();
});

describe('rewriteLinkInner', () => {
  it.each([
    ['旧主题', '新主题'],
    ['旧主题|别名', '新主题|别名'],
    ['旧主题#^abc123', '新主题#^abc123'],
    ['questions/旧主题.md', 'questions/新主题.md'],
    ['questions/旧主题', 'questions/新主题'],
    ['questions/旧主题.md#^abc123|看这里', 'questions/新主题.md#^abc123|看这里'],
    ['旧主题.md', '新主题.md'],
  ])('%s → %s', (inner, expected) => {
    expect(rewriteLinkInner(inner, 'questions/新主题.md')).toBe(expected);
  });
});

describe('rewriteMarkdownLinks', () => {
  it('代码块与行内代码里的链接不动，保留换行符', () => {
    const text = '[[旧]]\r\n`[[旧]]`\n```\n[[旧]]\n```\n末行 [[旧|别名]] [[别的]]';
    const out = rewriteMarkdownLinks(text, inner => inner.startsWith('旧'), 'questions/新.md');
    expect(out).toBe('[[新]]\r\n`[[旧]]`\n```\n[[旧]]\n```\n末行 [[新|别名]] [[别的]]');
  });

  it('名字与别名里带方括号的链接也认得出、改得对', () => {
    const text = '见 [[questions/[AINews] 旧.md|[AINews] 旧]] 与 [[[AINews] 旧]]';
    const out = rewriteMarkdownLinks(text, inner => inner.includes('[AINews] 旧'), 'questions/[AINews] 新.md');
    expect(out).toBe('见 [[questions/[AINews] 新.md|[AINews] 旧]] 与 [[[AINews] 新]]');
  });
});

describe('rewriteMarkdownLinks · markdown 链接', () => {
  const matches = (target: string) => /(^|\/)旧 主题(\.md)?$/.test(target) || /(^|\/)旧主题(\.md)?$/.test(target);
  it.each([
    ['[文字](questions/旧主题.md)', '[文字](questions/新 主题.md)'],
    ['[文字](../questions/旧主题.md#小节 "提示")', '[文字](../questions/新 主题.md#小节 "提示")'],
    ['[文字](questions/%E6%97%A7%E4%B8%BB%E9%A2%98.md)', '[文字](questions/%E6%96%B0%20%E4%B8%BB%E9%A2%98.md)'],
    ['[文字](questions/旧%20主题.md)', '[文字](questions/新%20主题.md)'],
    ['[文字](<questions/旧 主题.md>)', '[文字](<questions/新 主题.md>)'],
    ['[文字](questions/旧 主题.md)', '[文字](questions/新 主题.md)'],
    ['[外链](https://x.com/旧主题.md) [别的](questions/别的.md) `[码](questions/旧主题.md)`', '[外链](https://x.com/旧主题.md) [别的](questions/别的.md) `[码](questions/旧主题.md)`'],
  ])('%s', (text, expected) => {
    expect(rewriteMarkdownLinks(text, matches, 'questions/新 主题.md')).toBe(expected);
  });
});

describe('rewriteFrontmatterRefs', () => {
  const matches = (inner: string) => /^(\[\[)?(questions\/)?旧主题(\.md)?(#[^|]*)?(\|.*)?(\]\])?$/.test(inner);
  it('relations 各字段：标题换标题、路径换路径，引号、注释、其他字段与正文原样', () => {
    const text = [
      '---',
      'status: 未解答',
      'merged_from: 旧主题',
      'relations:',
      '  parent:',
      '    - 旧主题',
      '    - "questions/旧主题.md" # 带路径',
      '  children: [旧主题, 别的]',
      '  related: "[[旧主题|别名]]"',
      '  depends_on:',
      "    - 'questions/旧主题'",
      '  conflicts_with: []',
      '  unknown:',
      '    - 旧主题',
      '---',
      '',
      '正文 parent: 旧主题',
    ].join('\r\n');
    const out = rewriteFrontmatterRefs(text, matches, 'questions/新主题.md');
    expect(out).toBe([
      '---',
      'status: 未解答',
      'merged_from: 旧主题',
      'relations:',
      '  parent:',
      '    - 新主题',
      '    - "questions/新主题.md" # 带路径',
      '  children: [新主题, 别的]',
      '  related: "[[新主题|别名]]"',
      '  depends_on:',
      "    - 'questions/新主题'",
      '  conflicts_with: []',
      '  unknown:',
      '    - 旧主题',
      '---',
      '',
      '正文 parent: 旧主题',
    ].join('\r\n'));
  });

  it('页头 topic 指向目标就换成新名，别的主题不动', () => {
    expect(rewriteFrontmatterRefs('---\ntopic: 旧主题\n---\n正文 topic: 旧主题', matches, 'questions/新主题.md'))
      .toBe('---\ntopic: 新主题\n---\n正文 topic: 旧主题');
    expect(rewriteFrontmatterRefs('---\ntopic: 别的\n---\n', matches, 'questions/新主题.md')).toBe('---\ntopic: 别的\n---\n');
  });

  it('没有页头原样返回', () => {
    expect(rewriteFrontmatterRefs('relations:\n  parent: 旧主题', matches, 'questions/新主题.md')).toBe('relations:\n  parent: 旧主题');
  });
});

describe('renameTopic', () => {
  it('页头 relations 与 markdown 链接也跟着改（含原生主题的页头与 link 标记）', async () => {
    fs.files.set('questions/旧 主题.md', nativeTopic([]));
    fs.files.set('concepts/概念.md', '---\nrelations:\n  parent:\n    - 旧 主题\n  related: [questions/旧 主题.md]\n---\n\n见 [这里](../questions/旧%20主题.md) 与 [那里](<questions/旧 主题.md#^abc>)');
    const native = parseNativeTopic(nativeTopic([]))!;
    fs.files.set('questions/子.md', serializeNativeTopic({
      ...native,
      head: '---\nstatus: 未解答\nrelations:\n  parent: "[[旧 主题]]"\n---\n\n',
      doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '链接', marks: [{ type: 'link', attrs: { href: 'questions/旧%20主题.md' } }] }] }] },
    }));

    await renameTopic('/wiki', await index(), 'questions/旧 主题.md', '新 主题');

    expect(fs.files.get('concepts/概念.md')).toBe('---\nrelations:\n  parent:\n    - 新 主题\n  related: [questions/新 主题.md]\n---\n\n见 [这里](../questions/新%20主题.md) 与 [那里](<questions/新 主题.md#^abc>)');
    const child = parseNativeTopic(fs.files.get('questions/子.md')!)!;
    expect(child.head).toBe('---\nstatus: 未解答\nrelations:\n  parent: "[[新 主题]]"\n---\n\n');
    expect(child.doc.content![0].content![0].marks).toEqual([{ type: 'link', attrs: { href: 'questions/新%20主题.md' } }]);
  });

  it('页头 topic 写着它的概念页（正文没链它、不在反链里）也跟着改', async () => {
    fs.files.set('questions/旧主题.md', nativeTopic([]));
    fs.files.set('concepts/久期.md', '---\ncreated_at: 2026-09-01\ntopic: 旧主题\n---\n\n正文\n');

    await renameTopic('/wiki', await index(), 'questions/旧主题.md', '新主题');

    expect(fs.files.get('concepts/久期.md')).toBe('---\ncreated_at: 2026-09-01\ntopic: 新主题\n---\n\n正文\n');
  });

  it('新模板建的文档（页头写主题、正文为空）改名后页头跟着换，正文仍是空的', async () => {
    fs.files.set('questions/旧主题.md', nativeTopic([]));
    fs.files.set('输出/未命名文档.md', outputFileContent('旧主题'));

    await renameTopic('/wiki', await index(), 'questions/旧主题.md', '新主题');

    const text = fs.files.get('输出/未命名文档.md')!;
    expect(text).toBe(outputFileContent('新主题'));
    const parsed = parsePage(text);
    expect(parsed.meta.topic).toBe('新主题');
    expect(parsed.body.trim()).toBe('');
  });

  it('新建 + 删旧，改写 markdown 页与原生主题里指向旧主题的各种写法，记人工编辑，搬标签布局', async () => {
    fs.files.set('questions/旧主题.md', nativeTopic([]));
    fs.files.set('concepts/概念.md', '---\n---\n\n见 [[旧主题]]、[[questions/旧主题.md|别名]]、[[旧主题#^abc123]]，`[[旧主题]]` 不动');
    fs.files.set('输出/稿.md', '[[questions/旧主题]] 与 [[概念]]');
    fs.files.set('questions/另一个.md', nativeTopic([
      { raw: '[[旧主题|看这]]', target: '旧主题', alias: '看这' },
      { raw: '[[旧主题#^blk001]]', target: '旧主题', blockId: 'blk001' },
      { raw: '[[概念]]', target: '概念' },
    ]));
    localStorage.setItem('pageTabs:questions/旧主题.md', '{"panes":[]}');
    const oldContent = fs.files.get('questions/旧主题.md');

    const next = await renameTopic('/wiki', await index(), 'questions/旧主题.md', '  新主题 ');

    expect(next).toBe('questions/新主题.md');
    expect(fs.files.has('questions/旧主题.md')).toBe(false);
    expect(fs.files.get('questions/新主题.md')).toBe(oldContent);
    expect(fs.files.get('concepts/概念.md')).toBe('---\n---\n\n见 [[新主题]]、[[questions/新主题.md|别名]]、[[新主题#^abc123]]，`[[旧主题]]` 不动');
    expect(fs.files.get('输出/稿.md')).toBe('[[questions/新主题]] 与 [[概念]]');

    const native = parseNativeTopic(fs.files.get('questions/另一个.md')!)!;
    const links = native.doc.content![0].content!.map(node => node.attrs);
    expect(links).toEqual([
      { raw: '[[新主题|看这]]', target: '新主题', alias: '看这', blockId: null },
      { raw: '[[新主题#^blk001]]', target: '新主题', alias: null, blockId: 'blk001' },
      { raw: '[[概念]]', target: '概念', alias: null, blockId: null },
    ]);

    const marked = fs.markUserEdit.mock.calls.map(call => (call as unknown as [string, string])[1]).sort();
    expect(marked).toEqual(['concepts/概念.md', 'questions/另一个.md', 'questions/新主题.md', '输出/稿.md'].sort());
    expect(localStorage.getItem('pageTabs:questions/新主题.md')).toBe('{"panes":[]}');
    expect(localStorage.getItem('pageTabs:questions/旧主题.md')).toBeNull();
  });

  it('同名链接按索引解析：概念页里指向同名概念的不改', async () => {
    fs.files.set('questions/重名.md', nativeTopic([]));
    fs.files.set('concepts/重名.md', '---\n---\n\n');
    fs.files.set('concepts/引用.md', '---\n---\n\n[[重名]] 与 [[questions/重名.md]]');
    const idx = await index();
    expect(buildNameIndex(idx).get('重名')?.length).toBe(2);

    await renameTopic('/wiki', idx, 'questions/重名.md', '改后');
    expect(fs.files.get('concepts/引用.md')).toBe('---\n---\n\n[[重名]] 与 [[questions/改后.md]]');
  });

  it('引用块出处 src 指着旧主题的一并改到新 rel，别的出处不动', async () => {
    fs.files.set('questions/旧主题.md', nativeTopic([]));
    fs.files.set('输出/稿.md', ':::excerpt{src=questions/旧主题.md block=abc123}\n一段\n:::\n\n:::excerpt{src=concepts/别处.md block=abc123}\n另一段\n:::\n');
    fs.files.set('concepts/别处.md', '一段 ^abc123\n');

    await renameTopic('/wiki', await index(), 'questions/旧主题.md', '新主题');

    expect(fs.files.get('输出/稿.md')).toBe(':::excerpt{src=questions/新主题.md block=abc123}\n一段\n:::\n\n:::excerpt{src=concepts/别处.md block=abc123}\n另一段\n:::\n');
  });

  it('根目录的待办.md 不在索引里，也跟着改；没有待办文件不报错', async () => {
    fs.files.set('questions/旧主题.md', nativeTopic([]));
    fs.files.set('concepts/旧主题.md', '---\n---\n\n');
    fs.files.set('待办.md', '# 待办\n- [ ] 甲 [[旧主题]]\n- [x] 乙 [[questions/旧主题]] ✅ 2026-10-01 #随主题\n手写一行 [[旧主题|别名]] 与 [[别的]]\n');
    useTodoStore.getState().setRoot('/wiki');
    await useTodoStore.getState().reload();

    await renameTopic('/wiki', await index(), 'questions/旧主题.md', '新主题');

    expect(fs.files.get('待办.md')).toBe('# 待办\n- [ ] 甲 [[新主题]]\n- [x] 乙 [[questions/新主题]] ✅ 2026-10-01 #随主题\n手写一行 [[新主题|别名]] 与 [[别的]]\n');
    expect(useTodoStore.getState().items.map(item => item.link)).toEqual(['新主题', 'questions/新主题']);

    fs.files.delete('待办.md');
    await renameTopic('/wiki', await index(), 'questions/新主题.md', '再改');
    expect(fs.files.has('待办.md')).toBe(false);
    expect(fs.files.has('questions/再改.md')).toBe(true);
  });

  it('重名或非法标题抛错，不动盘', async () => {
    fs.files.set('questions/甲.md', nativeTopic([]));
    fs.files.set('questions/乙.md', nativeTopic([]));
    const idx = await index();
    await expect(renameTopic('/wiki', idx, 'questions/甲.md', '乙')).rejects.toThrow('已有同名主题「乙」');
    await expect(renameTopic('/wiki', idx, 'questions/甲.md', 'a/b')).rejects.toThrow(/标题不能包含/);
    expect([...fs.files.keys()].sort()).toEqual(['questions/乙.md', 'questions/甲.md']);
    expect(await renameTopic('/wiki', idx, 'questions/甲.md', '甲')).toBe('questions/甲.md');
  });
});

describe('主题即文件夹：改名挪整个文件夹', () => {
  it('文件夹整体改名，新 rel 是 <新名>/主题.md；全库 [[旧名]] 改成新名，文件夹里的页跟着走', async () => {
    fs.files.set('旧/主题.md', nativeTopic([]));
    fs.files.set('旧/总结.md', '---\ncreated_at: 2026-01-01\n---\n\n见 [[旧]]\n');
    fs.files.set('旧/概念与实体/甲.md', '---\ntype: concept\n---\n\n概念\n');
    fs.files.set('别的/主题.md', nativeTopic([{ raw: '[[旧]]', target: '旧' }]));
    const rel = await renameTopic('/wiki', await index(), '旧/主题.md', '新');
    expect(rel).toBe('新/主题.md');
    expect(fs.files.has('旧/主题.md')).toBe(false);
    expect(fs.files.has('新/概念与实体/甲.md')).toBe(true);
    expect(fs.files.get('新/总结.md')).toContain('见 [[新]]');
    const other = parseNativeTopic(fs.files.get('别的/主题.md')!)!;
    expect(JSON.stringify(other.doc)).toContain('"raw":"[[新]]"');
    // 不会拼出「旧/新.md」
    expect([...fs.files.keys()].some(key => key.endsWith('/新.md'))).toBe(false);
  });

  it('保留名与已有主题名抛错', async () => {
    fs.files.set('旧/主题.md', nativeTopic([]));
    fs.files.set('另一个/主题.md', nativeTopic([]));
    await expect(renameTopic('/wiki', await index(), '旧/主题.md', '待整理')).rejects.toThrow();
    await expect(renameTopic('/wiki', await index(), '旧/主题.md', '另一个')).rejects.toThrow();
    expect(fs.files.has('旧/主题.md')).toBe(true);
  });
});
