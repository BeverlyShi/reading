/**
 * browse_topics：主题 tab 的四档（总览 / 主题详情 / 搜索 / 读正文）。
 *
 * 覆盖：不传参按状态分组（含 status 只看一组）、传 topic 给两层结构（「也见于」「尚无页面」
 * 「总结页 ✗」都要明写）、topic=未归类只有资料清单、传 query 搜（多词 AND、引号整句、kind
 * 分组、原文片段的偏移与第 4 档读正文同一把尺子、截断尾行、零命中、query 太短）、传 book /
 * page 读正文（分页、页头与五个关系、块 id 两档、主题文件被拒），以及互斥参数、模糊匹配候选、
 * app 没开时那几档各自的降级文案。
 */

import { describe, it, expect } from 'vitest';

import { browseTopics } from '../browseTopics.js';
import { McpToolError } from '../types.js';
import { book, deps, topic, wikiPage } from './stubs.js';

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 8, 21, 10, 0, 0).getTime();

const books = [
  book({ id: 'bk0001aaaa', title: 'Writing effective tools for agents', format: 'article', topicId: 't1' }),
  book({ id: 'bk0002bbbb', title: 'Building effective agents', format: 'article', topicId: 't1' }),
  book({ id: 'bk0003cccc', title: '某播客', format: 'transcript', transcriptReady: false, topicId: 't1' }),
  book({ id: 'bk0004dddd', title: '没人管的那篇', format: 'article', topicId: null }),
];

/** 旧分组表：只有 app 没开时才当主题用；「旧分组·读书笔记」没有主题文件，app 在跑时它不是主题 */
const topics = [
  topic({ id: 't1', name: 'Harness', summary: '关于 harness 的研究' }),
  topic({ id: 't2', name: '投资', summary: '价值投资怎么做' }),
  topic({ id: 't3', name: '模型评测', summary: '评测怎么做' }),
  topic({ id: 't4', name: '旧分组·读书笔记', summary: '合并前留下的分组' }),
];

const pages = [
  // 主题的资料是 app 侧算好的 materialBookIds（页头 book_ids 并上正文 [[book:]] 引用）：
  // 「某播客」只在正文里被引用、页头没写，照样算在这个主题下
  wikiPage({
    rel: 'questions/Harness.md',
    type: 'question',
    status: '部分回答',
    updatedAt: NOW - HOUR,
    bookIds: ['bk0001aaaa', 'bk0002bbbb'],
    materialBookIds: ['bk0001aaaa', 'bk0002bbbb', 'bk0003cccc'],
  }),
  wikiPage({ rel: 'questions/投资.md', type: 'question', status: '未解答' }),
  // 一份资料可以同时属于多个主题：Building effective agents 两边都算
  wikiPage({
    rel: 'questions/模型评测.md',
    type: 'question',
    status: '已回答',
    materialBookIds: ['bk0002bbbb'],
  }),
  // 用户在 app 里新建的主题只落文件、不写旧分组表，照样是主题
  wikiPage({ rel: 'questions/自建主题.md', type: 'question', status: '未解答' }),
  wikiPage({ rel: 'sources/工具即提示词.md', type: 'source', bookId: 'bk0001aaaa' }),
  wikiPage({ rel: 'concepts/工具描述即提示词.md', type: 'concept', bookIds: ['bk0001aaaa'] }),
  // 一张概念页来自两份原文：两边都要列，并标「也见于」
  wikiPage({ rel: 'concepts/增强型 LLM.md', type: 'concept', bookIds: ['bk0002bbbb', 'bk0001aaaa'] }),
  wikiPage({ rel: 'entities/Anthropic.md', type: 'entity', bookIds: ['bk0001aaaa'] }),
  wikiPage({ rel: 'excerpts/摘录一.md', type: 'excerpt', bookId: 'bk0001aaaa' }),
  wikiPage({
    rel: '输出/harness 设计原则草稿.md',
    type: 'output',
    relations: { parent: ['Harness'], children: [], related: ['Anthropic'], dependsOn: [], conflictsWith: [] },
    updatedAt: NOW,
  }),
  // 页头没写归属、只在正文里链到两个主题：归属同样由 app 侧解析成 topicNames
  wikiPage({ rel: '输出/跨主题的评测笔记.md', type: 'output', topicNames: ['Harness', '模型评测'] }),
];

/** 页面正文：页头 + 正文，正文里带段尾块 id（读页面的两档要分得出来） */
const bodies: Record<string, string> = {
  'sources/工具即提示词.md':
    '---\nbook_id: bk0001aaaa\nstatus: 未解答\n---\n\n工具的描述就是提示词，写给模型看。 ^a1b2c3\n\n第二段讲响应格式。',
  'concepts/工具描述即提示词.md': '---\nbook_ids:\n  - bk0001aaaa\n---\n\n工具描述即提示词，这是最重要的一条。',
  'concepts/增强型 LLM.md': '---\n---\n\n增强型 LLM 指的是挂了检索与工具的模型。',
  'entities/Anthropic.md': '---\n---\n\nAnthropic 是一家 AI 公司。',
  'excerpts/摘录一.md': '---\n---\n\n摘录的原话。',
  '输出/harness 设计原则草稿.md': '---\nrelations:\n  parent:\n    - Harness\n---\n\n# 标题\n\n设计原则草稿的第一段。 ^ffff99',
  '输出/跨主题的评测笔记.md': '---\n---\n\n同时链到 [[Harness]] 与 [[模型评测]] 的一篇笔记。',
  'questions/Harness.md': '---\nstatus: 部分回答\n---\n',
};

/** 资料正文：第 4 档读的与第 3 档搜的都是它（偏移必须对得上） */
const rawText: Record<string, string> = {
  bk0001aaaa: '这一篇讲工具的写法。响应格式分两档，精简与详细。工具描述即提示词。',
  bk0002bbbb: '增强型 LLM 是基础，工具与检索都挂在上面。',
  bk0004dddd: '一篇没人管的文章，讲投资。',
};

function appDeps(patch: Record<string, unknown> = {}) {
  return deps({
    listBooks: async () => books,
    listTopics: async () => topics,
    getBookRawText: async id => rawText[id] ?? '',
    listWikiPages: async () => pages,
    readWikiPage: async rel => bodies[rel] ?? '---\n---\n\n空页。',
    ...patch,
  });
}

/** app 没开：wiki 那一侧整个缺席，只剩 books / topics 两张表 */
const offlineDeps = deps({
  listBooks: async () => books,
  listTopics: async () => topics,
  getBookRawText: async id => rawText[id] ?? '',
});

type Group = { status: string; count: number; topics: Array<Record<string, unknown>> };

describe('browse_topics · 第 1 档（不传参）', () => {
  it('主题按状态分组，研究中排最前，每个主题带资料数与页面数', async () => {
    const result = await browseTopics({ action: 'overview' }, appDeps()) as {
      groups: Group[]; uncategorized: number; total_books: number; total_topics: number;
    };

    expect(result.groups.map(group => group.status)).toEqual(['研究中', '待研究', '阶段完成']);
    expect(result.groups[0].topics[0]).toMatchObject({ topic: 'Harness', books: 3, pages: 7 });
    expect(result.uncategorized).toBe(1);
    expect(result.total_books).toBe(4);
    expect(result.total_topics).toBe(4);
  });

  it('主题来自主题文件：用户自建的（旧分组表里没有）也在，表里有而文件没有的不在', async () => {
    const result = await browseTopics({ action: 'overview' }, appDeps()) as { groups: Group[] };
    const names = result.groups.flatMap(group => group.topics.map(row => row.topic));
    expect(names).toContain('自建主题');
    expect(names).not.toContain('旧分组·读书笔记');
  });

  it('资料归属按主题文件算：正文里引用的书也算这个主题的，一份资料可以同时属于多个主题', async () => {
    const result = await browseTopics({ action: 'overview' }, appDeps()) as { groups: Group[] };
    const 评测 = result.groups.flatMap(group => group.topics).find(row => row.topic === '模型评测');
    // bk0002 同时算在 Harness（3 份里的一份）与模型评测里
    expect(评测).toMatchObject({ books: 1 });
    expect(result.groups[0].topics[0]).toMatchObject({ topic: 'Harness', books: 3 });
  });

  it('最近更新取主题文件与它名下页面里最新的那个', async () => {
    const result = await browseTopics({ action: 'overview' }, appDeps()) as { groups: Group[] };
    expect(result.groups[0].topics[0].updated_at).toBe(new Date(NOW).toISOString());
  });

  it('传 status 只回那一组（界面文案与页头值都认）', async () => {
    const one = await browseTopics({ action: 'overview', status: '阶段完成' }, appDeps()) as {
      groups: Group[]; filter: { status: string };
    };
    expect(one.filter.status).toBe('阶段完成');
    expect(one.groups).toHaveLength(1);
    expect(one.groups[0].topics.map(row => row.topic)).toEqual(['模型评测']);

    const raw = await browseTopics({ action: 'overview', status: '已回答' }, appDeps()) as { groups: Group[] };
    expect(raw.groups[0].topics.map(row => row.topic)).toEqual(['模型评测']);
  });

  it('status 写错 → 列出接受的三种写法', async () => {
    await expect(browseTopics({ action: 'overview', status: '做完了' }, appDeps()))
      .rejects.toThrow(/待研究 \/ 研究中 \/ 阶段完成/);
  });

  it('app 没开 → 不分组、注明主题状态与页面信息不可用，资料数照常给', async () => {
    const result = await browseTopics({ action: 'overview' }, offlineDeps) as { groups: Group[]; data_note: string };
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].topics[0]).toMatchObject({ topic: 'Harness', books: 3 });
    expect(result.groups[0].topics[0]).not.toHaveProperty('pages');
    expect(result.data_note).toContain('未在运行');
    expect(result.data_note).toContain('旧的分组表');
    // 降级那一侧只认表，表里的旧分组也照样列出来
    expect(result.groups[0].topics.map(row => row.topic)).toContain('旧分组·读书笔记');
  });
});

type Detail = {
  topic: string;
  status: string;
  book_count: number;
  topic_pages: { count: number; pages: Array<Record<string, unknown>> };
  sources: Array<Record<string, unknown>>;
};

describe('browse_topics · 第 2 档（topic）', () => {
  it('两层结构：以主题为中心列主题页，以原文为中心逐份列它的页面', async () => {
    const result = await browseTopics({ action: 'topic', topic: 'Harness' }, appDeps()) as Detail;

    expect(result).toMatchObject({ topic: 'Harness', status: '研究中', book_count: 3 });
    expect(result.topic_pages.count).toBe(2);
    expect(result.topic_pages.pages[0].title).toBe('harness 设计原则草稿');
    // 页头没写 parent、只在正文里链过来的主题页同样算这个主题的
    expect(result.topic_pages.pages[1].title).toBe('跨主题的评测笔记');
    expect(result.sources.map(row => row.title)).toEqual([
      'Writing effective tools for agents', 'Building effective agents', '某播客',
    ]);
  });

  it('每份原文一行概览：总结页 ✓ / ✗、概念页与实体页几张、摘录几条', async () => {
    const result = await browseTopics({ action: 'topic', topic: 'Harness' }, appDeps()) as Detail;
    expect(result.sources[0].pages).toBe('总结页 ✓ · 概念页 2 · 实体页 1 · 摘录 1');
    expect(result.sources[1].pages).toBe('总结页 ✗ · 概念页 1 · 实体页 0 · 摘录 0');
  });

  it('一张概念页来自多份原文 → 每份下面都列，并标「也见于《B》」', async () => {
    const result = await browseTopics({ action: 'topic', topic: 'Harness' }, appDeps()) as Detail;
    const shared = (result.sources[0].concepts as Array<Record<string, string>>)
      .find(view => view.title === '增强型 LLM')!;
    expect(shared.also_from).toBe('也见于《Building effective agents》');

    const mirrored = (result.sources[1].concepts as Array<Record<string, string>>)[0];
    expect(mirrored.also_from).toBe('也见于《Writing effective tools for agents》');
  });

  it('转写中的那份标「转写中 + 尚无页面」——研究一篇的流程照它判断该干什么', async () => {
    const result = await browseTopics({ action: 'topic', topic: 'Harness' }, appDeps()) as Detail;
    expect(result.sources[2]).toMatchObject({ title: '某播客', status: '转写中', pages: '尚无页面' });
  });

  it('精简档不给摘要，详细档每张页加一句正文首段', async () => {
    const concise = await browseTopics({ action: 'topic', topic: 'Harness' }, appDeps()) as Detail;
    expect(concise.topic_pages.pages[0]).not.toHaveProperty('summary');

    const detailed = await browseTopics({ action: 'topic', topic: 'Harness', format: 'detailed' }, appDeps()) as Detail;
    expect(detailed.topic_pages.pages[0].summary).toBe('设计原则草稿的第一段。');
    const summaryPage = (detailed.sources[0].summary_pages as Array<Record<string, string>>)[0];
    expect(summaryPage.summary).toBe('工具的描述就是提示词，写给模型看。');
  });

  it('一份资料同时属于多个主题时，每个主题下都列它', async () => {
    const result = await browseTopics({ action: 'topic', topic: '模型评测' }, appDeps()) as Detail;
    expect(result.book_count).toBe(1);
    expect(result.sources[0]).toMatchObject({ title: 'Building effective agents' });
    expect(result.topic_pages.pages.map(view => view.title)).toEqual(['跨主题的评测笔记']);
  });

  it('只在旧分组表里的分组不是主题，app 在跑时按不命中处理', async () => {
    await expect(browseTopics({ action: 'topic', topic: '旧分组·读书笔记' }, appDeps()))
      .rejects.toThrow(/没有叫「旧分组·读书笔记」的主题/);
  });

  it('topic=未归类 → 只有资料清单，没有「以主题为中心」那一层', async () => {
    const result = await browseTopics({ action: 'topic', topic: '未归类' }, appDeps()) as Detail & { note: string };
    expect(result.topic).toBe('未归类');
    expect(result.book_count).toBe(1);
    expect(result.sources[0]).toMatchObject({ title: '没人管的那篇' });
    expect(result).not.toHaveProperty('topic_pages');
    expect(result.note).toContain('manage_topics');
  });

  it('主题名不命中 → 给相近的候选，不自己挑一个', async () => {
    const failure = await browseTopics({ action: 'topic', topic: '模型平测' }, appDeps()).catch(e => e as McpToolError);
    expect(failure).toBeInstanceOf(McpToolError);
    expect((failure as McpToolError).message).toMatch(/没有叫「模型平测」的主题/);
    expect((failure as McpToolError).message).toContain('模型评测');
  });

  it('app 没开 → 只列资料清单，不给状态与页面', async () => {
    const result = await browseTopics({ action: 'topic', topic: 'Harness' }, offlineDeps) as Detail & { data_note: string };
    expect(result.book_count).toBe(3);
    expect(result).not.toHaveProperty('status');
    expect(result).not.toHaveProperty('topic_pages');
    expect(result.sources[0]).not.toHaveProperty('pages');
    expect(result.data_note).toContain('未在运行');
  });
});

type Hit = { kind: string; title: string; location: string; id?: string; hits: number; snippets: Array<{ text: string; offset?: number }> };
type Search = { count: number; groups: Array<{ kind: string; hits: Hit[] }>; truncated?: string; note: string };

const hitsOf = (result: Search, kind: string) =>
  result.groups.find(group => group.kind === kind)?.hits ?? [];

describe('browse_topics · 第 3 档（query）', () => {
  it('不传 kind 全搜，按类型分组返回，命中词用【】括起', async () => {
    const result = await browseTopics({ action: 'search', query: '工具' }, appDeps()) as Search;
    expect(result.groups.map(group => group.kind).sort())
      .toEqual(['原文', '总结页', '概念'].sort());
    expect(hitsOf(result, '原文')[0].snippets[0].text).toContain('【工具】');
  });

  it('空格分隔的多个词要都命中（AND），少一个就整条不算', async () => {
    const both = await browseTopics({ action: 'search', query: '响应格式 精简', kind: '原文' }, appDeps()) as Search;
    expect(both.count).toBe(1);

    const missing = await browseTopics({ action: 'search', query: '响应格式 期货', kind: '原文' }, appDeps()) as Search;
    expect(missing.count).toBe(0);
  });

  it('引号括起按整句匹配，不再拆成两个词', async () => {
    const phrase = await browseTopics({ action: 'search', query: '"响应格式分两档"', kind: '原文' }, appDeps()) as Search;
    expect(phrase.count).toBe(1);

    const nope = await browseTopics({ action: 'search', query: '"格式分三档"', kind: '原文' }, appDeps()) as Search;
    expect(nope.count).toBe(0);
  });

  it('原文的片段带偏移，且偏移落在第 4 档读到的同一份正文上', async () => {
    const result = await browseTopics({ action: 'search', query: '响应格式', kind: '原文' }, appDeps()) as Search;
    const { offset } = hitsOf(result, '原文')[0].snippets[0];
    expect(offset).toBeGreaterThan(0);

    const read = await browseTopics(
      { action: 'read_book', book: 'Writing effective tools for agents', offset },
      appDeps(),
    ) as { text: string };
    expect(read.text.startsWith('响应格式')).toBe(true);
    expect(rawText.bk0001aaaa.slice(offset!, offset! + 4)).toBe('响应格式');
  });

  it('kind=主题 搜的是主题名（主题没有正文），认的是主题文件那一侧', async () => {
    const result = await browseTopics({ action: 'search', query: '自建主题', kind: '主题' }, appDeps()) as Search;
    expect(result.count).toBe(1);
    expect(hitsOf(result, '主题')[0]).toMatchObject({ title: '自建主题', location: '主题' });

    const legacy = await browseTopics({ action: 'search', query: '旧分组', kind: '主题' }, appDeps()) as Search;
    expect(legacy.count).toBe(0);
  });

  it('app 没开时 kind=主题 退回旧分组表，名字与摘要都搜', async () => {
    const result = await browseTopics({ action: 'search', query: '价值投资', kind: '主题' }, offlineDeps) as Search;
    expect(result.count).toBe(1);
    expect(hitsOf(result, '主题')[0]).toMatchObject({ title: '投资', location: '主题' });
  });

  it('kind=原文 的命中带所属主题与短 ID，回答「这篇归类了吗」', async () => {
    const result = await browseTopics({ action: 'search', query: '投资', kind: '原文' }, appDeps()) as Search;
    expect(result.count).toBe(1);
    expect(result.groups[0].hits[0]).toMatchObject({
      title: '没人管的那篇', location: '未归类', id: 'b_bk0004',
    });
  });

  it('命中的原文属于多个主题时，所在位置把主题都列出来', async () => {
    const result = await browseTopics({ action: 'search', query: '增强型 LLM', kind: '原文' }, appDeps()) as Search;
    expect(result.groups[0].hits[0]).toMatchObject({
      title: 'Building effective agents', location: 'Harness、模型评测',
    });
  });

  it('页面正文匹配前先去页头、去块 id：页头字段名与 ^xxxx 都不该被命中', async () => {
    const meta = await browseTopics({ action: 'search', query: 'book_id', kind: '总结页' }, appDeps()) as Search;
    expect(meta.count).toBe(0);

    const blockId = await browseTopics({ action: 'search', query: 'a1b2c3', kind: '总结页' }, appDeps()) as Search;
    expect(blockId.count).toBe(0);

    const body = await browseTopics({ action: 'search', query: '响应格式', kind: '总结页' }, appDeps()) as Search;
    expect(body.count).toBe(1);
  });

  it('topic 把搜索限定在这个主题里', async () => {
    const all = await browseTopics({ action: 'search', query: '投资', kind: '原文' }, appDeps()) as Search;
    expect(all.count).toBe(1);

    const scoped = await browseTopics({ action: 'search', query: '投资', kind: '原文', topic: 'Harness' }, appDeps()) as Search;
    expect(scoped.count).toBe(0);
  });

  it('超过 20 个命中 → 只给前 20，尾行说怎么缩小范围', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      book({ id: `many${i}`, title: `第 ${i} 篇`, format: 'article', topicId: 't1' }));
    const result = await browseTopics({ action: 'search', query: '工具写法', kind: '原文' }, appDeps({
      listBooks: async () => many,
      getBookRawText: async () => '这一篇讲工具写法。',
    })) as Search;

    expect(result.count).toBe(25);
    expect(result.groups[0].hits).toHaveLength(20);
    expect(result.truncated).toContain('加 kind 或 topic 缩小范围');
  });

  it('零命中 → 让它换个说法再搜，不许直接回「没有」', async () => {
    const result = await browseTopics({ action: 'search', query: 'scaling law' }, appDeps()) as Search & { hits: [] };
    expect(result.count).toBe(0);
    expect(result.note).toContain('换个说法');
    expect(result.note).toContain('不要直接回用户「没有」');
  });

  it('query 少于 2 个字符 → 拒绝', async () => {
    await expect(browseTopics({ action: 'search', query: '工' }, appDeps())).rejects.toThrow(/至少 2 个字符/);
  });

  it('kind 的老说法「主题页」「文档」照认成主题总结', async () => {
    for (const kind of ['主题页', '文档']) {
      await expect(browseTopics({ action: 'search', query: '工具', kind }, appDeps())).resolves.toBeDefined();
    }
  });

  it('kind 写错 → 列出七个可选值', async () => {
    await expect(browseTopics({ action: 'search', query: '工具', kind: '笔记' }, appDeps()))
      .rejects.toThrow(/主题 \/ 原文 \/ 总结页 \/ 摘录 \/ 概念 \/ 实体 \/ 主题总结/);
  });

  it('app 没开 → 只搜原文与主题，注明 wiki 页面读不到', async () => {
    const result = await browseTopics({ action: 'search', query: '工具' }, offlineDeps) as Search & { data_note: string };
    expect(result.groups.map(group => group.kind)).toEqual(['原文']);
    expect(result.data_note).toContain('只搜了资料原文与主题');
    expect(result.data_note).toContain('旧的分组表');
  });
});

describe('browse_topics · 第 4 档（book / page）', () => {
  it('book 按标题模糊匹配，返回所属主题、类型与正文', async () => {
    const result = await browseTopics({ action: 'read_book', book: 'writing effective tools' }, appDeps()) as {
      title: string; book_id: string; type: string; topic: string; text: string; total_chars: number;
    };
    expect(result).toMatchObject({
      title: 'Writing effective tools for agents', book_id: 'b_bk0001', type: '网页', topic: 'Harness',
    });
    expect(result.text).toBe(rawText.bk0001aaaa);
    expect(result.total_chars).toBe(rawText.bk0001aaaa.length);
  });

  it('属于多个主题的资料，book 的所属主题把它们都列出来', async () => {
    const result = await browseTopics({ action: 'read_book', book: 'b_bk0002' }, appDeps()) as { topic: string };
    expect(result.topic).toBe('Harness、模型评测');
  });

  it('book 也认短 ID，超长按 max_chars 截断并给下一段 offset', async () => {
    const result = await browseTopics({ action: 'read_book', book: 'b_bk0001', max_chars: 5 }, appDeps()) as {
      text: string; has_more: boolean; next_offset: number;
    };
    expect(result.text).toHaveLength(5);
    expect(result.has_more).toBe(true);
    expect(result.next_offset).toBe(5);
  });

  it('转写中的资料读不到正文，如实说别编', async () => {
    const result = await browseTopics({ action: 'read_book', book: '某播客' }, appDeps()) as { status: string; note: string };
    expect(result.status).toBe('转写中');
    expect(result.note).toContain('不要编内容');
  });

  it('book 不命中 → 给相近的资料名', async () => {
    await expect(browseTopics({ action: 'read_book', book: 'Building effective agent 的续集' }, appDeps()))
      .rejects.toThrow(/资料/);
  });

  it('page 给页头（类型、归属主题、关联资料、五个关系）加正文', async () => {
    const result = await browseTopics({ action: 'read_page', page: '工具即提示词' }, appDeps()) as {
      title: string; type: string; path: string; topic: string;
      books: Array<{ title: string; book_id: string }>;
      relations: Record<string, string[]>; text: string;
    };
    expect(result).toMatchObject({ title: '工具即提示词', type: '总结页', path: 'sources/工具即提示词.md', topic: 'Harness' });
    expect(result.books).toEqual([{ title: 'Writing effective tools for agents', book_id: 'b_bk0001' }]);
    expect(Object.keys(result.relations))
      .toEqual(['parent', 'children', 'related', 'depends_on', 'conflicts_with']);
    expect(result.text.startsWith('工具的描述')).toBe(true);
  });

  it('主题页的归属主题读 relations.parent', async () => {
    const result = await browseTopics({ action: 'read_page', page: 'harness 设计原则草稿' }, appDeps()) as {
      type: string; topic: string; relations: Record<string, string[]>;
    };
    expect(result).toMatchObject({ type: '主题总结', topic: 'Harness' });
    expect(result.relations.related).toEqual(['Anthropic']);
  });

  it('精简档去掉段尾块 id，详细档原样保留（引用段落要用）', async () => {
    const concise = await browseTopics({ action: 'read_page', page: '工具即提示词' }, appDeps()) as { text: string; note: string };
    expect(concise.text).not.toContain('^a1b2c3');
    expect(concise.note).toContain('detailed');

    const detailed = await browseTopics({ action: 'read_page', page: '工具即提示词', format: 'detailed' }, appDeps()) as {
      text: string; note: string;
    };
    expect(detailed.text).toContain('^a1b2c3');
    expect(detailed.note).toContain('块 id');
  });

  it('page 指到主题文件 → 拒绝并让它改用 topic 看详情', async () => {
    const failure = await browseTopics({ action: 'read_page', page: 'Harness' }, appDeps()).catch(e => e as McpToolError);
    expect((failure as McpToolError).message).toContain('主题没有正文');
    expect((failure as McpToolError).message).toContain('topic="Harness"');
  });

  it('页面标题匹配到多张 → 列出候选让用户挑，不自己选一张读', async () => {
    const failure = await browseTopics({ action: 'read_page', page: '工具' }, appDeps()).catch(e => e as McpToolError);
    expect((failure as McpToolError).message).toMatch(/匹配到多个页面/);
    expect((failure as McpToolError).message).toContain('工具描述即提示词');
  });

  it('app 没开 → 读页面直接说要 app 在跑，读原文不受影响', async () => {
    await expect(browseTopics({ action: 'read_page', page: '工具即提示词' }, offlineDeps))
      .rejects.toThrow(/未在运行/);
    const read = await browseTopics({ action: 'read_book', book: 'b_bk0001' }, offlineDeps) as { text: string };
    expect(read.text).toBe(rawText.bk0001aaaa);
  });
});

describe('browse_topics · action 必传与无关参数', () => {
  it('缺 action 或写错：报错并列出全部 action 与各自要传什么，不猜', async () => {
    await expect(browseTopics({ topic: 'Harness' }, appDeps()))
      .rejects.toThrow(/browse_topics 缺少 action 参数（必传）[\s\S]*overview[\s\S]*topic（主题详情，必传 topic）[\s\S]*search[\s\S]*read_book[\s\S]*read_page[\s\S]*module_guide/);
    await expect(browseTopics({ action: 'read' }, appDeps())).rejects.toThrow(/action「read」认不出来/);
    await expect(browseTopics({ action: 'read_book' }, appDeps())).rejects.toThrow(/action=read_book 要传 book/);
    await expect(browseTopics({}, appDeps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/^browse_topics is missing the action parameter \(required\); options: overview/);
  });

  it('read_book 用不上 page / query / topic：照常读资料，返回里注明忽略了谁', async () => {
    const result = await browseTopics(
      { action: 'read_book', book: 'b_bk0001', page: '工具即提示词', query: '工具', topic: 'Harness' },
      appDeps(),
    ) as { title: string; ignored: string };
    expect(result.title).toBe('Writing effective tools for agents');
    expect(result.ignored).toBe('action=read_book 用不上这些参数，这次忽略了：page、query、topic。');
  });

  it('read_page 用不上 query 与 topic', async () => {
    const result = await browseTopics(
      { action: 'read_page', page: '工具即提示词', query: '工具', topic: 'Harness' },
      appDeps(),
    ) as { title: string; ignored: string };
    expect(result.title).toBe('工具即提示词');
    expect(result.ignored).toContain('忽略了：query、topic');
  });

  it('query + topic 不算互斥：topic 是搜索的限定条件，不报忽略', async () => {
    const result = await browseTopics({ action: 'search', query: '工具', topic: 'Harness' }, appDeps()) as
      Search & { topic: string; ignored?: string };
    expect(result.topic).toBe('Harness');
    expect(result.ignored).toBeUndefined();
  });
});

describe('browse_topics · 英文界面', () => {
  const en = (patch: Record<string, unknown> = {}) => appDeps({ uiLanguage: async () => 'en', ...patch });
  const offlineEn = deps({
    uiLanguage: async () => 'en',
    listBooks: async () => books,
    listTopics: async () => topics,
    getBookRawText: async id => rawText[id] ?? '',
  });

  it('总览与详情：提示、原文一行概览、类型、也见于说英文；status 显示英文说法（与 manage_topics 一致，入参中英都认）', async () => {
    const overview = await browseTopics({ action: 'overview', status: 'in progress' }, en()) as { groups: Group[]; note: string };
    expect(overview.groups.map(group => group.status)).toEqual(['In progress']);
    expect(overview.note).toMatch(/^To see what is in a topic/);

    const detail = await browseTopics({ action: 'topic', topic: 'Harness' }, en()) as Detail & { topic_pages: { note: string } };
    expect(detail.status).toBe('In progress');
    expect(detail.sources[0]).toMatchObject({ type: 'Web page', pages: 'Summary ✓ · Concepts 2 · Entities 1 · Excerpts 1' });
    expect(detail.sources[2]).toMatchObject({ type: 'Audio/video', status: 'Transcribing' });
    expect(JSON.stringify(detail.sources[0])).toContain('Also in \\"Building effective agents\\"');
    expect(detail.topic_pages.note).toMatch(/^A topic has no body of its own/);
  });

  it('未归类：入参认 Unsorted，出参也叫 Unsorted', async () => {
    const result = await browseTopics({ action: 'topic', topic: 'unsorted' }, en()) as { topic: string; note: string };
    expect(result.topic).toBe('Unsorted');
    expect(result.note).toMatch(/not sorted into a topic yet/);
    const read = await browseTopics({ action: 'read_book', book: '没人管的那篇' }, en()) as { topic: string };
    expect(read.topic).toBe('Unsorted');
  });

  it('kind 认英文说法；零命中、query 太短、kind 写错、主题不命中都说英文', async () => {
    const concept = await browseTopics({ action: 'search', query: '提示词', kind: 'Concept' }, en()) as { kind: string; groups: Array<{ kind: string }> };
    expect(concept.kind).toBe('概念');
    const none = await browseTopics({ action: 'search', query: '量子纠缠' }, en()) as { note: string };
    expect(none.note).toMatch(/^Nothing found for "量子纠缠"/);
    await expect(browseTopics({ action: 'search', query: 'a' }, en())).rejects.toThrow(/is too short/);
    await expect(browseTopics({ action: 'search', query: 'agent', kind: 'video' }, en())).rejects.toThrow(/^Unrecognized kind "video"/);
    await expect(browseTopics({ action: 'topic', topic: 'Quantum' }, en())).rejects.toThrow(/^No topic named "Quantum"/);
  });

  it('app 没开：data_note 与读页面的报错是英文', async () => {
    const overview = await browseTopics({ action: 'overview' }, offlineEn) as { data_note: string; groups: Group[] };
    expect(overview.data_note).toMatch(/^The Reading app is not running.*old grouping table.*unavailable this time\.$/);
    expect(overview.groups[0].status).toBe('Status unavailable');
    await expect(browseTopics({ action: 'read_page', page: '工具即提示词' }, offlineEn)).rejects.toThrow(/^The Reading app is not running/);
  });

  it('读页面：提示与互斥忽略说英文，主题文件被拒说英文', async () => {
    const page = await browseTopics({ action: 'read_page', page: '工具即提示词', topic: 'Harness' }, en()) as { note: string; ignored: string };
    expect(page.note).toMatch(/^Concise mode strips the block ids/);
    expect(page.ignored).toBe('action=read_page does not use these parameters; ignored this time: topic.');
    await expect(browseTopics({ action: 'read_page', page: 'questions/投资.md' }, en())).rejects.toThrow(/is a topic, and topics have no body/);
  });
});

describe('browse_topics · page 重名（三件工具共用的规则）', () => {
  const twinPages = [
    ...pages,
    wikiPage({ rel: 'concepts/Anthropic.md', type: 'concept', bookIds: ['bk0002bbbb'] }),
    wikiPage({
      rel: '输出/未命名文档.md',
      type: 'output',
      topicNames: ['Harness'],
      relations: { parent: ['Harness'], children: [], related: ['Anthropic'], dependsOn: [], conflictsWith: [] },
    }),
    wikiPage({ rel: '输出/未命名 2.md', type: 'output', topicNames: ['投资'], updatedAt: NOW }),
  ];
  const twinBodies: Record<string, string> = {
    ...bodies,
    'concepts/Anthropic.md': '---\n---\n\n概念那一张。',
    '输出/未命名文档.md': '---\n---\n\n先读 [[增强型 LLM]]。',
    '输出/未命名 2.md': '---\nrelations:\n  parent: [投资]\n---\n',
  };
  const twinDeps = () => appDeps({
    listWikiPages: async () => twinPages,
    readWikiPage: async (rel: string) => twinBodies[rel] ?? '',
  });

  it('同名不同类型 → 列「标题（类型）」；传 kind 限定后直接读到那一张', async () => {
    const failure = await browseTopics({ action: 'read_page', page: 'Anthropic' }, twinDeps()).catch(e => e as McpToolError) as McpToolError;
    expect(failure).toBeInstanceOf(McpToolError);
    expect(failure.message).toContain('Anthropic（实体）');
    expect(failure.message).toContain('Anthropic（概念）');
    expect(failure.message).toMatch(/kind/);

    const read = await browseTopics({ action: 'read_page', page: 'Anthropic', kind: '概念' }, twinDeps()) as { path: string; type: string };
    expect(read).toMatchObject({ path: 'concepts/Anthropic.md', type: '概念' });
  });

  it('同名同类型 → 每个候选列所属与关联、带路径；无关联的列修改时间与空白页；路径原样传回就能读', async () => {
    const failure = await browseTopics({ action: 'read_page', page: '未命名' }, twinDeps()).catch(e => e as McpToolError) as McpToolError;
    expect(failure.message).toContain('「未命名」匹配到 2 篇主题总结，请让用户选');
    expect(failure.message).toContain('① 未命名文档 · 属于 Harness 主题 · 关联了《Harness》《Anthropic》《增强型 LLM》 · 路径 输出/未命名文档.md');
    expect(failure.message).toContain('② 未命名 2 · 属于 投资 主题 · 没有关联页面 · 2026-09-21 10:00 修改 · 空白页 · 路径 输出/未命名 2.md');
    expect(failure.message).toMatch(/原样填回 page；路径只用于回传，不必念给用户/);

    const read = await browseTopics({ action: 'read_page', page: '输出/未命名 2.md' }, twinDeps()) as { title: string; path: string };
    expect(read).toMatchObject({ title: '未命名 2', path: '输出/未命名 2.md' });
  });

  it('kind=原文 配 page 不成立：读资料改用 book', async () => {
    await expect(browseTopics({ action: 'read_page', page: 'Anthropic', kind: '原文' }, twinDeps())).rejects.toThrow(/book/);
  });
});

describe('browse_topics · 自定义模块折成占位', () => {
  const module = (title: string, code: string) =>
    `\`\`\`reading-module {"version":1,"title":"${title}","format":"react","layout":"block","width":100}\n${code}\n\`\`\``;
  const big = `export default function Timeline() {\n  const [step, setStep] = useState(0);\n${'  // padding\n'.repeat(2000)}}`;
  const listed = module('列表里的', 'export default () => <i>useState</i>;').split('\n').map(line => `  ${line}`).join('\n');
  const body = `---\n---\n\nAnthropic 是一家 AI 公司。\n\n${module('时间线', big)}\n\n- 一项\n${listed}\n- 二项\n\n结尾一段。`;
  const withModules = () => appDeps({
    readWikiPage: async (rel: string) => (rel === 'entities/Anthropic.md' ? body : bodies[rel] ?? '---\n---\n\n空页。'),
  });

  it('读页面：模块换成一行占位，列表里的保留缩进，分页按折叠后的文本算', async () => {
    const result = await browseTopics({ action: 'read_page', page: 'Anthropic' }, withModules()) as { text: string; total_chars: number };
    expect(result.text).toBe(
      'Anthropic 是一家 AI 公司。\n\n[reading-module m1: 时间线 (react, code omitted)]\n\n'
      + '- 一项\n  [reading-module m2: 列表里的 (react, code omitted)]\n- 二项\n\n结尾一段。',
    );
    expect(result.total_chars).toBe(result.text.length);

    const page2 = await browseTopics({ action: 'read_page', page: 'Anthropic', offset: 22, max_chars: 20 }, withModules()) as { text: string };
    expect(page2.text).toBe(result.text.slice(22, 42));
  });

  it('搜索不命中模块源码，片段里也不吐代码', async () => {
    const miss = await browseTopics({ action: 'search', query: 'useState', kind: '实体' }, withModules()) as Search;
    expect(miss.count).toBe(0);
    const hit = await browseTopics({ action: 'search', query: '结尾一段' }, withModules()) as Search;
    const snippets = hitsOf(hit, '实体')[0].snippets.map(item => item.text).join('\n');
    expect(snippets).not.toContain('padding');
  });
});

describe('browse_topics · module 参数', () => {
  const head = '{"version":1,"title":"计数器","format":"react","layout":"right","width":40,"state":{"count":2},"texts":{"t":"改过"}}';
  const code = `export default function C() {\n${'  // line\n'.repeat(50)}  return <b>x</b>\n}`;
  const body = `---\n---\n\n开头。\n\n\`\`\`reading-module ${head}\n${code}\n\`\`\`\n\n结尾。`;
  const withModule = (patch: Record<string, unknown> = {}) => appDeps({
    readWikiPage: async (rel: string) => (rel === 'entities/Anthropic.md' ? body : '---\n---\n\n空页。'),
    ...patch,
  });

  it('action=module_guide 返回写作规范，随界面语言；别的参数注明忽略', async () => {
    const zh = await browseTopics({ action: 'module_guide', page: 'Anthropic' }, withModule()) as { guide: string; ignored?: string };
    expect(zh.guide).toContain('自定义模块写作规范');
    expect(zh.guide).toContain('@/components/ui/editable-text');
    expect(zh.ignored).toContain('page');
    const en = await browseTopics({ action: 'module_guide' }, withModule({ uiLanguage: async () => 'en' })) as { guide: string };
    expect(en.guide).toContain('Writing custom modules');
  });

  it('read_page 里 module="guide" 不再认：指去 action=module_guide', async () => {
    await expect(browseTopics({ action: 'read_page', page: 'Anthropic', module: 'guide' }, withModule()))
      .rejects.toThrow(/action="module_guide"/);
  });

  it('page + module 读出完整源码与属性，源码沿用分页', async () => {
    const result = await browseTopics({ action: 'read_page', page: 'Anthropic', module: 'm1' }, withModule()) as Record<string, unknown>;
    expect(result).toMatchObject({
      module: 'm1', title: '计数器', format: 'react', layout: 'right', width: 40,
      state: { count: 2 }, texts: { t: '改过' }, code, has_more: false,
    });
    expect(result.note).toContain('edit_module');
    const part = await browseTopics({ action: 'read_page', page: 'Anthropic', module: '1', offset: 10, max_chars: 20 }, withModule()) as Record<string, unknown>;
    expect(part.code).toBe(code.slice(10, 30));
    expect(part.next_offset).toBe(30);
  });

  it('id 不存在列出本页模块；读模块不传 page 报错', async () => {
    await expect(browseTopics({ action: 'read_page', page: 'Anthropic', module: 'm3' }, withModule()))
      .rejects.toThrow(/没有模块「m3」[\s\S]*m1「计数器」/);
    await expect(browseTopics({ action: 'read_page', module: 'm1' }, withModule())).rejects.toThrow(/action=read_page 要传 page/);
  });
});
