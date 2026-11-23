/**
 * manage_files：主题里的文件和文件夹（助手工具改版批 3，方案第七节）。
 *
 * 覆盖：import 的六种结果与去重三种情况（同主题跳过 / 待整理挪过来 / 别的主题放替身，去重由 app 做、这里断言回执）、
 * 库里已有的不导入指去 move / add_alias、to 的主题不存在给候选、new_topic + intro 先建主题、子文件夹不存在指去 mkdir；
 * mkdir；move 的 from（挪完说原位置空没空）与页面不进待整理；rename 资料拒绝、页面报改了几个页面的链接；
 * delete 相近标题不删、精确的删、文件夹不空返回内容、替身不归 delete；add_alias / remove_alias；超过 30 行截断。
 * 用 pathFixture 的小知识库，写入依赖一律打桩。
 */

import { describe, it, expect, vi } from 'vitest';

import { manageFiles } from '../manageFiles.js';
import type { McpPlacedImport, McpToolDeps } from '../types.js';
import { feedItem } from './stubs.js';
import { entriesOf, pathAppDeps } from './pathFixture.js';

type Result = {
  action: string;
  to?: string;
  from?: string;
  from_empty?: boolean;
  created_topic?: boolean;
  results: Array<Record<string, unknown>>;
  results_note?: string;
  summary: string;
  note: string;
  ignored?: string;
};

function writing(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return pathAppDeps({
    createTopic: async name => ({ topicId: null, rel: `${name}/主题.md` }),
    makeWikiFolder: async (dir, name) => `${dir}/${name}`,
    moveWikiEntries: async (entries, target) => entries.map(entry => ({ rel: entry.rel, status: 'moved' as const, to: `${target}/${entry.rel.split('/').pop()}` })),
    renameWikiEntry: async (entry, name) => ({ rel: `${entry.rel.slice(0, entry.rel.lastIndexOf('/'))}/${name}.md`, linkedPages: 2 }),
    deleteWikiEntries: async entries => entries.map(entry => ({ rel: entry.rel, kind: entry.kind, status: 'deleted' as const })),
    addAliases: async (ids, dir) => ids.map(id => ({ target: id, status: 'created' as const, rel: `${dir}/${id} 引用.md` })),
    removeAliases: async rels => rels.map(rel => ({ target: rel, status: 'removed' as const })),
    importInto: async sources => sources.map(source => ({ source: source.value, status: 'imported' as const, title: 'T', bookId: 'bnew000001', rel: 'x' })),
    ...patch,
  });
}

const run = (args: Record<string, unknown>, d: McpToolDeps) => manageFiles(args, d) as Promise<Result>;

describe('manage_files · 入口', () => {
  it('action 缺失或写错时列出七个动作', async () => {
    await expect(manageFiles({}, writing())).rejects.toThrow(/import[\s\S]*mkdir[\s\S]*move[\s\S]*rename[\s\S]*delete[\s\S]*add_alias[\s\S]*remove_alias/);
  });

  it('写入依赖缺席（无头侧误接）如实报要 app', async () => {
    await expect(manageFiles({ action: 'mkdir', path: '大模型评测/新' }, pathAppDeps())).rejects.toThrow(/Reading app/);
  });

  it('用不上的参数照常忽略并说一句', async () => {
    const result = await run({ action: 'mkdir', path: '大模型评测/新', items: ['x'] }, writing()) as Result;
    expect(result.ignored).toMatch(/items/);
  });
});

describe('manage_files · import', () => {
  const outcomes: McpPlacedImport[] = [
    { source: 'https://a.test/1', status: 'imported', title: '新文章', bookId: 'bnew000001', rel: '大模型评测/论文/新文章.md' },
    { source: 'https://a.test/2', status: 'skipped', title: '评测方法综述', bookId: 'bk0002bbbb', rel: '大模型评测/评测方法综述.md', existingTopic: '大模型评测' },
    { source: 'https://a.test/3', status: 'aliased', title: '旅行照片', bookId: 'bk0004dddd', rel: '大模型评测/论文/旅行照片 引用.md', existingTopic: 'Transformer' },
    { source: 'https://a.test/4', status: 'imported', title: '待整理的那篇', bookId: 'bk0005eeee', rel: '大模型评测/论文/待整理的那篇.md', movedFromInbox: true },
    { source: 'https://a.test/5', status: 'transcribing', title: '播客', bookId: 'bpod000001' },
    { source: 'https://a.test/6', status: 'background', title: '大书' },
    { source: 'https://a.test/7', status: 'failed', title: '坏链接', reason: '解析失败' },
  ];

  it('六种结果与去重三种情况逐行报出，交给 app 的是来源与目标文件夹', async () => {
    const importInto = vi.fn(async () => outcomes);
    const items = outcomes.map(item => item.source);
    const result = await run({ action: 'import', items, to: '大模型评测/论文' }, writing({ importInto }));
    expect(importInto).toHaveBeenCalledWith(items.map(value => ({ kind: 'url', value })), '大模型评测/论文');
    expect(result.to).toBe('大模型评测/论文');
    expect(result.results.map(row => row.status)).toEqual([
      '已导入', '已跳过（同主题已有）', '已放替身（别的主题已有）', '已导入', '转写中', '后台处理中', '失败',
    ]);
    expect(result.results[0]).toMatchObject({ path: '大模型评测/论文/新文章.md', book_id: 'b_bnew00' });
    expect(result.results[2].reason).toMatch(/存放在「Transformer」[\s\S]*替身/);
    expect(result.results[3].reason).toMatch(/原在「待整理」/);
    expect(result.results[4].reason).toMatch(/别原地等/);
    expect(result.results[6].reason).toBe('解析失败');
    expect(result.summary).toBe('7 项里成功 6 项、失败 1 项。');
  });

  it('本机文件夹展开的多行都归到那一条输入；订阅条目短 ID 换成完整 id 交给 app', async () => {
    const importInto = vi.fn(async () => [
      { source: '/Users/me/照片', file: '/Users/me/照片/1.jpg', status: 'imported' as const, title: '1', rel: '大模型评测/照片/1.jpg' },
      { source: '/Users/me/照片', file: '/Users/me/照片/2.jpg', status: 'imported' as const, title: '2', rel: '大模型评测/照片/2.jpg' },
      { source: 'f00dbeef1234', status: 'imported' as const, title: '订阅一篇' },
    ]);
    const result = await run({ action: 'import', items: ['/Users/me/照片', 'f00d'], to: '大模型评测' }, writing({
      importInto,
      findFeedItemsByIdPrefix: async prefix => (prefix === 'f00d' ? [feedItem({ id: 'f00dbeef1234', title: '订阅一篇' })] : []),
    }));
    expect(importInto).toHaveBeenCalledWith([{ kind: 'file', value: '/Users/me/照片' }, { kind: 'feed', value: 'f00dbeef1234' }], '大模型评测');
    expect(result.results.map(row => row.input)).toEqual(['/Users/me/照片/1.jpg', '/Users/me/照片/2.jpg', 'f00d']);
  });

  it('库里已有的资料不导入，指去 move / add_alias；rsshub 指去 manage_feeds；其余照常导', async () => {
    const importInto = vi.fn(async () => [{ source: 'https://a.test/1', status: 'imported' as const, title: '新' }]);
    const result = await run({ action: 'import', items: ['b_bk0001', 'rsshub://x/y', 'https://a.test/1'], to: '待整理' }, writing({ importInto }));
    expect(importInto).toHaveBeenCalledWith([{ kind: 'url', value: 'https://a.test/1' }], '待整理');
    expect(result.results[0]).toMatchObject({ status: '失败' });
    expect(result.results[0].reason).toMatch(/已经在库里[\s\S]*move[\s\S]*add_alias/);
    expect(result.results[1].reason).toMatch(/manage_feeds/);
    expect(result.summary).toBe('3 项里成功 1 项、失败 2 项。');
  });

  it('to 的主题不存在：不自动建，给候选，什么都不动', async () => {
    const importInto = vi.fn();
    await expect(run({ action: 'import', items: ['https://a.test/1'], to: '大模型评估' }, writing({ importInto })))
      .rejects.toThrow(/大模型评测[\s\S]*new_topic: true 和 intro/);
    expect(importInto).not.toHaveBeenCalled();
  });

  it('to 只是包含了一个已有主题的名字（「大模型评测笔记」含「大模型评测」）：不替用户换成那个主题，当候选问', async () => {
    const importInto = vi.fn();
    await expect(run({ action: 'import', items: ['https://a.test/1'], to: '大模型评测笔记' }, writing({ importInto })))
      .rejects.toThrow(/大模型评测[\s\S]*先问用户是不是其中之一/);
    expect(importInto).not.toHaveBeenCalled();
  });

  it('app 的主题清单里还没有、但 wiki 根下真有这个文件夹（刚改名、刚建）：就导进它', async () => {
    const importInto = vi.fn(async () => [{ source: 'https://a.test/1', status: 'imported' as const, title: '新' }]);
    const base = writing({ importInto });
    const list = base.listWikiEntries!;
    const deps = { ...base, listWikiEntries: async (dir: string, recursive: boolean) => (
      dir === '' ? [...await list(dir, recursive), { rel: '大模型评测笔记', name: '大模型评测笔记', isDir: true } as never] : list(dir, recursive)
    ) };
    const result = await run({ action: 'import', items: ['https://a.test/1'], to: '大模型评测笔记' }, deps);
    expect(importInto).toHaveBeenCalledWith(expect.anything(), '大模型评测笔记');
    expect(result.to).toBe('大模型评测笔记');
  });

  it('new_topic + intro：先建主题再导进去；缺 intro 不建', async () => {
    const createTopic = vi.fn(async (name: string) => ({ topicId: null, rel: `${name}/主题.md` }));
    await expect(run({ action: 'import', items: ['https://a.test/1'], to: '量子计算', new_topic: true }, writing({ createTopic })))
      .rejects.toThrow(/要传 intro/);
    expect(createTopic).not.toHaveBeenCalled();
    const importInto = vi.fn(async () => [{ source: 'https://a.test/1', status: 'imported' as const, title: '新' }]);
    const result = await run({ action: 'import', items: ['https://a.test/1'], to: '量子计算', new_topic: true, intro: '研究量子计算。' }, writing({ createTopic, importInto }));
    expect(createTopic).toHaveBeenCalledWith('量子计算', '未解答', '研究量子计算。');
    expect(importInto).toHaveBeenCalledWith(expect.anything(), '量子计算');
    expect(result.created_topic).toBe(true);
  });

  it('new_topic 但已有名字几乎一样的主题：不建，指去那个主题', async () => {
    const createTopic = vi.fn(async (name: string) => ({ topicId: null, rel: `${name}/主题.md` }));
    const importInto = vi.fn();
    await expect(run({ action: 'import', items: ['https://a.test/1'], to: '大模型 评测', new_topic: true, intro: '研究评测。' }, writing({ createTopic, importInto })))
      .rejects.toThrow(/已有名字相近的主题「大模型评测」/);
    expect(createTopic).not.toHaveBeenCalled();
    expect(importInto).not.toHaveBeenCalled();
  });

  it('digest：速递原样存成主题里的一页，页头去掉、角标不动；新主题一起建', async () => {
    const digestText = '---\nkind: digest\ndate: 2026-11-09\n---\n昨天最硬的消息 [[feed:42d8b769-a352-42a6-810f-6912aba9c606]]。\n\n## 其余\n\n- 另一条 [[某页面]]\n';
    const createTopic = vi.fn(async (name: string) => ({ topicId: null, rel: `${name}/主题.md` }));
    const createWikiPage = vi.fn(async (input: { title?: string; topic?: string }) => ({ rel: `${input.topic}/${input.title}.md`, title: input.title ?? '' }));
    const importInto = vi.fn();
    const result = await run(
      { action: 'import', digest: '2026-11-09', to: 'AI 研究进展', new_topic: true, intro: '跟踪 AI 研究进展。' },
      writing({ createTopic, createWikiPage, importInto, readDigest: async date => (date === '2026-11-09' ? digestText : null) }),
    );
    expect(createTopic).toHaveBeenCalledWith('AI 研究进展', '未解答', '跟踪 AI 研究进展。');
    expect(importInto).not.toHaveBeenCalled();
    const input = createWikiPage.mock.calls[0][0] as { kind: string; title: string; topic: string; body: string };
    expect(input).toMatchObject({ kind: 'output', title: '2026-11-09 速递', topic: 'AI 研究进展' });
    expect(input.body).toBe('> 存自 2026-11-09 的订阅速递。\n\n昨天最硬的消息 [[feed:42d8b769-a352-42a6-810f-6912aba9c606]]。\n\n## 其余\n\n- 另一条 [[某页面]]\n');
    expect(result.results[0]).toMatchObject({ status: '已导入', path: 'AI 研究进展/2026-11-09 速递.md' });
  });

  it('digest：没有这天的速递、放待整理、日期写错，都记成失败行', async () => {
    const createWikiPage = vi.fn();
    const deps = writing({ createWikiPage, readDigest: async () => null });
    const missing = await run({ action: 'import', digest: '2026-11-08', to: '大模型评测' }, deps);
    expect(missing.results[0].reason).toMatch(/2026-11-08 没有速递/);
    const inbox = await run({ action: 'import', digest: '2026-11-08', to: '待整理' }, deps);
    expect(inbox.results[0].reason).toMatch(/要存进主题/);
    const bad = await run({ action: 'import', digest: '11月9日', to: '大模型评测' }, deps);
    expect(bad.results[0].reason).toMatch(/YYYY-MM-DD 或 latest/);
    expect(createWikiPage).not.toHaveBeenCalled();
  });

  it('to 是主题里不存在的子文件夹：拒绝，提示先 mkdir', async () => {
    await expect(run({ action: 'import', items: ['https://a.test/1'], to: '大模型评测/新文件夹' }, writing()))
      .rejects.toThrow(/「大模型评测\/新文件夹」不存在[\s\S]*mkdir/);
  });
});

describe('manage_files · mkdir', () => {
  it('在主题里建文件夹；一层的是主题名，指去 manage_topics', async () => {
    const makeWikiFolder = vi.fn(async (dir: string, name: string) => `${dir}/${name}`);
    const result = await manageFiles({ action: 'mkdir', path: '大模型评测/笔记' }, writing({ makeWikiFolder })) as { path: string; note: string };
    expect(makeWikiFolder).toHaveBeenCalledWith('大模型评测', '笔记');
    expect(result.path).toBe('大模型评测/笔记');
    await expect(manageFiles({ action: 'mkdir', path: '新主题' }, writing())).rejects.toThrow(/manage_topics 的 create/);
  });
});

describe('manage_files · move', () => {
  it('挪一个 PDF 到别的主题：交给 app 的是资料那一项', async () => {
    const moveWikiEntries = vi.fn(async () => [{ rel: '大模型评测/论文/Attention.pdf', status: 'moved' as const, to: 'Transformer/Attention 2.pdf' }]);
    const result = await run({ action: 'move', items: ['大模型评测/论文/Attention.pdf'], to: 'Transformer' }, writing({ moveWikiEntries }));
    expect(moveWikiEntries).toHaveBeenCalledWith([{ kind: 'book', rel: '大模型评测/论文/Attention.pdf', bookId: 'bk0001aaaa' }], 'Transformer');
    expect(result.results[0]).toMatchObject({ status: '已移动', to: 'Transformer/Attention 2.pdf', book_id: 'b_bk0001' });
  });

  it('页面不能进待整理：那一行失败，其余照挪', async () => {
    const moveWikiEntries = vi.fn(async (entries: Array<{ rel: string }>) => entries.map(entry => ({ rel: entry.rel, status: 'moved' as const, to: `待整理/${entry.rel}` })));
    const result = await run({ action: 'move', items: ['大模型评测/评测方法对比', 'b_bk0003'], to: '待整理' }, writing({ moveWikiEntries }));
    expect(moveWikiEntries).toHaveBeenCalledWith([expect.objectContaining({ kind: 'book', bookId: 'bk0003cccc' })], '待整理');
    expect(result.results.find(row => row.status === '失败')?.reason).toMatch(/页面一定在某个主题里/);
  });

  it('整个主题不能当一项挪，指去 from', async () => {
    const result = await run({ action: 'move', items: ['Transformer'], to: '大模型评测' }, writing());
    expect(result.results[0].reason).toMatch(/from="Transformer"/);
  });

  it('from：把位置里的全部文件挪走（主题文件跳过、跟着资料的摘录不单列），挪完说空没空', async () => {
    const moveWikiEntries = vi.fn(async (entries: Array<{ rel: string }>) => entries.map(entry => ({ rel: entry.rel, status: 'moved' as const })));
    const result = await run({ action: 'move', from: '大模型评测/论文', to: 'Transformer' }, writing({ moveWikiEntries }));
    expect(moveWikiEntries.mock.calls[0][0]).toEqual([
      { kind: 'book', rel: '大模型评测/论文/Attention.pdf', bookId: 'bk0001aaaa' },
      { kind: 'page', rel: '大模型评测/论文/读后感.md' },
    ]);
    expect(result.from).toBe('大模型评测/论文');
    // 桩没真挪：原位置还剩东西
    expect(result.from_empty).toBe(false);
    expect(result.note).toMatch(/还剩/);

    const emptied = await run({ action: 'move', from: '待整理', to: '大模型评测' }, writing({
      moveWikiEntries,
      listWikiEntries: async (dir, recursive) => (dir === '待整理' && moveWikiEntries.mock.calls.length > 1 ? [] : entriesOf([['待整理/待整理的那篇.md', 7], ['大模型评测/主题.md', 1]])(dir, recursive)),
    }));
    expect(emptied.from_empty).toBe(true);
    expect(emptied.note).toMatch(/「待整理」现在空了/);
  });

  it('from 与 to 同一个位置：整批拒绝', async () => {
    const moveWikiEntries = vi.fn();
    await expect(run({ action: 'move', from: '大模型评测', to: '大模型评测' }, writing({ moveWikiEntries }))).rejects.toThrow(/同一个位置/);
    expect(moveWikiEntries).not.toHaveBeenCalled();
  });
});

describe('manage_files · rename', () => {
  it('页面改名报出改了几个页面的链接；资料拒绝改名', async () => {
    const renameWikiEntry = vi.fn(async () => ({ rel: '大模型评测/评测方法总览.md', linkedPages: 3 }));
    const result = await manageFiles({ action: 'rename', path: '大模型评测/评测方法对比', new_name: '评测方法总览.md' }, writing({ renameWikiEntry })) as Record<string, unknown>;
    expect(renameWikiEntry).toHaveBeenCalledWith({ kind: 'page', rel: '大模型评测/评测方法对比.md' }, '评测方法总览');
    expect(result).toMatchObject({ path: '大模型评测/评测方法总览.md', linked_pages_updated: 3 });
    expect(result.note).toMatch(/3 个页面里指向它的链接跟着改了/);
    await expect(manageFiles({ action: 'rename', path: '大模型评测/论文/Attention.pdf', new_name: 'X' }, writing({ renameWikiEntry })))
      .rejects.toThrow(/资料暂不支持改名/);
    await expect(manageFiles({ action: 'rename', path: '大模型评测', new_name: 'X' }, writing({ renameWikiEntry })))
      .rejects.toThrow(/manage_topics/);
  });
});

describe('manage_files · delete', () => {
  it('资料只认完整标题、短 ID 或路径：相近的不删、给候选；替身不归 delete', async () => {
    const deleteWikiEntries = vi.fn(async (entries: Array<{ rel: string; kind: 'book' | 'page' | 'folder' | 'alias' }>) =>
      entries.map(entry => ({ rel: entry.rel, kind: entry.kind, status: 'deleted' as const })));
    const result = await run({ action: 'delete', items: ['架构', '架构图', '大模型评测/旅行照片 引用.md'] }, writing({ deleteWikiEntries }));
    expect(deleteWikiEntries).toHaveBeenCalledWith([{ kind: 'book', rel: '大模型评测/图/架构图.png', bookId: 'bk0003cccc' }], { withContents: false });
    expect(result.results.map(row => row.status)).toEqual(['失败', '失败', '已删除']);
    expect(result.results[0].reason).toMatch(/没有标题正好是「架构」[\s\S]*不按相近的删/);
    expect(result.results[1].reason).toMatch(/remove_alias/);
  });

  it('删页面列出链到它的页面；交给别的主题的资料说清去了哪', async () => {
    const deleteWikiEntries = vi.fn(async () => [
      { rel: '大模型评测/评测方法对比.md', kind: 'page' as const, status: 'deleted' as const, danglingFrom: ['大模型评测/论文/读后感.md'] },
      { rel: 'Transformer/旅行.jpg', kind: 'book' as const, status: 'handed_over' as const, movedTo: '大模型评测' },
    ]);
    const result = await run({ action: 'delete', items: ['大模型评测/评测方法对比', 'b_bk0004'] }, writing({ deleteWikiEntries }));
    expect(result.results[0]).toMatchObject({ status: '已删除', linked_from: ['读后感'] });
    expect(result.results[1]).toMatchObject({ status: '已交给别的主题', moved_to: '大模型评测' });
    expect(result.note).toMatch(/悬空/);
  });

  it('文件夹不空：不删，返回里面有什么并说要先问用户；with_contents 原样交给 app', async () => {
    const deleteWikiEntries = vi.fn(async () => [{
      rel: '大模型评测/论文', kind: 'folder' as const, status: 'not_empty' as const,
      contents: [{ name: 'Attention.pdf', kind: 'book' as const }, { name: '读后感.md', kind: 'page' as const }],
    }]);
    const result = await run({ action: 'delete', items: ['大模型评测/论文'] }, writing({ deleteWikiEntries }));
    expect(result.results[0]).toMatchObject({ status: '不空，没删', contents: ['Attention.pdf（资料）', '读后感.md（页面）'] });
    expect(result.results[0].reason).toMatch(/with_contents: true/);
    expect(result.summary).toBe('1 项里成功 0 项、失败 1 项。');
    await run({ action: 'delete', items: ['大模型评测/论文'], with_contents: true }, writing({ deleteWikiEntries }));
    expect(deleteWikiEntries).toHaveBeenLastCalledWith([{ kind: 'folder', rel: '大模型评测/论文' }], { withContents: true });
  });

  it('主题本身不归它删，指去 manage_topics', async () => {
    const result = await run({ action: 'delete', items: ['Transformer'] }, writing());
    expect(result.results[0].reason).toMatch(/manage_topics/);
  });

  it('超过 30 行：只列前 30 行与全部失败行，计数照算全部', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ rel: i === 0 ? '大模型评测/评测方法对比.md' : `大模型评测/页${i}.md`, kind: 'page' as const, status: (i === 35 ? 'failed' : 'deleted') as 'failed' | 'deleted' }));
    const result = await run({ action: 'delete', items: ['大模型评测/评测方法对比'] }, writing({ deleteWikiEntries: async () => many }));
    expect(result.results).toHaveLength(31);
    expect(result.results_note).toMatch(/共 40 项/);
    expect(result.summary).toBe('40 项里成功 39 项、失败 1 项。');
  });
});

describe('manage_files · 替身', () => {
  it('add_alias：资料放进主题里的位置；资料本身就在这个主题的拒绝；不能放进待整理', async () => {
    const addAliases = vi.fn(async (ids: string[], dir: string) => ids.map(id => ({ target: id, status: 'created' as const, rel: `${dir}/x 引用.md` })));
    const result = await run({ action: 'add_alias', items: ['b_bk0007', '架构图'], to: 'Transformer' }, writing({ addAliases }));
    expect(addAliases).toHaveBeenCalledWith(['bk0003cccc'], 'Transformer');
    expect(result.results.map(row => row.status)).toEqual(['失败', '已放替身']);
    expect(result.results[0].reason).toMatch(/本身就存放在「Transformer」/);
    expect(result.note).toMatch(/不改页面正文[\s\S]*edit_page/);
    await expect(run({ action: 'add_alias', items: ['b_bk0001'], to: '待整理' }, writing())).rejects.toThrow(/只放在主题里/);
  });

  it('remove_alias：按替身路径删；传资料时只有一个替身就删那一个', async () => {
    const removeAliases = vi.fn(async (rels: string[]) => rels.map(rel => ({ target: rel, status: 'removed' as const })));
    const result = await run({ action: 'remove_alias', items: ['b_bk0004', '大模型评测/评测方法对比'] }, writing({ removeAliases }));
    expect(removeAliases).toHaveBeenCalledWith(['大模型评测/旅行照片 引用.md']);
    expect(result.results.map(row => row.status)).toEqual(['失败', '已删除']);
    expect(result.results[0].reason).toMatch(/不是替身/);
  });
});

describe('manage_files · 英文界面', () => {
  it('结果状态与 summary 是英文', async () => {
    const result = await run({ action: 'move', items: ['b_bk0003'], to: 'Transformer' }, writing({ uiLanguage: async () => 'en' }));
    expect(result.results[0].status).toBe('moved');
    expect(result.summary).toBe('Of 1: 1 succeeded, 0 failed.');
  });
});
