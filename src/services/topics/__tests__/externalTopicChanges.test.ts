/**
 * externalTopicChanges.test.ts — 外部（助手的 bash / 访达）改名、删除、新建主题之后的收尾：
 * 页面改名改 `[[旧名]]`（只推指纹不记人工编辑）、只挪位置不改名字链接、主题改名改待办 / 主题介绍 / DB 名、
 * 主题删掉删主题介绍那一行 / DB 行 / 固定、新文件夹建主题页（状态取主题介绍那一行）并补行补 DB。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { __resetWikiLayoutV2Cache, setWikiLayoutV2Cached } from '@/services/wiki/wikiLayoutFlag';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { __resetTodoStore } from '@/stores/todoStore';
import { TOPIC_INTRO_REL } from '../topicIntro';
import {
  adoptExternalTopic,
  finishExternalTopicRemoval,
  finishExternalTopicRename,
  rewriteExternalMoveRefs,
} from '../externalTopicChanges';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  markUserEdit: vi.fn(async () => {}),
  noteAppRewrite: vi.fn(async () => {}),
  topics: [] as Array<{ id: string; name: string; source: 'user' }>,
  renameRow: vi.fn(async () => {}),
  deleteRow: vi.fn(async () => {}),
  createRow: vi.fn(async (name: string) => ({ id: `t-${name}`, name, source: 'user' as const })),
}));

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
  ensureDir: vi.fn(async () => {}),
  seedWiki: vi.fn(async () => {}),
  commitWiki: vi.fn(async () => {}),
}));
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit: fs.markUserEdit,
  noteAppRewrite: fs.noteAppRewrite,
}));
vi.mock('@/services/bookService', () => ({
  getAllTopics: async () => fs.topics,
  renameTopic: fs.renameRow,
  deleteTopic: fs.deleteRow,
  createTopic: fs.createRow,
}));

const nativeTopic = (status = '未解答', links: Array<{ raw: string; target: string }> = []) => serializeNativeTopic({
  format: 'reading-topic', version: 1, head: `---\nstatus: ${status}\n---\n\n`,
  doc: { type: 'doc', content: [{ type: 'paragraph', content: links.map(attrs => ({ type: 'wikiLink', attrs: { alias: null, blockId: null, ...attrs } })) }] },
});

const index = () => buildWikiIndex({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async rel => fs.files.get(rel)!,
});

/** 盘上已经被外面挪好了：from 开头的都换到 to */
function moveOnDisk(from: string, to: string): void {
  for (const rel of [...fs.files.keys()]) {
    if (rel === from || rel.startsWith(`${from}/`)) {
      fs.files.set(`${to}${rel.slice(from.length)}`, fs.files.get(rel)!);
      fs.files.delete(rel);
    }
  }
}

beforeEach(() => {
  fs.files.clear();
  fs.topics = [];
  vi.clearAllMocks();
  localStorage.clear();
  __resetTodoStore();
  __resetWikiLayoutV2Cache();
  setWikiLayoutV2Cached('/w', true);
});

describe('rewriteExternalMoveRefs', () => {
  it('页面改名：别的页里的 [[旧名]] 改成新名，只推指纹不记人工编辑；不相干的链接不动', async () => {
    fs.files.set('AI/主题.md', nativeTopic('未解答', [{ raw: '[[旧笔记]]', target: '旧笔记' }]));
    fs.files.set('AI/旧笔记.md', '正文\n');
    fs.files.set('AI/读后感.md', '见 [[旧笔记|那篇]] 与 [[别的]]\n');
    fs.files.set('AI/别的.md', '别的\n');
    const before = await index();
    moveOnDisk('AI/旧笔记.md', 'AI/新笔记.md');

    const moves = [{ from: 'AI/旧笔记.md', to: 'AI/新笔记.md' }];
    const rels = await rewriteExternalMoveRefs('/w', before, moves, moves);
    expect(rels.sort()).toEqual(['AI/主题.md', 'AI/读后感.md']);
    expect(fs.files.get('AI/读后感.md')).toBe('见 [[新笔记|那篇]] 与 [[别的]]\n');
    expect(JSON.stringify(parseNativeTopic(fs.files.get('AI/主题.md')!)!.doc)).toContain('"raw":"[[新笔记]]"');
    expect(fs.markUserEdit).not.toHaveBeenCalled();
    expect(fs.noteAppRewrite).toHaveBeenCalled();
  });

  it('只挪位置、名字没变：[[名字]] 不改，带目录的路径引用照 relocate 改', async () => {
    fs.files.set('AI/主题.md', nativeTopic());
    fs.files.set('写作/主题.md', nativeTopic());
    fs.files.set('AI/笔记.md', '正文\n');
    fs.files.set('AI/读后感.md', '见 [[笔记]] 与 [[AI/笔记]]\n');
    const before = await index();
    moveOnDisk('AI/笔记.md', '写作/笔记.md');

    const rels = await rewriteExternalMoveRefs('/w', before, [{ from: 'AI/笔记.md', to: '写作/笔记.md' }], []);
    expect(rels).toEqual(['AI/读后感.md']);
    expect(fs.files.get('AI/读后感.md')).toBe('见 [[笔记]] 与 [[写作/笔记]]\n');
  });

  it('主题文件夹改名：全库 [[旧主题]] 改成新名，引用方在被挪的文件夹里的读写落在新位置', async () => {
    fs.files.set('旧/主题.md', nativeTopic());
    fs.files.set('旧/总结.md', '见 [[旧]]\n');
    fs.files.set('别的/主题.md', nativeTopic('未解答', [{ raw: '[[旧]]', target: '旧' }]));
    const before = await index();
    moveOnDisk('旧', '新');

    const rels = await rewriteExternalMoveRefs('/w', before, [{ from: '旧', to: '新' }], [{ from: '旧/主题.md', to: '新/主题.md' }]);
    expect(rels.sort()).toEqual(['别的/主题.md', '新/总结.md']);
    expect(fs.files.get('新/总结.md')).toBe('见 [[新]]\n');
    expect(fs.files.has('旧/总结.md')).toBe(false);
  });
});

describe('finishExternalTopicRename', () => {
  it('待办与主题介绍那一行（状态括号与简介原样）跟着改，DB 行改名', async () => {
    fs.files.set('旧/主题.md', nativeTopic());
    fs.files.set('待办.md', '- [ ] 读完 [[旧]]\n');
    fs.files.set(TOPIC_INTRO_REL, '- [[旧]]（研究中）：简介\n');
    fs.topics = [{ id: 't1', name: '旧', source: 'user' }];
    const before = await index();
    moveOnDisk('旧', '新');

    await finishExternalTopicRename('/w', before, { from: '旧/主题.md', to: '新/主题.md' });
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('- [[新]]（研究中）：简介\n');
    expect(fs.files.get('待办.md')).toContain('[[新]]');
    expect(fs.renameRow).toHaveBeenCalledWith('t1', '新');
  });
});

describe('finishExternalTopicRemoval', () => {
  it('删主题介绍那一行、DB 行、固定顺序', async () => {
    fs.files.set(TOPIC_INTRO_REL, '- [[写作]]（待研究）：一\n- [[AI]]：二\n');
    fs.topics = [{ id: 't2', name: '写作', source: 'user' }];
    const removeRel = vi.spyOn(useTopicPinsStore.getState(), 'removeRel');

    await finishExternalTopicRemoval('/w', '写作');
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('- [[AI]]：二\n');
    expect(fs.deleteRow).toHaveBeenCalledWith('t2');
    expect(removeRel).toHaveBeenCalledWith('/w', '写作/主题.md');
  });
});

describe('adoptExternalTopic', () => {
  it('没有主题页：建一个，状态取主题介绍那一行；DB 没有这个名字就补', async () => {
    fs.files.set(TOPIC_INTRO_REL, '- [[新主题]]（研究中）：助手先写好的简介\n');
    await adoptExternalTopic('/w', '新主题', false);
    expect(parsePage(fs.files.get('新主题/主题.md')!).meta.status).toBe('部分回答');
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('- [[新主题]]（研究中）：助手先写好的简介\n');
    expect(fs.createRow).toHaveBeenCalledWith('新主题');
  });

  it('主题介绍里没有这一行：待研究，补一行（简介空着）；DB 已有同名行不重复补', async () => {
    fs.files.set(TOPIC_INTRO_REL, '# 主题介绍\n');
    fs.topics = [{ id: 't3', name: '新主题', source: 'user' }];
    await adoptExternalTopic('/w', '新主题', false);
    expect(parsePage(fs.files.get('新主题/主题.md')!).meta.status).toBe('未解答');
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('# 主题介绍\n\n- [[新主题]]（待研究）：\n');
    expect(fs.createRow).not.toHaveBeenCalled();
  });

  it('已经带着主题页：不动主题页，主题介绍补一行（状态是主题页的）', async () => {
    const page = nativeTopic('已回答');
    fs.files.set('带页/主题.md', page);
    await adoptExternalTopic('/w', '带页', true);
    expect(fs.files.get('带页/主题.md')).toBe(page);
    expect(fs.files.get(TOPIC_INTRO_REL)).toMatch(/- \[\[带页\]\]（阶段完成）：\n$/);
  });
});
