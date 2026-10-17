/**
 * MCP 工具调用 · app 侧执行端（工具面 V2 · 批 5）
 *
 * 覆盖：
 *   - 订阅两件已接上（批 1）：check_feeds 三档与 manage_feeds 四动作都从这条分发路径走得通，
 *     app 侧独有的那几件能力（拉新、抓全文、关注、取关）由桩顶上
 *   - browse_topics 已接上（批 2）：四个 action 走得通，wiki 页面那两件 app 独有的依赖接到了索引与读盘
 *   - manage_topics 已接上（批 3）：五动作从这条分发路径走得通，主题写入那几件 app 独有的依赖
 *     （建主题、改状态、归属、导入）由桩顶上；语义细节在 core 的 manageTopics.test.ts
 *   - get_relation_map 已接上（批 5）：两档从这条分发路径走得通，关系图由 app 侧的
 *     relationMap.ts 建好交给 core；至此对外六件全部接线，没有「还在开发中」的了
 *   - V2 验收修的口径：check_feeds 概览的「今天」与 period=today 同口径；主题 → 原文说成
 *     「主题收录资料」；重名按三件共用的规则（不同类型带类型与短 ID、可用 kind 限定；同类型列所属
 *     与关联、带路径，路径能原样传回）
 *   - 已下架 / 已退役的工具（browse_library、import_article、大纲与画布那几件）落到「未知
 *     工具」，文案里列出现在的六件
 *   - 信息速递（2026-10-10，工具面 V3 起入口是 edit_page 的 create、kind=速递）：经 app 的 writeDigest 落盘、
 *     check_feeds 的 digest_material 不改状态
 *   - 错误回传：工具抛错、未知工具都回 ok:false + 说明，不把异常抛给监听器
 *   - payload 不合法（缺 id / tool）时不回执、不炸
 *
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import {
  executeMcpTool,
  handleMcpToolCall,
  type McpToolDeps,
  type McpToolReply,
} from '../src/services/mcpBridgeService';
import { listTools } from '../packages/mcp/src/listTools';
import type { Book } from '../src/types/book';
import type { NormalizedSearchResult } from '../src/services/search/types';
import type { ChatImportOutcome } from '../src/services/chatImportService';
import type { Feed, FeedItem } from '../src/services/feed/types';

/** 对外七件，顺序同 core 的 defs.ts */
const ALL_TOOLS = [
  'check_feeds', 'manage_feeds',
  'browse_topics', 'manage_topics', 'edit_page',
  'get_relation_map',
  'get_app_context',
];

function book(patch: Partial<Book> = {}): Book {
  return {
    id: 'b1',
    filePath: '/tmp/b1',
    title: '活着',
    author: '余华',
    language: 'zh',
    format: 'epub',
    createdAt: 1700000000000,
    ...patch,
  };
}

function hit(patch: Partial<NormalizedSearchResult> = {}): NormalizedSearchResult {
  return {
    resultRef: 'res_1',
    actionId: 'a1',
    questionId: 'mcp',
    source: 'book',
    title: '活着',
    snippet: '人是为活着本身而活着的。',
    citable: true,
    book: {
      bookRef: 'book:b1',
      bookTitle: '活着',
      chapterTitle: '第三章',
      chunkId: 'c1',
      text: '人是为活着本身而活着的。',
    },
    ...patch,
  };
}

function feed(patch: Partial<Feed> = {}): Feed {
  return {
    id: 'f1',
    title: 'Latent Space',
    url: 'https://latent.space/feed',
    siteUrl: 'https://latent.space',
    iconDataUrl: null,
    intervalMin: 60,
    enabled: true,
    etag: null,
    lastModified: null,
    lastFetchedAt: 1700000000000,
    lastError: null,
    failCount: 0,
    createdAt: 1700000000000,
    ...patch,
  };
}

function feedItem(patch: Partial<FeedItem> = {}): FeedItem {
  return {
    id: 'i1000000-0000',
    feedId: 'f1',
    guid: 'g1',
    title: '一条更新',
    link: 'https://latent.space/a',
    summary: '一句摘要',
    contentHtml: '<p>条目正文</p>',
    publishedAt: 1700000100000,
    fetchedAt: 1700000100000,
    status: 'unseen',
    savedBookId: null,
    ...patch,
  };
}

/** 导入编排层的结局（默认成功入库一篇文章） */
function importOutcome(patch: Partial<ChatImportOutcome> = {}): ChatImportOutcome {
  return {
    source: 'https://x.com/a',
    status: 'imported',
    title: '如何阅读一本书',
    bookId: 'b9',
    format: 'article',
    topicName: '阅读方法',
    ...patch,
  };
}

let reported: McpToolReply[] = [];

function deps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    uiLanguage: vi.fn().mockResolvedValue('zh'),
    listBooks: vi.fn().mockResolvedValue([book()]),
    listTopics: vi.fn().mockResolvedValue([{ id: 't1', name: '余华', source: 'ai' }]),
    listIndexStatus: vi.fn().mockResolvedValue([
      { bookId: 'b1', embeddingStatus: 'done', chunked: true },
      { bookId: 'b2', embeddingStatus: 'done', chunked: true },
    ]),
    getBookRawText: vi.fn().mockResolvedValue('<p>正文第一段</p>'),
    findChunk: vi.fn().mockResolvedValue(null),
    listChapterChunks: vi.fn().mockResolvedValue([]),
    searchBooks: vi.fn().mockResolvedValue([hit()]),
    findBookBySourceUrl: vi.fn().mockResolvedValue(null),
    listFeeds: vi.fn().mockResolvedValue([feed()]),
    listFeedItems: vi.fn().mockResolvedValue([feedItem()]),
    countFeedUpdates: vi.fn().mockResolvedValue([{ feedId: 'f1', unseen: 2, today: 1 }]),
    findFeedItemsByIdPrefix: vi.fn().mockResolvedValue([feedItem()]),
    countFeedItems: vi.fn().mockResolvedValue({ total: 12, saved: 2 }),
    setFeedItemStatus: vi.fn().mockResolvedValue(undefined),
    updateFeedItemContent: vi.fn().mockResolvedValue(undefined),
    listFeedFolders: vi.fn().mockResolvedValue([]),
    listFeedItemsFetchedBetween: vi.fn().mockResolvedValue([]),
    latestFeedItemFetchedAt: vi.fn().mockResolvedValue(null),
    listDigests: vi.fn().mockResolvedValue([]),
    readDigest: vi.fn().mockResolvedValue(null),
    writeDigest: vi.fn().mockResolvedValue(undefined),
    readTopicIntro: vi.fn().mockResolvedValue(null),
    listResearchTopics: vi.fn().mockResolvedValue([]),
    listTopicSummaries: vi.fn().mockResolvedValue([]),
    refreshDueFeeds: vi.fn().mockResolvedValue(undefined),
    fetchFullContent: vi.fn().mockResolvedValue(null),
    discoverFeed: vi.fn().mockResolvedValue({ feedUrl: 'https://latent.space/feed' }),
    followFeed: vi.fn().mockResolvedValue({
      feedId: 'f9', title: 'SemiAnalysis', siteUrl: 'https://semianalysis.com', itemCount: 30,
    }),
    unfollowFeed: vi.fn().mockResolvedValue(undefined),
    listFeedDirectory: vi.fn().mockResolvedValue([
      { category: 'AI', title: 'SemiAnalysis', url: 'https://semianalysis.com/feed', desc: '半导体分析' },
    ]),
    importToBookshelf: vi.fn().mockResolvedValue([importOutcome()]),
    reportResult: vi.fn(async (reply: McpToolReply) => { reported.push(reply); }),
    ...patch,
  };
}

beforeEach(() => { reported = []; });

/** wiki 页面那两件 app 独有的依赖：app 侧从 wikiIndexStore 取索引、readFile 读单页 */
const wikiDeps = {
  listWikiPages: vi.fn().mockResolvedValue([
    {
      rel: 'concepts/工具描述即提示词.md',
      type: 'concept' as const,
      title: '工具描述即提示词',
      bookIds: ['b1'],
      relations: { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] },
      updatedAt: 1700000000000,
    },
  ]),
  readWikiPage: vi.fn().mockResolvedValue('---\nbook_ids:\n  - b1\n---\n\n工具描述即提示词。 ^ab12cd'),
};

describe('browse_topics · 批 2 已接上分发', () => {
  it('list(kind=主题) → 主题清单，按状态分组并给未归类与全库资料数', async () => {
    const result = await executeMcpTool('browse_topics', { action: 'list', kind: '主题' }, deps(wikiDeps)) as {
      groups: Array<{ status: string; topics: Array<Record<string, unknown>> }>;
      total_books: number;
    };
    expect(result.groups.map(group => group.status)).toEqual(['研究中', '待研究', '阶段完成']);
    expect(result.total_books).toBe(1);
  });

  it('read 页面 → 走 app 独有的 wiki 依赖读页面，精简档去掉段尾块 id', async () => {
    const result = await executeMcpTool(
      'browse_topics',
      { action: 'read', title: '工具描述即提示词' },
      deps(wikiDeps),
    ) as { kind: string; text: string };

    expect(wikiDeps.listWikiPages).toHaveBeenCalled();
    expect(wikiDeps.readWikiPage).toHaveBeenCalledWith('concepts/工具描述即提示词.md');
    expect(result.kind).toBe('概念');
    expect(result.text).toBe('工具描述即提示词。');
  });

  it('app 内也走同一份实现：没有 wiki 依赖时读页面直说要 app 在跑', async () => {
    await expect(executeMcpTool('browse_topics', { action: 'read', title: '随便哪页' }, deps()))
      .rejects.toThrow(/未在运行/);
  });
});

/** 关系图那一件 app 独有的依赖：app 侧用 relationMap.ts 建图，core 只拿这张窄图 */
const mapDeps = {
  getRelationMap: vi.fn().mockResolvedValue({
    nodes: [
      {
        id: 'page:concepts/工具描述即提示词.md',
        type: 'concept',
        title: '工具描述即提示词',
        available: true,
      },
      { id: 'book:b1', type: 'book', title: '活着', bookId: 'b1', available: true },
    ],
    edges: [
      {
        source: 'book:b1',
        target: 'page:concepts/工具描述即提示词.md',
        relations: [
          { source: 'page:concepts/工具描述即提示词.md', target: 'book:b1', kind: 'book' },
        ],
        conflict: false,
      },
    ],
  }),
};

describe('get_relation_map · 批 5 已接上分发', () => {
  it('不传参 → 概览：节点按类型、边按种类，并列枢纽', async () => {
    const result = await executeMcpTool('get_relation_map', { action: 'overview' }, deps(mapDeps)) as {
      nodes: { total: number };
      edges: { by_kind: Array<{ kind: string; count: number }> };
      hubs: Array<{ title: string }>;
    };

    expect(mapDeps.getRelationMap).toHaveBeenCalled();
    expect(result.nodes.total).toBe(2);
    expect(result.edges.by_kind).toEqual([{ kind: '页面挂原文', count: 1 }]);
    expect(result).not.toHaveProperty('unconnected_pages');
    expect(result.hubs.map(hub => hub.title)).toContain('工具描述即提示词');
  });

  it('传 center → 邻域子图，边写成人话', async () => {
    const result = await executeMcpTool(
      'get_relation_map',
      { action: 'neighborhood', center: '工具描述即提示词' },
      deps(mapDeps),
    ) as { center: { title: string }; edges: Array<{ kind: string; relations: string[] }> };

    expect(result.center.title).toBe('工具描述即提示词');
    expect(result.edges[0].relations).toEqual(['「工具描述即提示词」的原文书籍是「活着」']);
  });

  it('没有关系图依赖时整件拒绝，让用户先打开 app', async () => {
    await expect(executeMcpTool('get_relation_map', { action: 'overview' }, deps()))
      .rejects.toThrow(/需要 Reading app 在运行/);
  });
});

/** 验收时的现场：一个只挂原文的总结页、一个收录了资料的主题，外加重名的原文与总结页 */
const NO_RELATIONS = { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] };
const TOPIC = 'page:questions/AI编程代理与自动化开发实践.md';
const SUMMARY = 'page:sources/The Busy Brain Cure.md';
const SCALING = 'book:b634eb7aaa';
const BUSY = 'book:b9c0ffee11';
const acceptanceMap = {
  getRelationMap: vi.fn().mockResolvedValue({
    nodes: [
      { id: TOPIC, type: 'question', title: 'AI编程代理与自动化开发实践', available: true },
      { id: SUMMARY, type: 'source', title: 'The Busy Brain Cure', available: true },
      { id: SCALING, type: 'book', title: 'Scaling Laws, Honestly', bookId: 'b634eb7aaa', available: true },
      { id: BUSY, type: 'book', title: 'The Busy Brain Cure', bookId: 'b9c0ffee11', available: true },
    ],
    edges: [
      {
        // app 的图把主题页头 book_ids 记成 book，那就是收录（正文 [[book:]] 记成 link，只是引用，不算收录）
        source: SCALING,
        target: TOPIC,
        relations: [
          { source: TOPIC, target: SCALING, kind: 'book' },
        ],
        conflict: false,
      },
      {
        source: BUSY,
        target: SUMMARY,
        relations: [{ source: SUMMARY, target: BUSY, kind: 'book' }],
        conflict: false,
      },
    ],
  }),
};

describe('get_relation_map · 验收修复', () => {
  it('主题 → 原文说成「主题收录资料」，总结页挂原文仍是「页面挂原文」', async () => {
    const summary = await executeMcpTool('get_relation_map', { action: 'overview' }, deps(acceptanceMap)) as {
      edges: { by_kind: Array<{ kind: string; count: number }> };
    };
    expect(summary.edges.by_kind).toEqual([
      { kind: '页面挂原文', count: 1 },
      { kind: '主题收录资料', count: 1 },
    ]);

    const around = await executeMcpTool(
      'get_relation_map', { action: 'neighborhood', center: 'AI编程代理与自动化开发实践' }, deps(acceptanceMap),
    ) as { edges: Array<{ kind: string; relations: string[] }> };
    expect(around.edges).toEqual([{
      kind: '主题收录资料',
      count: 1,
      relations: ['「AI编程代理与自动化开发实践」主题收录了「Scaling Laws, Honestly」'],
    }]);
  });

  it('center 同名不同类型：候选带类型，原文带短 ID；短 ID 能原样传回，kind 能限定', async () => {
    const failure = await executeMcpTool(
      'get_relation_map', { action: 'neighborhood', center: 'The Busy Brain Cure' }, deps(acceptanceMap),
    ).catch(error => error as Error) as Error;
    expect(failure.message).toContain('The Busy Brain Cure（原文 b_b9c0ff）');
    expect(failure.message).toContain('The Busy Brain Cure（总结）');

    const picked = await executeMcpTool(
      'get_relation_map', { action: 'neighborhood', center: 'b_b9c0ff' }, deps(acceptanceMap),
    ) as { center: { title: string; type: string } };
    expect(picked.center).toMatchObject({ title: 'The Busy Brain Cure', type: '原文' });

    const summary = await executeMcpTool(
      'get_relation_map', { action: 'neighborhood', center: 'The Busy Brain Cure', kind: '总结页' }, deps(acceptanceMap),
    ) as { center: { title: string; type: string } };
    // 老说法「总结页」照认，节点类型统一说「总结」
    expect(summary.center).toMatchObject({ title: 'The Busy Brain Cure', type: '总结' });
  });
});

describe('browse_topics · 重名候选', () => {
  /** 两张同名总结页挂在不同原文上，外加一张名字含着它的概念页 */
  const twinPages = {
    listWikiPages: vi.fn().mockResolvedValue([
      { rel: 'sources/a.md', type: 'source' as const, title: 'The Busy Brain Cure', bookId: 'b1', relations: NO_RELATIONS },
      { rel: 'sources/b.md', type: 'source' as const, title: 'The Busy Brain Cure', bookId: 'b2', relations: NO_RELATIONS },
      { rel: 'concepts/c.md', type: 'concept' as const, title: 'The Busy Brain Cure 2', relations: NO_RELATIONS },
    ]),
    readWikiPage: vi.fn().mockResolvedValue('---\nbook_id: b2\n---\n\n第二张总结页。'),
    listBooks: vi.fn().mockResolvedValue([
      book({ id: 'b1', title: '活着' }),
      book({ id: 'b2', title: '许三观卖血记' }),
    ]),
  };

  it('title 同名不同类型先列类型；kind 限定到总结后逐个列所属，路径原样传回就能定位', async () => {
    const failure = await executeMcpTool(
      'browse_topics', { action: 'read', title: 'The Busy Brain Cure' }, deps(twinPages),
    ).catch(error => error as Error) as Error;
    expect(failure.message).toContain('The Busy Brain Cure（总结）×2');
    expect(failure.message).toContain('The Busy Brain Cure 2（概念）');

    const twins = await executeMcpTool(
      'browse_topics', { action: 'read', title: 'The Busy Brain Cure', kind: '总结页' }, deps(twinPages),
    ).catch(error => error as Error) as Error;
    expect(twins.message).toContain('匹配到 2 篇总结');
    expect(twins.message).toContain('① The Busy Brain Cure · 挂在《活着》上 · 没有关联页面 · 「第二张总结页。」 · 路径 sources/a.md');
    expect(twins.message).toContain('② The Busy Brain Cure · 挂在《许三观卖血记》上 · 没有关联页面 · 「第二张总结页。」 · 路径 sources/b.md');

    const read = await executeMcpTool(
      'browse_topics', { action: 'read', title: 'sources/b.md' }, deps(twinPages),
    ) as { title: string; path: string; text: string };
    expect(twinPages.readWikiPage).toHaveBeenCalledWith('sources/b.md');
    expect(read).toMatchObject({ path: 'sources/b.md', text: '第二张总结页。' });
  });

  it('原文同名候选带短 ID', async () => {
    const failure = await executeMcpTool('browse_topics', { action: 'read', title: '同名书' }, deps({
      listBooks: vi.fn().mockResolvedValue([
        book({ id: 'b634eb7aaa', title: '同名书' }),
        book({ id: 'b9c0ffee11', title: '同名书' }),
      ]),
    })).catch(error => error as Error) as Error;
    expect(failure.message).toContain('匹配到 2 份原文');
    expect(failure.message).toContain('短 ID b_b634eb');
    expect(failure.message).toContain('短 ID b_b9c0ff');
    expect(failure.message).not.toContain('未在运行');
  });
});

describe('check_feeds · 概览「今天」与 period=today 同口径', () => {
  it('首次拉进来的老文章不算今天：概览的 today_new 等于按 today 查出来的条数', async () => {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const todayEnd = todayStart + 24 * 60 * 60 * 1000 - 1;
    const items = [
      feedItem({ id: 'old00000', publishedAt: todayStart - 30 * 86400000, fetchedAt: todayStart + 1000 }),
      feedItem({ id: 'fresh000', publishedAt: todayStart + 2000, fetchedAt: todayStart + 3000, status: 'seen' }),
      feedItem({ id: 'undated0', publishedAt: null, fetchedAt: todayStart + 4000 }),
      feedItem({ id: 'future00', publishedAt: todayEnd + 1, fetchedAt: todayStart + 5000 }),
    ];
    const timeOf = (item: FeedItem) => item.publishedAt ?? item.fetchedAt;
    // 两个桩照 SQL 的口径在内存里数：按工具传进来的时间窗，发布时间优先
    const d = deps({
      countFeedUpdates: vi.fn(async (start: number, end: number) => [{
        feedId: 'f1',
        unseen: items.filter(item => item.status === 'unseen').length,
        today: items.filter(item => timeOf(item) >= start && timeOf(item) <= end).length,
      }]),
      listFeedItems: vi.fn(async (query: { since?: number; until?: number }) => items.filter(item =>
        (query.since == null || timeOf(item) >= query.since)
        && (query.until == null || timeOf(item) <= query.until))),
    });

    const overview = await executeMcpTool('check_feeds', { action: 'overview' }, d) as {
      categories: Array<{ category: string; feeds: Array<{ feed: string; today_new: number }> }>;
    };
    const listed = await executeMcpTool(
      'check_feeds', { action: 'list', feed: 'Latent Space', period: 'today' }, d,
    ) as { count: number };

    expect(d.countFeedUpdates).toHaveBeenCalledWith(todayStart, todayEnd);
    expect(overview.categories[0].feeds[0].today_new).toBe(2);
    expect(listed.count).toBe(overview.categories[0].feeds[0].today_new);
  });
});

describe('已下架 / 已退役的工具都落到「未知工具」', () => {
  it.each(['browse_library', 'import_article'])(
    '%s 已随工具面 V2 下架（实现还在，后面批次复用）→ 未知工具',
    async tool => {
      await expect(executeMcpTool(tool, { url: 'https://x.com/a' }, deps()))
        .rejects.toThrow(/未知工具/);
    },
  );

  it.each(['read_outline', 'revise_outline', 'present_outline', 'inspect_canvas_presentation'])(
    '%s → 未知工具',
    async tool => {
      await expect(executeMcpTool(tool, { topic_id: 't1' }, deps())).rejects.toThrow(/未知工具/);
    },
  );

  it.each(['search_library', 'read_source_context'])(
    '%s 已从对外清单下架（core 里的实现还在，等 RAG 恢复）→ 未知工具',
    async tool => {
      await expect(executeMcpTool(tool, { query: 'q' }, deps())).rejects.toThrow(/未知工具/);
    },
  );

  it('「未知工具」的文案把现在的七件都列出来，模型才知道该改调哪个', async () => {
    const failure = await executeMcpTool('delete_everything', {}, deps()).catch(e => e as Error);
    for (const tool of ALL_TOOLS) expect(failure.message).toContain(tool);
  });
});

/** 主题写入那几件 app 独有的依赖：建主题 / 改状态 / 归属 / 主题页归属 / 收录条目 / 导入 */
function topicWriting(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return deps({
    listWikiPages: vi.fn().mockResolvedValue([
      {
        rel: 'questions/余华.md',
        type: 'question' as const,
        title: '余华',
        status: '未解答',
        bookIds: ['b1'],
        // 主题的资料归属由 app 侧算好（页头 book_ids 并上正文引用），工具只读它
        materialBookIds: ['b1'],
        relations: { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] },
      },
    ]),
    createTopic: vi.fn().mockResolvedValue({ topicId: 't9', rel: 'questions/新主题.md' }),
    renameTopic: vi.fn().mockResolvedValue({ rel: 'questions/新名.md', backlinks: 2 }),
    setTopicStatus: vi.fn().mockResolvedValue(undefined),
    deleteTopic: vi.fn().mockResolvedValue({ removedPages: 1 }),
    moveBooksToTopic: vi.fn().mockResolvedValue(undefined),
    setOutputParent: vi.fn().mockResolvedValue(undefined),
    saveFeedItemAsBook: vi.fn().mockResolvedValue({ bookId: 'b5', created: true }),
    ...patch,
  });
}

describe('manage_topics · 批 3 已接上分发', () => {
  it('set_status → 界面文案映射回页头值，写在主题文件那一行', async () => {
    const d = topicWriting();
    const result = await executeMcpTool(
      'manage_topics', { action: 'set_status', topic: '余华', status: '阶段完成' }, d,
    ) as { status: string };

    expect(d.setTopicStatus).toHaveBeenCalledWith('questions/余华.md', '已回答');
    expect(result.status).toBe('阶段完成');
  });

  it('move 传原文短 ID → 归属同时落表与主题文件', async () => {
    const d = topicWriting();
    const result = await executeMcpTool(
      'manage_topics', { action: 'move', topic: '余华', items: ['b_b1'] }, d,
    ) as { results: Array<Record<string, unknown>>; topic_books: number };

    expect(d.moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['b1'],
      topicId: 't1',
      addRel: 'questions/余华.md',
      removeRels: [],
    });
    expect(result.results[0]).toMatchObject({ status: '已存在', title: '活着' });
    expect(result.topic_books).toBe(1);
  });

  it('move 传链接 → 走 app 的导入链路（原 import_article 那一条）', async () => {
    const d = topicWriting();
    const result = await executeMcpTool(
      'manage_topics', { action: 'move', topic: '余华', items: ['https://x.com/a'] }, d,
    ) as { results: Array<Record<string, unknown>> };

    expect(d.importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/a' }]);
    expect(result.results[0]).toMatchObject({ status: '已导入', title: '如何阅读一本书' });
  });

  it('delete 返回影响面：删了几篇主题页、几份原文回未归类', async () => {
    const d = topicWriting({ listBooks: vi.fn().mockResolvedValue([book({ topicId: 't1' })]) });
    const result = await executeMcpTool('manage_topics', { action: 'delete', topic: '余华' }, d) as {
      removed_topic_pages: number; books_to_uncategorized: number;
    };

    expect(d.deleteTopic).toHaveBeenCalledWith({ topicId: 't1', rel: 'questions/余华.md' });
    expect(result).toMatchObject({ removed_topic_pages: 1, books_to_uncategorized: 1 });
  });
});


/** 页面写入那几件 app 独有的依赖：建页 / 写正文 / 改页头 / 删页（语义细节在 core 的 editPage.test.ts） */
function pageWriting(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return deps({
    ...wikiDeps,
    createWikiPage: vi.fn().mockResolvedValue({ rel: 'concepts/上下文工程.md', title: '上下文工程' }),
    writeWikiPage: vi.fn().mockResolvedValue(undefined),
    writeWikiMeta: vi.fn().mockResolvedValue(undefined),
    deleteWikiPage: vi.fn().mockResolvedValue({ affected: ['活着'] }),
    setOutputParent: vi.fn().mockResolvedValue(undefined),
    ...patch,
  });
}

describe('edit_page · 批 4 已接上分发', () => {
  it('edit → 唯一命中就把整份新正文交给 app 落盘，页头原样保留', async () => {
    const d = pageWriting();
    const result = await executeMcpTool('edit_page', {
      action: 'edit',
      page: '工具描述即提示词',
      old_text: '工具描述即提示词。 ^ab12cd',
      new_text: '工具描述就是提示词。 ^ab12cd',
    }, d) as { kind: string; committed: boolean; path: string };

    expect(d.writeWikiPage).toHaveBeenCalledWith(
      'concepts/工具描述即提示词.md',
      '---\nbook_ids:\n  - b1\n---\n\n工具描述就是提示词。 ^ab12cd',
    );
    expect(result).toMatchObject({ kind: '概念页', committed: true, path: 'concepts/工具描述即提示词.md' });
  });

  it('create → 建页参数按 kind 组装好交给 app（概念页带上所属主题，books 只是正文引用）', async () => {
    const d = pageWriting({
      listWikiPages: vi.fn().mockResolvedValue([
        {
          rel: 'questions/余华.md',
          type: 'question' as const,
          title: '余华',
          relations: { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] },
        },
      ]),
    });
    const result = await executeMcpTool('edit_page', {
      action: 'create', kind: '概念页', title: '上下文工程', topic: '余华', books: ['b_b1'], body: '正文一段。',
    }, d) as { page: string };

    expect(d.createWikiPage).toHaveBeenCalledWith({
      kind: 'concept', title: '上下文工程', topic: '余华', bookIds: ['b1'], body: '正文一段。',
    });
    expect(result.page).toBe('上下文工程');
  });

  it('delete → 回哪几页的链接会悬空', async () => {
    const d = pageWriting();
    const result = await executeMcpTool('edit_page', {
      action: 'delete', page: '工具描述即提示词',
    }, d) as { affected_pages: string[] };

    expect(d.deleteWikiPage).toHaveBeenCalledWith('concepts/工具描述即提示词.md');
    expect(result.affected_pages).toEqual(['活着']);
  });

  it('校验不过就一个字都不写：正文里写了页头直接拒', async () => {
    const d = pageWriting();
    await expect(executeMcpTool('edit_page', {
      action: 'append', page: '工具描述即提示词', body: '---\nbook_id: b1\n---\n\n新的一段',
    }, d)).rejects.toThrow(/不能写 `---` 页头块/);
    expect(d.writeWikiPage).not.toHaveBeenCalled();
  });
});

describe('订阅两件走 executeMcpTool（批 1）', () => {
  it('check_feeds 不传参 → 更新概览，先让 app 拉一遍到期的源', async () => {
    const d = deps();
    const result = await executeMcpTool('check_feeds', { action: 'overview' }, d) as {
      categories: Array<{ category: string; feeds: Array<Record<string, unknown>> }>; total_unseen: number;
    };

    expect(d.refreshDueFeeds).toHaveBeenCalledWith(10000);
    expect(result.categories[0].category).toBe('未分类');
    expect(result.categories[0].feeds[0]).toMatchObject({ feed: 'Latent Space', unseen: 2, today_new: 1 });
    expect(result.total_unseen).toBe(2);
  });

  it('check_feeds 传 item → 读全文并标已看（列清单那两档不改状态）', async () => {
    const d = deps();
    const read = await executeMcpTool('check_feeds', { action: 'read', item: 'i1000000' }, d) as { text: string };
    expect(read.text).toBe('条目正文');
    expect(d.setFeedItemStatus).toHaveBeenCalledWith('i1000000-0000', 'seen');

    const listing = deps();
    await executeMcpTool('check_feeds', { action: 'list', feed: 'Latent' }, listing);
    expect(listing.setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('manage_feeds(follow) 走 app 的关注流程，返回首次拉到几条', async () => {
    const d = deps();
    const result = await executeMcpTool(
      'manage_feeds', { action: 'follow', target: 'SemiAnalysis' }, d,
    ) as { status: string; first_fetch_items: number };

    expect(d.followFeed).toHaveBeenCalledWith('https://semianalysis.com/feed');
    expect(result).toMatchObject({ status: 'followed', first_fetch_items: 30 });
  });

  it('manage_feeds(unfollow) 删源前先数清条目与已收录资料', async () => {
    const d = deps();
    const result = await executeMcpTool(
      'manage_feeds', { action: 'unfollow', feed: 'Latent Space' }, d,
    ) as { removed_items: number; kept_books: number };

    expect(d.countFeedItems).toHaveBeenCalledWith('f1');
    expect(d.unfollowFeed).toHaveBeenCalledWith('f1');
    expect(result).toMatchObject({ removed_items: 12, kept_books: 2 });
  });
});

describe('信息速递走 executeMcpTool', () => {
  it('edit_page(create, kind=速递) → 校验通过后经 app 的 writeDigest 落盘（页头由工具拼）', async () => {
    const latest = Date.now() - 60_000;
    const item = feedItem({ id: 'abcd1234-full', fetchedAt: latest, publishedAt: latest });
    const d = deps({
      listFeedFolders: vi.fn().mockResolvedValue([{ id: 'd1', name: 'AI科技', position: 0 }]),
      latestFeedItemFetchedAt: vi.fn().mockResolvedValue(latest),
      listFeedItemsFetchedBetween: vi.fn().mockResolvedValue([item]),
      findFeedItemsByIdPrefix: vi.fn().mockResolvedValue([item]),
    });
    const result = await executeMcpTool('edit_page', {
      action: 'create',
      kind: '速递',
      body: '今天就一条[[feed:abcd1234]]。\n\n## AI科技\n还是这一条[[feed:abcd1234]]。',
    }, d) as { overwritten: boolean };

    expect(result.overwritten).toBe(false);
    const [, text] = (d.writeDigest as ReturnType<typeof vi.fn>).mock.calls[0] as [string, string];
    expect(text).toMatch(/^---\nkind: digest\n/);
    expect(text).toContain('[[feed:abcd1234-full]]');
  });

  it('check_feeds(action=digest_material) → 素材档，不改任何条目状态', async () => {
    const d = deps();
    const result = await executeMcpTool('check_feeds', { action: 'digest_material' }, d) as { groups: unknown[]; rules: string[] };
    expect(result.groups).toEqual([]);
    expect(result.rules.length).toBeGreaterThan(0);
    expect(d.setFeedItemStatus).not.toHaveBeenCalled();
  });
});

describe('handleMcpToolCall · 回执', () => {
  it('工具跑通 → ok:true + 结果', async () => {
    await handleMcpToolCall({ id: 3, tool: 'check_feeds', args: { action: 'overview' } }, deps());
    expect(reported[0]).toMatchObject({ id: 3, ok: true });
    expect(reported[0].result).toMatchObject({ total_feeds: 1 });
  });

  it('工具抛错 → ok:false + 错误信息，不往外抛', async () => {
    await handleMcpToolCall({ id: 4, tool: 'manage_topics', args: {} }, deps());
    expect(reported[0]).toMatchObject({ id: 4, ok: false });
    expect(reported[0].error).toContain('action');
  });

  it('未知工具 → ok:false，并列出可用工具', async () => {
    await handleMcpToolCall({ id: 5, tool: 'delete_everything', args: {} }, deps());
    expect(reported[0].ok).toBe(false);
    expect(reported[0].error).toContain('browse_topics');
  });

  it('payload 缺 id / tool → 忽略，不回执', async () => {
    const d = deps();
    await handleMcpToolCall({ tool: 'browse_topics' }, d);
    await handleMcpToolCall({ id: 1 }, d);
    await handleMcpToolCall(null, d);
    expect(reported).toHaveLength(0);
  });
});

describe('handleMcpToolCall · tools/list（云端中转）', () => {
  it('按界面语言回工具清单，与 packages/mcp 的 listTools 一致', async () => {
    for (const lang of ['zh', 'en'] as const) {
      reported = [];
      const d = deps({ uiLanguage: vi.fn().mockResolvedValue(lang) });
      await handleMcpToolCall({ id: 9, method: 'tools/list', tool: '', args: {} }, d);
      expect(reported[0]).toMatchObject({ id: 9, ok: true });
      expect(reported[0].result).toEqual(await listTools(d));
      expect((reported[0].result as { tools: { name: string }[] }).tools.map(tool => tool.name)).toEqual(ALL_TOOLS);
    }
  });

  it('不带 method 的老形状照旧按 tools/call 走', async () => {
    await handleMcpToolCall({ id: 10, tool: 'check_feeds', args: { action: 'overview' } }, deps());
    expect(reported[0]).toMatchObject({ id: 10, ok: true });
    expect(reported[0].result).toMatchObject({ total_feeds: 1 });
  });
});
