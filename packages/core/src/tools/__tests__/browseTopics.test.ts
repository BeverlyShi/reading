/**
 * browse_topics：四个 action（list / search / read / module_guide）。
 *
 * 覆盖：list 缺 kind 与 topic 报错；list(kind=主题) 按状态分组（含 status 只看一组、简介）；
 * list(topic=X) 的 sources / pages 结构（摘录挂在资料下，页面含老的概念 / 实体页、带引用的资料）、
 * topic=待整理只有资料清单；list(kind=资料 / 页面 / 摘录) 带所在主题、可按 topic 限定、旧值静默映射；
 * search（多词 AND、引号整句、kind 分组与新词汇、命中带 kind 与所在主题、原文片段的偏移与 read 同一把尺子、
 * 截断尾行、零命中、query 太短）；read（原文与页面同一入口、跨类型重名报错、同类型重名候选、
 * 页面带 referenced_by、旧参数 page / book 当 title 的别名、主题被拒、分页与块 id 两档），
 * 以及无关参数、模糊匹配候选、app 没开时各自的降级文案。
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
  // 概念 / 实体属于主题（topicNames 由 app 侧按页头 parent 算好）；bookIds 是正文里引用到的书
  wikiPage({ rel: 'concepts/工具描述即提示词.md', type: 'concept', bookIds: ['bk0001aaaa'], topicNames: ['Harness'] }),
  // 一张概念页引用了两份原文：两边都要列，并标「也见于」
  wikiPage({ rel: 'concepts/增强型 LLM.md', type: 'concept', bookIds: ['bk0002bbbb', 'bk0001aaaa'], topicNames: ['Harness'] }),
  wikiPage({ rel: 'entities/Anthropic.md', type: 'entity', bookIds: ['bk0001aaaa'], topicNames: ['Harness'] }),
  wikiPage({ rel: 'excerpts/摘录一.md', type: 'excerpt', bookId: 'bk0001aaaa' }),
  wikiPage({
    rel: '输出/harness 设计原则草稿.md',
    type: 'output',
    topic: 'Harness',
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
  '输出/harness 设计原则草稿.md': '---\nrelations:\n  parent:\n    - Harness\n---\n\n[[book:bk0001aaaa]] [[book:gone000000]]\n\n# 标题\n\n设计原则草稿的第一段。 ^ffff99',
  '输出/跨主题的评测笔记.md': '---\n---\n\n同时链到 [[Harness]] 与 [[模型评测]] 的一篇笔记。',
  'questions/Harness.md': '---\nstatus: 部分回答\n---\n',
};

/** 资料正文：第 4 档读的与第 3 档搜的都是它（偏移必须对得上） */
const rawText: Record<string, string> = {
  bk0001aaaa: '这一篇讲工具的写法。响应格式分两档，精简与详细。工具描述即提示词。',
  bk0002bbbb: '增强型 LLM 是基础，工具与检索都挂在上面。',
  bk0004dddd: '一篇没人管的文章，讲投资。',
};

/** 新格式带状态括号（模型评测），老格式不带（Harness）：简介都不带括号 */
const topicIntro = '# 主题介绍\n\n- [[Harness]]：怎么给 agent 搭工具与运行环境\n- [[模型评测]]（研究中）：评测集怎么设计\n';

/** 关系图：谁指向「工具描述即提示词」 */
const relationMap = {
  nodes: [
    { id: 'page:concepts/工具描述即提示词.md', type: 'concept' as const, title: '工具描述即提示词', available: true },
    { id: 'page:输出/harness 设计原则草稿.md', type: 'output' as const, title: 'harness 设计原则草稿', available: true },
    { id: 'page:sources/工具即提示词.md', type: 'source' as const, title: '工具即提示词', available: true },
    { id: 'book:bk0001aaaa', type: 'book' as const, title: 'Writing effective tools for agents', bookId: 'bk0001aaaa', available: true },
  ],
  edges: [
    {
      source: 'page:输出/harness 设计原则草稿.md',
      target: 'page:concepts/工具描述即提示词.md',
      relations: [
        { source: 'page:输出/harness 设计原则草稿.md', target: 'page:concepts/工具描述即提示词.md', kind: 'link' as const },
      ],
    },
    {
      source: 'page:sources/工具即提示词.md',
      target: 'page:concepts/工具描述即提示词.md',
      relations: [{ source: 'page:sources/工具即提示词.md', target: 'page:concepts/工具描述即提示词.md', kind: 'link' as const }],
    },
    {
      source: 'page:concepts/工具描述即提示词.md',
      target: 'book:bk0001aaaa',
      relations: [{ source: 'page:concepts/工具描述即提示词.md', target: 'book:bk0001aaaa', kind: 'book' as const }],
    },
  ],
};

function appDeps(patch: Record<string, unknown> = {}) {
  return deps({
    listBooks: async () => books,
    listTopics: async () => topics,
    getBookRawText: async id => rawText[id] ?? '',
    listWikiPages: async () => pages,
    readWikiPage: async rel => bodies[rel] ?? '---\n---\n\n空页。',
    readTopicIntro: async () => topicIntro,
    getRelationMap: async () => relationMap,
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

describe('browse_topics · list 的两种调法', () => {
  it('kind 与 topic 都没传 → 主题清单（同 kind=主题），status 照样能筛', async () => {
    const plain = await browseTopics({ action: 'list' }, appDeps()) as { kind: string };
    const topics = await browseTopics({ action: 'list', kind: '主题' }, appDeps());
    expect(plain).toEqual(topics);
    const busy = await browseTopics({ action: 'list', status: '研究中' }, appDeps()) as { ignored?: string };
    expect(busy.ignored).toBeUndefined();
  });

  it('kind 写错 → 列出四个可选值', async () => {
    await expect(browseTopics({ action: 'list', kind: '笔记' }, appDeps()))
      .rejects.toThrow(/主题 \/ 资料 \/ 页面 \/ 摘录/);
  });
});

describe('browse_topics · list(kind=主题)', () => {
  it('主题按状态分组，研究中排最前，每个主题带 kind、简介、资料数与页面数', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题' }, appDeps()) as {
      groups: Group[]; uncategorized: number; total_books: number; total_topics: number;
    };

    expect(result.groups.map(group => group.status)).toEqual(['研究中', '待研究', '阶段完成']);
    expect(result.groups[0].topics[0]).toMatchObject({
      kind: '主题', topic: 'Harness', intro: '怎么给 agent 搭工具与运行环境', books: 3, pages: 7,
    });
    // 新格式那一行的状态括号不进简介
    expect(result.groups.flatMap(group => group.topics).find(topic => topic.topic === '模型评测')).toMatchObject({ intro: '评测集怎么设计' });
    expect(result.uncategorized).toBe(1);
    expect(result.total_books).toBe(4);
    expect(result.total_topics).toBe(4);
  });

  it('主题超过 30 个且没传 status → 分组概况，每组只给主题名', async () => {
    const questions = Array.from({ length: 35 }, (_, i) =>
      wikiPage({ rel: `questions/主题${i}.md`, type: 'question', status: i < 5 ? '部分回答' : '未解答' }));
    const result = await browseTopics({ action: 'list' }, appDeps({ listWikiPages: async () => questions })) as {
      mode: string; groups: Array<{ status: string; count: number; topics: unknown[] }>; total_topics: number; note: string;
    };
    expect(result.mode).toBe('summary');
    expect(result.total_topics).toBe(35);
    expect(result.groups[0]).toEqual({ status: '研究中', count: 5, topics: ['主题0', '主题1', '主题2', '主题3', '主题4'] });
    expect(result.groups[1].count).toBe(30);
    expect(result.note).toContain('要看某一组的详情传 status，要看某个主题传 topic');
  });

  it('主题多时传了 status → 这一组照旧给详情；一组超过 100 个只给名字', async () => {
    const questions = Array.from({ length: 35 }, (_, i) =>
      wikiPage({ rel: `questions/主题${i}.md`, type: 'question', status: i < 5 ? '部分回答' : '未解答' }));
    const one = await browseTopics({ action: 'list', status: '研究中' }, appDeps({ listWikiPages: async () => questions })) as {
      mode?: string; groups: Group[];
    };
    expect(one.mode).toBeUndefined();
    expect(one.groups).toHaveLength(1);
    expect(one.groups[0].topics[0]).toMatchObject({ kind: '主题', topic: '主题0', books: 0 });

    const huge = Array.from({ length: 101 }, (_, i) => wikiPage({ rel: `questions/主题${i}.md`, type: 'question', status: '未解答' }));
    const names = await browseTopics({ action: 'list', status: '待研究' }, appDeps({ listWikiPages: async () => huge })) as {
      groups: Array<{ count: number; topics: unknown[] }>;
    };
    expect(names.groups[0].count).toBe(101);
    expect(names.groups[0].topics[0]).toBe('主题0');
  });

  it('没写简介的主题退回旧分组表的摘要，两边都没有就不给', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题' }, appDeps()) as { groups: Group[] };
    const rows = result.groups.flatMap(group => group.topics);
    expect(rows.find(row => row.topic === '投资')?.intro).toBe('价值投资怎么做');
    expect(rows.find(row => row.topic === '自建主题')).not.toHaveProperty('intro');
  });

  it('主题来自主题文件：用户自建的（旧分组表里没有）也在，表里有而文件没有的不在', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题' }, appDeps()) as { groups: Group[] };
    const names = result.groups.flatMap(group => group.topics.map(row => row.topic));
    expect(names).toContain('自建主题');
    expect(names).not.toContain('旧分组·读书笔记');
  });

  it('资料归属按主题文件算：正文里引用的书也算这个主题的，一份资料可以同时属于多个主题', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题' }, appDeps()) as { groups: Group[] };
    const 评测 = result.groups.flatMap(group => group.topics).find(row => row.topic === '模型评测');
    expect(评测).toMatchObject({ books: 1 });
    expect(result.groups[0].topics[0]).toMatchObject({ topic: 'Harness', books: 3 });
  });

  it('最近更新取主题文件与它名下页面里最新的那个', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题' }, appDeps()) as { groups: Group[] };
    expect(result.groups[0].topics[0].updated_at).toBe(new Date(NOW).toISOString());
  });

  it('传 status 只回那一组（界面文案与页头值都认）', async () => {
    const one = await browseTopics({ action: 'list', kind: '主题', status: '阶段完成' }, appDeps()) as {
      groups: Group[]; filter: { status: string };
    };
    expect(one.filter.status).toBe('阶段完成');
    expect(one.groups).toHaveLength(1);
    expect(one.groups[0].topics.map(row => row.topic)).toEqual(['模型评测']);

    const raw = await browseTopics({ action: 'list', kind: '主题', status: '已回答' }, appDeps()) as { groups: Group[] };
    expect(raw.groups[0].topics.map(row => row.topic)).toEqual(['模型评测']);
  });

  it('status 写错 → 列出接受的三种写法', async () => {
    await expect(browseTopics({ action: 'list', kind: '主题', status: '做完了' }, appDeps()))
      .rejects.toThrow(/待研究 \/ 研究中 \/ 阶段完成/);
  });

  it('kind=主题 同时传了 topic → 当 list(topic=X) 处理', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题', topic: 'Harness' }, appDeps()) as {
      topic: string; sources: unknown[];
    };
    expect(result.topic).toBe('Harness');
    expect(result.sources).toHaveLength(3);
  });

  it('app 没开 → 不分组、注明主题状态与页面信息不可用，资料数照常给', async () => {
    const result = await browseTopics({ action: 'list', kind: '主题' }, offlineDeps) as { groups: Group[]; data_note: string };
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].topics[0]).toMatchObject({ topic: 'Harness', books: 3, intro: '关于 harness 的研究' });
    expect(result.groups[0].topics[0]).not.toHaveProperty('pages');
    expect(result.data_note).toContain('未在运行');
    expect(result.data_note).toContain('旧的分组表');
    expect(result.groups[0].topics.map(row => row.topic)).toContain('旧分组·读书笔记');
  });
});

type Contents = {
  kind: string;
  topic: string;
  status: string;
  intro: string;
  updated_at: string;
  sources: Array<Record<string, unknown>>;
  pages: Array<Record<string, unknown>>;
  note: string;
};

describe('browse_topics · list(topic=X)', () => {
  it('开头是主题自己的状态、简介、更新时间；sources 每份带摘录，页面（含老的概念 / 实体页）属于主题、合成一组', async () => {
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps()) as Contents;

    expect(result).toMatchObject({
      kind: '主题', topic: 'Harness', status: '研究中', intro: '怎么给 agent 搭工具与运行环境',
      updated_at: new Date(NOW).toISOString(),
    });
    expect(result.sources.map(row => row.title)).toEqual([
      'Writing effective tools for agents', 'Building effective agents', '某播客',
    ]);
    expect(result.sources[0]).toMatchObject({
      kind: '资料',
      short_id: 'b_bk0001',
      type: '网页',
      excerpts: [{ kind: '摘录', title: '摘录一' }],
    });
    expect(result.sources[0]).not.toHaveProperty('pages');
    // 老的概念 / 实体页也属于主题，和别的页面一起报成「页面」；正文引用资料不算挂在资料上
    expect(result.pages).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: '页面', title: '工具描述即提示词' }),
      expect.objectContaining({ kind: '页面', title: '增强型 LLM' }),
      expect.objectContaining({ kind: '页面', title: 'Anthropic' }),
    ]));
    for (const key of ['summaries', 'concepts', 'entities']) expect(result).not.toHaveProperty(key);
    expect(result.note).toContain('action=read');
  });

  it('pages：归属于它的页面 + 挂在它名下资料上的遗留 source 页；books 只列书库里还在的资料', async () => {
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps()) as Contents;
    expect(result.pages.map(row => row.title)).toEqual([
      '工具即提示词', '工具描述即提示词', '增强型 LLM', 'Anthropic', 'harness 设计原则草稿', '跨主题的评测笔记',
    ]);
    expect(result.pages.every(row => row.kind === '页面')).toBe(true);
    expect(result.pages[4]).toMatchObject({
      books: ['Writing effective tools for agents'], updated_at: new Date(NOW).toISOString(),
    });
    expect(result.pages[0].books).toEqual(['Writing effective tools for agents']);
    expect(result.pages[5].books).toEqual([]);
  });

  it('页面的正文读不到 → 省略 books，不报错', async () => {
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps({
      readWikiPage: async () => { throw new Error('disk'); },
    })) as Contents;
    expect(result.pages[4]).not.toHaveProperty('books');
  });

  it('没文字稿的音视频按任务状态标「未转写 / 转写中 / 转写失败」，挂的页面都是空列表', async () => {
    const statusOf = async (patch: Record<string, unknown>) => {
      const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps(patch)) as Contents;
      expect(result.sources[2]).toMatchObject({ title: '某播客', excerpts: [] });
      return result.sources[2].status;
    };
    expect(await statusOf({})).toBe('未转写');
    expect(await statusOf({ getTranscribeState: async () => 'transcribing' })).toBe('转写中');
    expect(await statusOf({ getTranscribeState: async () => 'failed' })).toBe('转写失败');
  });

  it('精简档不给摘要，详细档每张页加一句正文首段（跳过开头的原文链接行）', async () => {
    const concise = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps()) as Contents;
    expect(concise.pages[4]).not.toHaveProperty('summary');

    const detailed = await browseTopics({ action: 'list', topic: 'Harness', format: 'detailed' }, appDeps()) as Contents;
    expect(detailed.pages[4].summary).toBe('设计原则草稿的第一段。');
    expect(detailed.pages[0].summary).toBe('工具的描述就是提示词，写给模型看。');
    expect(detailed.pages[1].summary).toBe('工具描述即提示词，这是最重要的一条。');
  });

  it('原文 31–100 份 → 精简行（标题、短 ID、类型），不带摘录与时间', async () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      book({ id: `many${String(i).padStart(3, '0')}`, title: `第 ${i} 篇`, format: 'article', createdAt: NOW }));
    const harness = pages.map(page => (page.rel === 'questions/Harness.md'
      ? { ...page, materialBookIds: many.map(item => item.id) }
      : page));
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps({
      listBooks: async () => many, listWikiPages: async () => harness,
    })) as Contents & { sources_mode: string; sources_count: number };
    expect(result.sources_mode).toBe('compact');
    expect(result.sources_count).toBe(40);
    expect(result.sources).toHaveLength(40);
    expect(result.sources[0]).toEqual({ title: '第 0 篇', short_id: 'b_many00', type: '网页' });
    // 页面照旧
    expect(result.pages.length).toBeGreaterThan(0);
  });

  it('原文超过 100 份 → 只给前 100 条精简行 + 总数，说怎么翻页', async () => {
    const many = Array.from({ length: 130 }, (_, i) =>
      book({ id: `many${String(i).padStart(3, '0')}`, title: `第 ${i} 篇`, format: 'article' }));
    const harness = pages.map(page => (page.rel === 'questions/Harness.md'
      ? { ...page, materialBookIds: many.map(item => item.id) }
      : page));
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps({
      listBooks: async () => many, listWikiPages: async () => harness,
    })) as Contents & { sources_count: number; sources_note: string };
    expect(result.sources).toHaveLength(100);
    expect(result.sources_count).toBe(130);
    expect(result.sources_note).toContain('kind=资料 配 topic 和 offset 翻页');
  });

  it('页面超过 100 篇 → 截断并注明总数', async () => {
    const concepts = Array.from({ length: 105 }, (_, i) =>
      wikiPage({ rel: `concepts/概念${i}.md`, type: 'concept', topicNames: ['Harness'] }));
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, appDeps({
      listWikiPages: async () => [...pages, ...concepts],
    })) as Contents & { pages_count: number; pages_note: string };
    expect(result.pages).toHaveLength(100);
    expect(result.pages_count).toBe(111);
    expect(result.pages_note).toContain('页面有 111 篇，只给前 100 篇');
  });

  it('一份资料同时属于多个主题时，每个主题下都列它', async () => {
    const result = await browseTopics({ action: 'list', topic: '模型评测' }, appDeps()) as Contents;
    expect(result.sources.map(row => row.title)).toEqual(['Building effective agents']);
    expect(result.pages.map(row => row.title)).toEqual(['跨主题的评测笔记']);
  });

  it('只在旧分组表里的分组不是主题，app 在跑时按不命中处理', async () => {
    await expect(browseTopics({ action: 'list', topic: '旧分组·读书笔记' }, appDeps()))
      .rejects.toThrow(/没有叫「旧分组·读书笔记」的主题/);
  });

  it('topic=待整理 → { topic, sources }，没有主题那一层', async () => {
    const result = await browseTopics({ action: 'list', topic: '待整理' }, appDeps()) as Contents;
    expect(result.topic).toBe('待整理');
    expect(result.sources.map(row => row.title)).toEqual(['没人管的那篇']);
    expect(result).not.toHaveProperty('pages');
    expect(result).not.toHaveProperty('status');
    expect(result.note).toContain('manage_files');
  });

  it('主题名不命中 → 给相近的候选，不自己挑一个', async () => {
    const failure = await browseTopics({ action: 'list', topic: '模型平测' }, appDeps()).catch(e => e as McpToolError);
    expect(failure).toBeInstanceOf(McpToolError);
    expect((failure as McpToolError).message).toMatch(/没有叫「模型平测」的主题/);
    expect((failure as McpToolError).message).toContain('模型评测');
  });

  it('app 没开 → 只列资料清单，不给状态与页面', async () => {
    const result = await browseTopics({ action: 'list', topic: 'Harness' }, offlineDeps) as Contents & { data_note: string };
    expect(result.sources).toHaveLength(3);
    expect(result).not.toHaveProperty('status');
    expect(result).not.toHaveProperty('pages');
    expect(result.sources[0]).not.toHaveProperty('pages');
    expect(result.data_note).toContain('未在运行');
  });
});

type Listing = { kind: string; topic?: string; count: number; items: Array<Record<string, unknown>>; truncated?: string; data_note?: string };

describe('browse_topics · list(kind=资料 / 页面 / 摘录)', () => {
  it('kind=原文：全库资料各在哪个主题，带类型、短 ID', async () => {
    const result = await browseTopics({ action: 'list', kind: '资料' }, appDeps()) as Listing;
    expect(result.count).toBe(4);
    expect(result.items[1]).toMatchObject({
      kind: '资料', title: 'Building effective agents', short_id: 'b_bk0002', type: '网页', topic: 'Harness、模型评测',
    });
    expect(result.items[3]).toMatchObject({ title: '没人管的那篇', topic: '待整理' });
  });

  it('kind=原文 加 topic 只看一个主题', async () => {
    const result = await browseTopics({ action: 'list', kind: '资料', topic: '模型评测' }, appDeps()) as Listing;
    expect(result.topic).toBe('模型评测');
    expect(result.items.map(row => row.title)).toEqual(['Building effective agents']);

    const loose = await browseTopics({ action: 'list', kind: '资料', topic: '待整理' }, appDeps()) as Listing;
    expect(loose.items.map(row => row.title)).toEqual(['没人管的那篇']);
  });

  it('kind=页面：老的概念 / 实体页也算，所在主题读它自己的归属（正文引用的资料不算）；加 topic 只留这个主题的', async () => {
    const all = await browseTopics({ action: 'list', kind: '页面' }, appDeps()) as Listing;
    expect(all.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: '页面', title: '增强型 LLM', topic: 'Harness' }),
      expect.objectContaining({ kind: '页面', title: '工具描述即提示词', topic: 'Harness' }),
      expect.objectContaining({ kind: '页面', title: 'Anthropic', topic: 'Harness' }),
    ]));

    const scoped = await browseTopics({ action: 'list', kind: '页面', topic: '模型评测' }, appDeps()) as Listing;
    expect(scoped.items.map(row => row.title)).toEqual(['跨主题的评测笔记']);
  });

  it('kind=页面：output、遗留 source 页、老的概念 / 实体页都算，所在主题读归属，按更新时间倒序', async () => {
    const result = await browseTopics({ action: 'list', kind: '页面' }, appDeps()) as Listing;
    expect(result.items[0]).toMatchObject({
      kind: '页面', title: 'harness 设计原则草稿', topic: 'Harness', updated_at: new Date(NOW).toISOString(),
    });
    expect(result.items.map(row => row.title).sort()).toEqual([
      'Anthropic', 'harness 设计原则草稿', '增强型 LLM', '工具即提示词', '工具描述即提示词', '跨主题的评测笔记',
    ].sort());
    expect(result.items.find(row => row.title === '跨主题的评测笔记')?.topic).toBe('Harness、模型评测');
  });

  it('kind 的旧值与老说法（总结 / 概念 / 实体 / 主题总结 / 总结页 / 文档）都静默当「页面」，原文当「资料」', async () => {
    for (const kind of ['总结', '概念', '实体', '主题总结', '总结页', '文档', 'topic summary', 'concept', 'Page']) {
      const result = await browseTopics({ action: 'list', kind }, appDeps()) as Listing;
      expect(result.kind).toBe('页面');
      expect(result.count).toBe(6);
    }
    const legacy = await browseTopics({ action: 'list', kind: '原文' }, appDeps()) as Listing;
    expect(legacy.kind).toBe('资料');
    expect(legacy.count).toBe(4);
  });

  it('全库超过 100 条 → 按主题分组概况（个数降序、每组最新 3 篇），给照抄的展开调用', async () => {
    // 120 篇：前 90 篇收在 Harness，后 30 篇没归类
    const many = Array.from({ length: 120 }, (_, i) =>
      book({ id: `many${String(i).padStart(3, '0')}`, title: `第 ${i} 篇`, format: 'article', createdAt: i }));
    const harness = pages.map(page => (page.rel === 'questions/Harness.md'
      ? { ...page, materialBookIds: many.slice(0, 90).map(item => item.id) }
      : page));
    const result = await browseTopics({ action: 'list', kind: '资料' }, appDeps({
      listBooks: async () => many,
      listWikiPages: async () => harness,
    })) as Listing & { mode: string; groups: Array<{ topic: string; count: number; latest?: string[] }>; expand: string };
    expect(result.mode).toBe('summary');
    expect(result.count).toBe(120);
    expect(result.items).toBeUndefined();
    expect(result.groups).toEqual([
      { topic: 'Harness', count: 90, latest: ['第 89 篇', '第 88 篇', '第 87 篇'] },
      { topic: '待整理', count: 30, latest: ['第 119 篇', '第 118 篇', '第 117 篇'] },
    ]);
    expect(result.expand).toContain('{"action":"list","kind":"资料","topic":"<主题名>"}');
  });

  it('分组概况的「最新几篇」全部最多 60 篇', async () => {
    // 30 个主题各 4 篇 = 120 篇
    const many = Array.from({ length: 120 }, (_, i) =>
      book({ id: `many${String(i).padStart(3, '0')}`, title: `第 ${i} 篇`, format: 'article' }));
    const questions = Array.from({ length: 30 }, (_, t) => wikiPage({
      rel: `questions/主题${t}.md`, type: 'question', materialBookIds: many.slice(t * 4, t * 4 + 4).map(item => item.id),
    }));
    const result = await browseTopics({ action: 'list', kind: '资料' }, appDeps({
      listBooks: async () => many,
      listWikiPages: async () => questions,
    })) as { groups: Array<{ count: number; latest?: string[] }> };
    expect(result.groups).toHaveLength(30);
    expect(result.groups.reduce((sum, group) => sum + (group.latest?.length ?? 0), 0)).toBe(60);
  });

  it('传了 topic → 平铺并用 offset 翻页，每页 100，给 next_offset', async () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      book({ id: `many${String(i).padStart(3, '0')}`, title: `第 ${i} 篇`, format: 'article' }));
    const harness = pages.map(page => (page.rel === 'questions/Harness.md'
      ? { ...page, materialBookIds: many.map(item => item.id) }
      : page));
    const d = appDeps({ listBooks: async () => many, listWikiPages: async () => harness });
    const first = await browseTopics({ action: 'list', kind: '资料', topic: 'Harness' }, d) as Listing & { next_offset?: number };
    expect(first.count).toBe(150);
    expect(first.items).toHaveLength(100);
    expect(first.next_offset).toBe(100);
    expect(first.truncated).toContain('next_offset=100');

    const second = await browseTopics({ action: 'list', kind: '资料', topic: 'Harness', offset: 100 }, d) as Listing & {
      next_offset?: number; offset?: number; ignored?: string;
    };
    expect(second.items).toHaveLength(50);
    expect(second.items[0].title).toBe('第 100 篇');
    expect(second.offset).toBe(100);
    expect(second.next_offset).toBeUndefined();
    expect(second.ignored).toBeUndefined();
  });

  it('app 没开 → 页面类的清单列不出来并说明；原文照常列', async () => {
    const pagesOff = await browseTopics({ action: 'list', kind: '页面' }, offlineDeps) as Listing;
    expect(pagesOff.count).toBe(0);
    expect(pagesOff.data_note).toContain('不代表没有');

    const booksOff = await browseTopics({ action: 'list', kind: '资料' }, offlineDeps) as Listing;
    expect(booksOff.count).toBe(4);
    expect(booksOff.data_note).toContain('旧的分组表');
  });
});

type Hit = {
  kind: string; title: string; topic: string; id?: string; path?: string; hits: number;
  snippets: Array<{ text: string; offset?: number }>;
};
type Search = { count: number; groups: Array<{ kind: string; hits: Hit[] }>; truncated?: string; note: string };

const hitsOf = (result: Search, kind: string) =>
  result.groups.find(group => group.kind === kind)?.hits ?? [];

describe('browse_topics · search', () => {
  it('不传 kind 全搜，按类型分组返回（主题也搜简介），命中词用【】括起', async () => {
    const result = await browseTopics({ action: 'search', query: '工具' }, appDeps()) as Search;
    expect(result.groups.map(group => group.kind).sort())
      .toEqual(['主题', '资料', '页面'].sort());
    expect(hitsOf(result, '资料')[0].snippets[0].text).toContain('【工具】');
    expect(hitsOf(result, '主题')[0]).toMatchObject({ kind: '主题', title: 'Harness', topic: 'Harness' });
  });

  it('每条命中带 kind 与所在主题；页面带路径，原文带短 ID', async () => {
    const result = await browseTopics({ action: 'search', query: '工具' }, appDeps()) as Search;
    expect(hitsOf(result, '页面')[0]).toMatchObject({
      kind: '页面', title: '工具即提示词', topic: 'Harness', path: 'sources/工具即提示词.md',
    });
    expect(hitsOf(result, '资料').find(hit => hit.title === 'Building effective agents'))
      .toMatchObject({ topic: 'Harness、模型评测', id: 'b_bk0002' });
    expect(hitsOf(result, '资料')[0]).not.toHaveProperty('location');
  });

  it('空格分隔的多个词要都命中（AND），少一个就整条不算', async () => {
    const both = await browseTopics({ action: 'search', query: '响应格式 精简', kind: '资料' }, appDeps()) as Search;
    expect(both.count).toBe(1);

    const missing = await browseTopics({ action: 'search', query: '响应格式 期货', kind: '资料' }, appDeps()) as Search;
    expect(missing.count).toBe(0);
  });

  it('引号括起按整句匹配，不再拆成两个词', async () => {
    const phrase = await browseTopics({ action: 'search', query: '"响应格式分两档"', kind: '资料' }, appDeps()) as Search;
    expect(phrase.count).toBe(1);

    const nope = await browseTopics({ action: 'search', query: '"格式分三档"', kind: '资料' }, appDeps()) as Search;
    expect(nope.count).toBe(0);
  });

  it('原文的片段带偏移，且偏移落在 read 读到的同一份正文上', async () => {
    const result = await browseTopics({ action: 'search', query: '响应格式', kind: '资料' }, appDeps()) as Search;
    const { offset } = hitsOf(result, '资料')[0].snippets[0];
    expect(offset).toBeGreaterThan(0);

    const read = await browseTopics(
      { action: 'read', title: hitsOf(result, '资料')[0].id, offset },
      appDeps(),
    ) as { text: string };
    expect(read.text.startsWith('响应格式')).toBe(true);
    expect(rawText.bk0001aaaa.slice(offset!, offset! + 4)).toBe('响应格式');
  });

  it('kind=主题 搜主题名与简介，命中的 topic 就是它自己', async () => {
    const result = await browseTopics({ action: 'search', query: '自建主题', kind: '主题' }, appDeps()) as Search;
    expect(result.count).toBe(1);
    expect(hitsOf(result, '主题')[0]).toMatchObject({ title: '自建主题', topic: '自建主题' });

    const intro = await browseTopics({ action: 'search', query: '评测集', kind: '主题' }, appDeps()) as Search;
    expect(hitsOf(intro, '主题').map(hit => hit.title)).toEqual(['模型评测']);

    const legacy = await browseTopics({ action: 'search', query: '旧分组', kind: '主题' }, appDeps()) as Search;
    expect(legacy.count).toBe(0);
  });

  it('app 没开时 kind=主题 退回旧分组表，名字与摘要都搜', async () => {
    const result = await browseTopics({ action: 'search', query: '价值投资', kind: '主题' }, offlineDeps) as Search;
    expect(result.count).toBe(1);
    expect(hitsOf(result, '主题')[0]).toMatchObject({ title: '投资', topic: '投资' });
  });

  it('kind=原文 的命中带所属主题与短 ID，回答「这篇归类了吗」', async () => {
    const result = await browseTopics({ action: 'search', query: '投资', kind: '资料' }, appDeps()) as Search;
    expect(result.count).toBe(1);
    expect(result.groups[0].hits[0]).toMatchObject({
      kind: '资料', title: '没人管的那篇', topic: '待整理', id: 'b_bk0004',
    });
  });

  it('页面正文匹配前先去页头、去块 id；kind 老说法「总结页」照认成总结', async () => {
    const meta = await browseTopics({ action: 'search', query: 'book_id', kind: '总结页' }, appDeps()) as Search & { kind: string };
    expect(meta.count).toBe(0);
    expect(meta.kind).toBe('页面');

    const blockId = await browseTopics({ action: 'search', query: 'a1b2c3', kind: '页面' }, appDeps()) as Search;
    expect(blockId.count).toBe(0);

    const body = await browseTopics({ action: 'search', query: '响应格式', kind: '页面' }, appDeps()) as Search;
    expect(body.count).toBe(1);
  });

  it('kind=总结 同时搜 output 与遗留 source 页', async () => {
    const result = await browseTopics({ action: 'search', query: '第一段', kind: '页面' }, appDeps()) as Search;
    expect(hitsOf(result, '页面').map(hit => hit.title)).toEqual(['harness 设计原则草稿']);
  });

  it('topic 把搜索限定在这个主题里', async () => {
    const all = await browseTopics({ action: 'search', query: '投资', kind: '资料' }, appDeps()) as Search;
    expect(all.count).toBe(1);

    const scoped = await browseTopics({ action: 'search', query: '投资', kind: '资料', topic: 'Harness' }, appDeps()) as Search;
    expect(scoped.count).toBe(0);
  });

  it('超过 20 个命中 → 只给前 20，尾行说怎么缩小范围', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      book({ id: `many${i}`, title: `第 ${i} 篇`, format: 'article', topicId: 't1' }));
    const result = await browseTopics({ action: 'search', query: '工具写法', kind: '资料' }, appDeps({
      listBooks: async () => many,
      getBookRawText: async () => '这一篇讲工具写法。',
    })) as Search;

    expect(result.count).toBe(25);
    expect(result.groups[0].hits).toHaveLength(20);
    expect(result.truncated).toContain('加 kind 或 topic 缩小范围');
  });

  it('截断时给全部命中按主题与类型的分布（降序）', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      book({ id: `many${String(i).padStart(2, '0')}`, title: `第 ${i} 篇`, format: 'article' }));
    const harness = pages.map(page => (page.rel === 'questions/Harness.md'
      ? { ...page, materialBookIds: many.slice(0, 15).map(item => item.id) }
      : page));
    const result = await browseTopics({ action: 'search', query: '工具写法' }, appDeps({
      listBooks: async () => many,
      listWikiPages: async () => harness,
      getBookRawText: async () => '这一篇讲工具写法。',
    })) as Search & { by_topic: Array<{ topic: string; count: number }>; by_kind: Array<{ kind: string; count: number }> };
    expect(result.by_topic).toEqual([{ topic: 'Harness', count: 15 }, { topic: '待整理', count: 10 }]);
    expect(result.by_kind).toEqual([{ kind: '资料', count: 25 }]);
    expect(result.truncated).toContain('按 topic 或 kind 缩小范围再搜');

    const few = await browseTopics({ action: 'search', query: '工具写法' }, appDeps()) as Search & { by_topic?: unknown };
    expect(few.by_topic).toBeUndefined();
  });

  it('EPUB 没有纯文本：读原文用切好的章节拼正文、带目录，按目录的 offset 能直接读到那一章；搜索也搜得到', async () => {
    const epub = book({ id: 'ep0001aaaa', title: 'The Busy Brain Cure', format: 'epub', topicId: 't1' });
    const chapters = [
      { title: 'Praise', text: 'Readers love it.' },
      { title: 'Introduction', text: 'Your busy brain is not a character flaw.' },
      { title: '1: Are You Stuck?', text: 'The stress-success cycle.' },
    ];
    const epubDeps = appDeps({ listBooks: async () => [epub], getBookRawText: async () => '', listBookChapters: async () => chapters });

    const first = await browseTopics({ action: 'read', title: 'The Busy Brain Cure', kind: '资料' }, epubDeps) as {
      toc: Array<{ title: string; offset: number; chars: number }>; text: string; note: string; status?: string;
    };
    expect(first.status).toBeUndefined();
    expect(first.toc.map(row => row.title)).toEqual(['Praise', 'Introduction', '1: Are You Stuck?']);
    expect(first.text.startsWith('Praise\n\nReaders love it.')).toBe(true);
    expect(first.note).toContain('toc 是目录');

    const intro = first.toc[1];
    const read = await browseTopics({ action: 'read', title: 'The Busy Brain Cure', kind: '资料', offset: intro.offset, max_chars: 60 }, epubDeps) as { text: string };
    expect(read.text.startsWith('Introduction\n\nYour busy brain')).toBe(true);

    const search = await browseTopics({ action: 'search', query: 'character flaw', kind: '资料' }, epubDeps) as Search;
    expect(search.count).toBe(1);
  });

  it('EPUB 也没切过章节 → 如实说读不到，不许编', async () => {
    const epub = book({ id: 'ep0002aaaa', title: '没建索引的书', format: 'epub', topicId: 't1' });
    const result = await browseTopics({ action: 'read', title: '没建索引的书', kind: '资料' }, appDeps({
      listBooks: async () => [epub], getBookRawText: async () => '', listBookChapters: async () => [],
    })) as { status: string; note: string };
    expect(result.status).toBe('无可读正文');
    expect(result.note).toContain('不要编内容');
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

  it('kind 写错 → 列出四个可选值', async () => {
    await expect(browseTopics({ action: 'search', query: '工具', kind: '笔记' }, appDeps()))
      .rejects.toThrow(/主题 \/ 资料 \/ 页面 \/ 摘录/);
  });

  it('提示文字用新动作名', async () => {
    const result = await browseTopics({ action: 'search', query: '工具' }, appDeps()) as Search;
    expect(result.note).toContain('action=read');
    expect(result.note).not.toMatch(/read_book|read_page/);
  });

  it('app 没开 → 只搜原文与主题，注明 wiki 页面读不到', async () => {
    const result = await browseTopics({ action: 'search', query: '工具' }, offlineDeps) as Search & { data_note: string };
    expect(result.groups.map(group => group.kind)).toEqual(['资料']);
    expect(result.data_note).toContain('只搜了资料与主题');
    expect(result.data_note).toContain('旧的分组表');
  });
});

type PageRead = {
  kind: string; title: string; path: string; topic: string;
  books: Array<{ title: string; book_id: string }>;
  text: string; note: string;
  referenced_by?: { count: number; items: Array<{ kind: string; title: string }> };
};

describe('browse_topics · read（原文与页面同一入口）', () => {
  it('title 按标题模糊匹配到资料：先给文件卡片（名字、类型、格式），再给所属主题与正文', async () => {
    const result = await browseTopics({ action: 'read', title: 'writing effective tools' }, appDeps()) as {
      card: Record<string, unknown>; book_id: string; topic: string; text: string; total_chars: number;
    };
    expect(Object.keys(result)[0]).toBe('card');
    expect(result.card).toMatchObject({ name: 'Writing effective tools for agents', type: '资料', format: '网页' });
    expect(result).toMatchObject({ book_id: 'b_bk0001', topic: 'Harness' });
    expect(result.text).toBe(rawText.bk0001aaaa);
    expect(result.total_chars).toBe(rawText.bk0001aaaa.length);
  });

  it('属于多个主题的原文，所属主题把它们都列出来', async () => {
    const result = await browseTopics({ action: 'read', title: 'b_bk0002' }, appDeps()) as { topic: string };
    expect(result.topic).toBe('Harness、模型评测');
  });

  it('title 也认短 ID，超长按 max_chars 截断并给下一段 offset', async () => {
    const result = await browseTopics({ action: 'read', title: 'b_bk0001', max_chars: 5 }, appDeps()) as {
      text: string; has_more: boolean; next_offset: number;
    };
    expect(result.text).toHaveLength(5);
    expect(result.has_more).toBe(true);
    expect(result.next_offset).toBe(5);
  });

  it('没文字稿的音视频读不到正文：未转写指路 transcribe_media，转写中别重复提交，失败了可重试，都不要编', async () => {
    const read = async (patch: Record<string, unknown>) =>
      await browseTopics({ action: 'read', title: '某播客' }, appDeps(patch)) as { status: string; note: string; text?: string };

    const idle = await read({});
    expect(idle.status).toBe('未转写');
    expect(idle.note).toMatch(/可调用 transcribe_media 提取文字（用户自付费，一小时约 ¥0\.1）/);
    expect(idle.text).toBeUndefined();

    const busy = await read({ getTranscribeState: async () => 'transcribing' });
    expect(busy.status).toBe('转写中');
    expect(busy.note).toContain('不要编内容');
    expect(busy.note).toContain('不要重复提交');

    const failed = await read({ getTranscribeState: async () => 'failed' });
    expect(failed.status).toBe('转写失败');
    expect(failed.note).toMatch(/transcribe_media/);
  });

  it('已转写的音视频：行头带状态与时长（最后一句的结束时间），提示时间点可引用、用 offset 分页', async () => {
    const ready = books.map(item => (item.id === 'bk0003cccc' ? { ...item, transcriptReady: true } : item));
    const result = await browseTopics({ action: 'read', title: '某播客' }, appDeps({
      listBooks: async () => ready,
      getBookRawText: async (id: string) => (id === 'bk0003cccc' ? '[00:00] 说话人1：第一句\n[01:05] 说话人1：第二句' : ''),
      listTranscriptSegments: async () => [
        { startMs: 0, endMs: 3000, text: '第一句', speakerId: 0 },
        { startMs: 65_000, endMs: 125_000, text: '第二句', speakerId: 0 },
      ],
    })) as { status: string; duration: string; text: string; note: string };
    expect(result.status).toBe('已转写');
    expect(result.duration).toBe('02:05');
    expect(result.text).toBe('[00:00] 说话人1：第一句\n[01:05] 说话人1：第二句');
    expect(result.note).toMatch(/时间点可用于引用；读长文字稿用 offset 分页/);
  });

  it('不命中 → 给相近的候选', async () => {
    await expect(browseTopics({ action: 'read', title: 'Building effective agent 的续集' }, appDeps()))
      .rejects.toThrow(/没有叫「Building effective agent 的续集」的资料或页面/);
  });

  it('页面：返回 kind（新词）、归属主题、关联资料与正文；页头关系已退役，不再返回 relations', async () => {
    const result = await browseTopics({ action: 'read', title: '工具即提示词' }, appDeps()) as PageRead;
    expect(result).toMatchObject({ kind: '页面', title: '工具即提示词', path: 'sources/工具即提示词.md', topic: 'Harness' });
    expect(result.books).toEqual([{ title: 'Writing effective tools for agents', book_id: 'b_bk0001' }]);
    expect(result).not.toHaveProperty('relations');
    expect(result.text.startsWith('工具的描述')).toBe(true);
  });

  it('总结的归属主题读页头 topic', async () => {
    const result = await browseTopics({ action: 'read', title: 'harness 设计原则草稿' }, appDeps()) as PageRead;
    expect(result).toMatchObject({ kind: '页面', topic: 'Harness' });
  });

  it('页面末尾带 referenced_by：指向它的关系按来源去重，挂原文那条不算', async () => {
    const result = await browseTopics({ action: 'read', title: '工具描述即提示词' }, appDeps()) as PageRead;
    expect(result.referenced_by).toEqual({
      count: 2,
      items: [{ kind: '页面', title: 'harness 设计原则草稿' }, { kind: '页面', title: '工具即提示词' }],
    });
    const nobody = await browseTopics({ action: 'read', title: 'Anthropic' }, appDeps()) as PageRead;
    expect(nobody.referenced_by).toEqual({ count: 0, items: [] });
  });

  it('取不到关系图 → 省略 referenced_by，note 里说一句', async () => {
    const result = await browseTopics({ action: 'read', title: '工具描述即提示词' }, appDeps({ getRelationMap: undefined })) as PageRead;
    expect(result).not.toHaveProperty('referenced_by');
    expect(result.note).toContain('取不到关系图');
  });

  it('精简档去掉段尾块 id，详细档原样保留（引用段落要用）', async () => {
    const concise = await browseTopics({ action: 'read', title: '工具即提示词' }, appDeps()) as PageRead;
    expect(concise.text).not.toContain('^a1b2c3');
    expect(concise.note).toContain('detailed');

    const detailed = await browseTopics({ action: 'read', title: '工具即提示词', format: 'detailed' }, appDeps()) as PageRead;
    expect(detailed.text).toContain('^a1b2c3');
    expect(detailed.note).toContain('块 id');
  });

  it('指到主题 → 拒绝并让它改用 list(topic=X)；kind=主题 同样', async () => {
    const failure = await browseTopics({ action: 'read', title: 'Harness' }, appDeps()).catch(e => e as McpToolError);
    expect((failure as McpToolError).message).toContain('主题没有正文');
    expect((failure as McpToolError).message).toContain('action="list"、topic="Harness"');
    await expect(browseTopics({ action: 'read', title: 'harness', kind: '主题' }, appDeps())).rejects.toThrow(/topic="Harness"/);
  });

  it('拿主题名当总结读（kind=总结 找不到）→ 直接说它是主题、改用 list(topic=X)', async () => {
    await expect(browseTopics({ action: 'read', title: '投资', kind: '页面' }, appDeps()))
      .rejects.toThrow(/「投资」是一个主题[\s\S]*topic="投资"/);
  });

  it('遗留 source 页与老的概念页都报成页面：重名时按所属与关联列候选、带路径；路径传回直接读到那一张', async () => {
    const failure = await browseTopics({ action: 'read', title: '工具' }, appDeps()).catch(e => e as McpToolError);
    expect((failure as McpToolError).message).toMatch(/「工具」匹配到 2 篇页面/);
    expect((failure as McpToolError).message).toContain('路径 sources/工具即提示词.md');
    expect((failure as McpToolError).message).toContain('路径 concepts/工具描述即提示词.md');

    const read = await browseTopics({ action: 'read', title: 'concepts/工具描述即提示词.md' }, appDeps()) as PageRead;
    expect(read).toMatchObject({ kind: '页面', title: '工具描述即提示词' });
  });

  it('资料与页面同名 → 报错列出两类；kind=资料 读资料，kind=页面 读页面', async () => {
    const twin = appDeps({
      listWikiPages: async () => [
        ...pages,
        wikiPage({ rel: '输出/Building effective agents.md', type: 'output', topicNames: ['Harness'] }),
      ],
    });
    const failure = await browseTopics({ action: 'read', title: 'Building effective agents' }, twin).catch(e => e as McpToolError);
    expect((failure as McpToolError).message).toContain('Building effective agents（资料）');
    expect((failure as McpToolError).message).toContain('Building effective agents（页面）');
    expect((failure as McpToolError).message).toMatch(/kind/);

    const source = await browseTopics({ action: 'read', title: 'Building effective agents', kind: '资料' }, twin) as { card: { type: string }; book_id: string };
    expect(source).toMatchObject({ card: { type: '资料' }, book_id: 'b_bk0002' });
    const summary = await browseTopics({ action: 'read', title: 'Building effective agents', kind: '页面' }, twin) as PageRead;
    expect(summary).toMatchObject({ kind: '页面', path: '输出/Building effective agents.md' });
  });

  it('topic 把查找限定在这个主题里', async () => {
    await expect(browseTopics({ action: 'read', title: '没人管的那篇', topic: 'Harness' }, appDeps()))
      .rejects.toThrow(/没有叫「没人管的那篇」/);
    const read = await browseTopics({ action: 'read', title: '增强型', topic: 'Harness' }, appDeps()) as PageRead;
    expect(read).toMatchObject({ kind: '页面', title: '增强型 LLM' });
  });

  it('旧参数 page / book 当 title 的别名照收，返回里注明改名了', async () => {
    const page = await browseTopics({ action: 'read', page: '工具即提示词' }, appDeps()) as PageRead & { renamed: string; ignored?: string };
    expect(page.title).toBe('工具即提示词');
    expect(page.renamed).toContain('已改名 title');
    expect(page.ignored).toBeUndefined();

    const bookRead = await browseTopics({ action: 'read', book: 'b_bk0001' }, appDeps()) as { card: { type: string }; renamed: string };
    expect(bookRead.card.type).toBe('资料');
    expect(bookRead.renamed).toContain('page / book');

    const fresh = await browseTopics({ action: 'read', title: 'b_bk0001' }, appDeps()) as Record<string, unknown>;
    expect(fresh).not.toHaveProperty('renamed');
  });

  it('app 没开 → 读页面说要 app 在跑，读原文不受影响', async () => {
    await expect(browseTopics({ action: 'read', title: '工具即提示词' }, offlineDeps))
      .rejects.toThrow(/未在运行/);
    await expect(browseTopics({ action: 'read', title: '工具即提示词', kind: '页面' }, offlineDeps))
      .rejects.toThrow(/未在运行/);
    const read = await browseTopics({ action: 'read', title: 'b_bk0001' }, offlineDeps) as { text: string };
    expect(read.text).toBe(rawText.bk0001aaaa);
  });
});

describe('browse_topics · action 必传与无关参数', () => {
  it('缺 action 或写错：报错并列出全部 action 与各自要传什么，不猜', async () => {
    await expect(browseTopics({ topic: 'Harness' }, appDeps()))
      .rejects.toThrow(/browse_topics 缺少 action 参数（必传）[\s\S]*list（列清单[\s\S]*search[\s\S]*read（读一个文件[\s\S]*map（以一篇为中心的关系图/);
    await expect(browseTopics({ action: 'read_page' }, appDeps())).rejects.toThrow(/action「read_page」认不出来/);
    await expect(browseTopics({ action: 'overview' }, appDeps())).rejects.toThrow(/action「overview」认不出来/);
    await expect(browseTopics({ action: 'read' }, appDeps()))
      .rejects.toThrow('action=read 要传 path / title，例如 {"action":"read","path":"大模型评测/论文/Attention.pdf"}。');
    await expect(browseTopics({ action: 'module_guide' }, appDeps())).rejects.toThrow(/action「module_guide」认不出来/);
    await expect(browseTopics({}, appDeps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/^browse_topics is missing the action parameter \(required\); options: list/);
  });

  it('read 用不上 query / status：照常读，返回里注明忽略了谁', async () => {
    const result = await browseTopics(
      { action: 'read', title: 'b_bk0001', query: '工具', status: '研究中' },
      appDeps(),
    ) as { card: { name: string }; ignored: string };
    expect(result.card.name).toBe('Writing effective tools for agents');
    expect(result.ignored).toBe('action=read 用不上这些参数，这次忽略了：query、status。');
  });

  it('list(topic=X) 用不上 status；list(kind=主题) 用不上 query', async () => {
    const detail = await browseTopics({ action: 'list', topic: 'Harness', status: '研究中' }, appDeps()) as { ignored: string };
    expect(detail.ignored).toContain('忽略了：status');
    const overview = await browseTopics({ action: 'list', kind: '主题', query: '工具' }, appDeps()) as { ignored: string };
    expect(overview.ignored).toContain('忽略了：query');
  });

  it('query + topic 不算互斥：topic 是搜索的限定条件，不报忽略', async () => {
    const result = await browseTopics({ action: 'search', query: '工具', topic: 'Harness' }, appDeps()) as
      Search & { topic: string; ignored?: string };
    expect(result.topic).toBe('Harness');
    expect(result.ignored).toBeUndefined();
  });

  it('返回里的提示不再出现旧动作名', async () => {
    const outputs = await Promise.all([
      browseTopics({ action: 'list', kind: '主题' }, appDeps()),
      browseTopics({ action: 'list', topic: 'Harness' }, appDeps()),
      browseTopics({ action: 'list', kind: '资料' }, appDeps()),
      browseTopics({ action: 'search', query: '工具' }, appDeps()),
    ]);
    for (const output of outputs) {
      expect(JSON.stringify(output)).not.toMatch(/action=(overview|topic|read_book|read_page)\b/);
    }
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

  it('列主题与主题全貌：提示、类型说英文；status 显示英文说法（与 manage_topics 一致，入参中英都认）', async () => {
    const overview = await browseTopics({ action: 'list', kind: '主题', status: 'in progress' }, en()) as { groups: Group[]; note: string };
    expect(overview.groups.map(group => group.status)).toEqual(['In progress']);
    expect(overview.note).toMatch(/^To see what is in a topic/);

    const detail = await browseTopics({ action: 'list', topic: 'Harness' }, en()) as Contents;
    expect(detail.status).toBe('In progress');
    expect(detail.sources[0]).toMatchObject({ kind: '资料', type: 'Web page' });
    expect(detail.sources[2]).toMatchObject({ type: 'Audio/video', status: 'Not transcribed' });
    expect(detail.note).toMatch(/^Excerpts are attached to a source; pages belong to the topic/);
  });

  it('待整理：入参认 To sort，出参也叫 To sort', async () => {
    const result = await browseTopics({ action: 'list', topic: 'unsorted' }, en()) as { topic: string; note: string };
    expect(result.topic).toBe('To sort');
    expect(result.note).toMatch(/not sorted into a topic yet/);
    const read = await browseTopics({ action: 'read', title: '没人管的那篇' }, en()) as { topic: string };
    expect(read.topic).toBe('To sort');
  });

  it('kind 认英文说法；零命中、query 太短、kind 写错、主题不命中都说英文', async () => {
    const concept = await browseTopics({ action: 'search', query: '提示词', kind: 'Concept' }, en()) as { kind: string };
    expect(concept.kind).toBe('页面');
    const summary = await browseTopics({ action: 'list', kind: 'Topic summary' }, en()) as { kind: string };
    expect(summary.kind).toBe('页面');
    const source = await browseTopics({ action: 'list', kind: 'Source' }, en()) as { kind: string };
    expect(source.kind).toBe('资料');
    const none = await browseTopics({ action: 'search', query: '量子纠缠' }, en()) as { note: string };
    expect(none.note).toMatch(/^Nothing found for "量子纠缠"/);
    await expect(browseTopics({ action: 'search', query: 'a' }, en())).rejects.toThrow(/is too short/);
    await expect(browseTopics({ action: 'search', query: 'agent', kind: 'video' }, en())).rejects.toThrow(/^Unrecognized kind "video"/);
    await expect(browseTopics({ action: 'list', topic: 'Quantum' }, en())).rejects.toThrow(/^No topic named "Quantum"/);
    await expect(browseTopics({ action: 'search' }, en()))
      .rejects.toThrow('action=search needs query, for example {"action":"search","query":"注意力机制"}.');
  });

  it('app 没开：data_note 与读页面的报错是英文', async () => {
    const overview = await browseTopics({ action: 'list', kind: '主题' }, offlineEn) as { data_note: string; groups: Group[] };
    expect(overview.data_note).toMatch(/^The Reading app is not running.*old grouping table.*unavailable this time\.$/);
    expect(overview.groups[0].status).toBe('Status unavailable');
    await expect(browseTopics({ action: 'read', title: '工具即提示词' }, offlineEn)).rejects.toThrow(/^The Reading app is not running/);
  });

  it('读页面：提示与忽略说英文，主题被拒说英文，改名提示说英文', async () => {
    const page = await browseTopics({ action: 'read', title: '工具即提示词', query: 'x' }, en()) as { note: string; ignored: string };
    expect(page.note).toMatch(/^Concise mode strips the block ids/);
    expect(page.ignored).toBe('action=read does not use these parameters; ignored this time: query.');
    await expect(browseTopics({ action: 'read', title: 'questions/投资.md' }, en())).rejects.toThrow(/is a topic, and topics have no body/);
    const legacy = await browseTopics({ action: 'read', page: '工具即提示词' }, en()) as { renamed: string };
    expect(legacy.renamed).toMatch(/renamed to title/);
  });
});

describe('browse_topics · read 重名（三件工具共用的规则）', () => {
  const twinPages = [
    ...pages,
    wikiPage({ rel: 'concepts/Anthropic.md', type: 'concept', bookIds: ['bk0002bbbb'] }),
    wikiPage({
      rel: '输出/未命名文档.md',
      type: 'output',
      topicNames: ['Harness'],
      topic: 'Harness',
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

  it('老的实体页与概念页同名 → 都是页面，按所属列候选、带路径；路径传回直接读到那一张', async () => {
    const failure = await browseTopics({ action: 'read', title: 'Anthropic' }, twinDeps()).catch(e => e as McpToolError) as McpToolError;
    expect(failure).toBeInstanceOf(McpToolError);
    expect(failure.message).toContain('「Anthropic」匹配到 2 篇页面');
    expect(failure.message).toContain('路径 entities/Anthropic.md');
    expect(failure.message).toContain('路径 concepts/Anthropic.md');

    const read = await browseTopics({ action: 'read', title: 'concepts/Anthropic.md' }, twinDeps()) as { path: string; kind: string };
    expect(read).toMatchObject({ path: 'concepts/Anthropic.md', kind: '页面' });
  });

  it('同名同类型 → 每个候选列所属与关联、带路径；无关联的列修改时间与空白页；路径原样传回就能读', async () => {
    const failure = await browseTopics({ action: 'read', title: '未命名' }, twinDeps()).catch(e => e as McpToolError) as McpToolError;
    expect(failure.message).toContain('「未命名」匹配到 2 篇页面，请让用户选');
    expect(failure.message).toContain('① 未命名文档 · 属于 Harness 主题 · 关联了《增强型 LLM》 · 路径 输出/未命名文档.md');
    expect(failure.message).toContain('② 未命名 2 · 属于 投资 主题 · 没有关联页面 · 2026-09-21 10:00 修改 · 空白页 · 路径 输出/未命名 2.md');
    expect(failure.message).toMatch(/原样填回 title；路径只用于回传，不必念给用户/);

    const read = await browseTopics({ action: 'read', title: '输出/未命名 2.md' }, twinDeps()) as { title: string; path: string };
    expect(read).toMatchObject({ title: '未命名 2', path: '输出/未命名 2.md' });
  });

  it('kind=资料 只在资料里找', async () => {
    await expect(browseTopics({ action: 'read', title: 'Anthropic', kind: '资料' }, twinDeps())).rejects.toThrow(/没有叫「Anthropic」的资料/);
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
    const result = await browseTopics({ action: 'read', title: 'Anthropic' }, withModules()) as { text: string; total_chars: number };
    expect(result.text).toBe(
      'Anthropic 是一家 AI 公司。\n\n[reading-module m1: 时间线 (react, code omitted)]\n\n'
      + '- 一项\n  [reading-module m2: 列表里的 (react, code omitted)]\n- 二项\n\n结尾一段。',
    );
    expect(result.total_chars).toBe(result.text.length);

    const page2 = await browseTopics({ action: 'read', title: 'Anthropic', offset: 22, max_chars: 20 }, withModules()) as { text: string };
    expect(page2.text).toBe(result.text.slice(22, 42));
  });

  it('搜索不命中模块源码，片段里也不吐代码', async () => {
    const miss = await browseTopics({ action: 'search', query: 'useState', kind: '页面' }, withModules()) as Search;
    expect(miss.count).toBe(0);
    const hit = await browseTopics({ action: 'search', query: '结尾一段' }, withModules()) as Search;
    const snippets = hitsOf(hit, '页面')[0].snippets.map(item => item.text).join('\n');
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

  it('read 里 module="guide" 不再认：说清写作规范改成了 skill', async () => {
    await expect(browseTopics({ action: 'read', title: 'Anthropic', module: 'guide' }, withModule()))
      .rejects.toThrow(/交互模块写作规范」skill/);
  });

  it('title + module 读出完整源码与属性，源码沿用分页', async () => {
    const result = await browseTopics({ action: 'read', title: 'Anthropic', module: 'm1' }, withModule()) as Record<string, unknown>;
    expect(result).toMatchObject({
      module: 'm1', title: '计数器', format: 'react', layout: 'right', width: 40,
      state: { count: 2 }, texts: { t: '改过' }, code, has_more: false,
    });
    expect(result.note).toContain('edit_page(action="edit", title, module="m1"');
    const part = await browseTopics({ action: 'read', title: 'Anthropic', module: '1', offset: 10, max_chars: 20 }, withModule()) as Record<string, unknown>;
    expect(part.code).toBe(code.slice(10, 30));
    expect(part.next_offset).toBe(30);
  });

  it('id 不存在列出本页模块；读模块不传 title 报错；原文没有模块', async () => {
    await expect(browseTopics({ action: 'read', title: 'Anthropic', module: 'm3' }, withModule()))
      .rejects.toThrow(/没有模块「m3」[\s\S]*m1「计数器」/);
    await expect(browseTopics({ action: 'read', module: 'm1' }, withModule())).rejects.toThrow(/action=read 要传 path \/ title/);
    await expect(browseTopics({ action: 'read', title: 'b_bk0001', module: 'm1' }, withModule())).rejects.toThrow(/资料里没有自定义模块/);
  });
});
