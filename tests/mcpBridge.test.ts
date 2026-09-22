/**
 * MCP 工具调用 · app 侧执行端（工具面 V2 · 批 1）
 *
 * 覆盖：
 *   - 订阅两件已接上（批 1）：check_feeds 三档与 manage_feeds 四动作都从这条分发路径走得通，
 *     app 侧独有的那几件能力（拉新、抓全文、关注、取关）由桩顶上
 *   - browse_topics 已接上（批 2）：四档走得通，wiki 页面那两件 app 独有的依赖接到了索引与读盘
 *   - 还没接线的三件回「还在开发中 · 批 N」，并明说不要改用别的工具替代——不给这句话模型会
 *     转头拿别的工具凑答案
 *   - 已下架 / 已退役的工具（browse_library、import_article、大纲与画布那几件）落到「未知
 *     工具」，文案里列出现在的六件
 *   - importArticle 的实现原样留着（批 3 由 manage_topics(move) 复用）：成功路径、入参非法、
 *     已存在的 URL、失败带下一步。它已不在分发表里，这几条直接调函数验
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
  importArticle,
  type McpToolDeps,
  type McpToolReply,
} from '../src/services/mcpBridgeService';
import type { Book } from '../src/types/book';
import type { NormalizedSearchResult } from '../src/services/search/types';
import type { ChatImportOutcome } from '../src/services/chatImportService';
import type { Feed, FeedItem } from '../src/services/feed/types';

/** 对外六件，顺序同 core 的 defs.ts */
const SIX_TOOLS = [
  'check_feeds', 'manage_feeds',
  'browse_topics', 'manage_topics', 'edit_page',
  'get_relation_map',
];

/** 还没接线的三件（批 3–5） */
const PENDING_TOOLS = ['manage_topics', 'edit_page', 'get_relation_map'];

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

describe('还没接线的三件都进了分发（批 3–5）', () => {
  it.each(PENDING_TOOLS)('%s → 如实说还在开发中，不是「未知工具」', async tool => {
    await expect(executeMcpTool(tool, {}, deps())).rejects.toThrow(/还在开发中/);
    await expect(executeMcpTool(tool, {}, deps())).rejects.toThrow(new RegExp(tool));
  });

  it('报错里带批次号，并明说不要改用别的工具替代', async () => {
    await expect(executeMcpTool('edit_page', {}, deps()))
      .rejects.toThrow(/批 4[\s\S]*不要改用别的工具替代/);
  });
});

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
  it('不传参 → 主题总览，按状态分组并给未归类与全库资料数', async () => {
    const result = await executeMcpTool('browse_topics', {}, deps(wikiDeps)) as {
      groups: Array<{ status: string; topics: Array<Record<string, unknown>> }>;
      total_books: number;
    };
    expect(result.groups.map(group => group.status)).toEqual(['研究中', '待研究', '阶段完成']);
    expect(result.total_books).toBe(1);
  });

  it('传 page → 走 app 独有的 wiki 依赖读页面，精简档去掉段尾块 id', async () => {
    const result = await executeMcpTool(
      'browse_topics',
      { page: '工具描述即提示词' },
      deps(wikiDeps),
    ) as { type: string; text: string };

    expect(wikiDeps.listWikiPages).toHaveBeenCalled();
    expect(wikiDeps.readWikiPage).toHaveBeenCalledWith('concepts/工具描述即提示词.md');
    expect(result.type).toBe('概念');
    expect(result.text).toBe('工具描述即提示词。');
  });

  it('app 内也走同一份实现：没有 wiki 依赖时读页面直说要 app 在跑', async () => {
    await expect(executeMcpTool('browse_topics', { page: '随便哪页' }, deps()))
      .rejects.toThrow(/未在运行/);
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

  it('「未知工具」的文案把现在的六件都列出来，模型才知道该改调哪个', async () => {
    const failure = await executeMcpTool('delete_everything', {}, deps()).catch(e => e as Error);
    for (const tool of SIX_TOOLS) expect(failure.message).toContain(tool);
  });
});

describe('importArticle · 批 3 由 manage_topics(move) 复用的实现', () => {
  it('导入成功 → 只报 url / 书名 / book_id / status，不带正文与主题', async () => {
    const importToBookshelf = vi.fn().mockResolvedValue([importOutcome({ summary: '一段摘要' })]);
    const result = await importArticle(
      { url: 'https://x.com/a' },
      deps({ importToBookshelf }),
    ) as Record<string, unknown>;

    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/a' }]);
    expect(result).toMatchObject({
      url: 'https://x.com/a', status: 'imported', book_id: 'b9', title: '如何阅读一本书',
    });
    expect(result).not.toHaveProperty('topic');
    expect(result).not.toHaveProperty('summary');
  });

  it('这个 URL 已经在书库里 → 报已有那本的 book_id，不再导一遍', async () => {
    const importToBookshelf = vi.fn();
    const existing = book({ id: 'b7', title: '旧文章', topicId: 't1' });
    const result = await importArticle({ url: 'https://x.com/a' }, deps({
      findBookBySourceUrl: vi.fn().mockResolvedValue(existing),
      importToBookshelf,
    })) as { status: string; book_id: string; title: string };

    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'exists', book_id: 'b7', title: '旧文章' });
  });

  it('导入链路自己判重（duplicate）→ 同样带上 book_id 与「多久以前导的」', async () => {
    const result = await importArticle({ url: 'https://x.com/a' }, deps({
      importToBookshelf: vi.fn().mockResolvedValue([
        importOutcome({ status: 'duplicate', bookId: 'b8', importedAgo: '3 天前' }),
      ]),
    })) as { status: string; book_id: string; imported_ago: string };

    expect(result).toMatchObject({ status: 'exists', book_id: 'b8', imported_ago: '3 天前' });
  });

  it('转写 / 后台中 → 带 book_id 并让模型过一会儿再查', async () => {
    const transcribing = await importArticle({ url: 'https://x.com/a' }, deps({
      importToBookshelf: vi.fn().mockResolvedValue([importOutcome({ status: 'transcribing' })]),
    })) as { status: string; book_id: string; note: string };

    expect(transcribing).toMatchObject({ status: 'transcribing', book_id: 'b9' });
    expect(transcribing.note).toContain('转写');
  });

  it('抓取失败 → error_code + reason，reason 里给下一步动作', async () => {
    const result = await importArticle({ url: 'https://x.com/a' }, deps({
      importToBookshelf: vi.fn().mockResolvedValue([
        importOutcome({ status: 'failed', bookId: undefined, errorCode: 'FETCH_FAILED', reason: '抓取失败' }),
      ]),
    })) as { status: string; error_code: string; reason: string };

    expect(result.status).toBe('failed');
    expect(result.error_code).toBe('FETCH_FAILED');
    expect(result.reason).toContain('抓取失败');
    expect(result.reason).toContain('浏览器插件');
  });

  it('缺 url / 不是网址 → 报错且不执行导入', async () => {
    const importToBookshelf = vi.fn();
    const d = deps({ importToBookshelf });
    await expect(importArticle({}, d)).rejects.toThrow('缺少 url 参数');
    await expect(importArticle({ url: '/tmp/a.pdf' }, d)).rejects.toThrow(/http/);
    expect(importToBookshelf).not.toHaveBeenCalled();
  });
});

describe('订阅两件走 executeMcpTool（批 1）', () => {
  it('check_feeds 不传参 → 更新概览，先让 app 拉一遍到期的源', async () => {
    const d = deps();
    const result = await executeMcpTool('check_feeds', {}, d) as {
      feeds: Array<Record<string, unknown>>; total_unseen: number;
    };

    expect(d.refreshDueFeeds).toHaveBeenCalledWith(10000);
    expect(result.feeds[0]).toMatchObject({ feed: 'Latent Space', unseen: 2, today_new: 1 });
    expect(result.total_unseen).toBe(2);
  });

  it('check_feeds 传 item → 读全文并标已看（列清单那两档不改状态）', async () => {
    const d = deps();
    const read = await executeMcpTool('check_feeds', { item: 'i1000000' }, d) as { text: string };
    expect(read.text).toBe('条目正文');
    expect(d.setFeedItemStatus).toHaveBeenCalledWith('i1000000-0000', 'seen');

    const listing = deps();
    await executeMcpTool('check_feeds', { feed: 'Latent' }, listing);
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

describe('handleMcpToolCall · 回执', () => {
  it('工具跑通 → ok:true + 结果', async () => {
    await handleMcpToolCall({ id: 3, tool: 'check_feeds', args: {} }, deps());
    expect(reported[0]).toMatchObject({ id: 3, ok: true });
    expect(reported[0].result).toMatchObject({ total_feeds: 1 });
  });

  it('工具抛错 → ok:false + 错误信息，不往外抛', async () => {
    await handleMcpToolCall({ id: 4, tool: 'manage_topics', args: {} }, deps());
    expect(reported[0]).toMatchObject({ id: 4, ok: false });
    expect(reported[0].error).toContain('还在开发中');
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
