/**
 * MCP 工具调用 · app 侧执行端（MCP 接入批次 1）
 *
 * 覆盖：
 *   - 只读工具的分发与出参形状（逛书库 / 跨书检索 / 读命中上下文）
 *   - 大纲 / 画布相关工具已退役：落到「未知工具」
 *   - 一件写入工具（导入文章）：成功路径、入参非法、已存在的 URL
 *   - 结果回传：执行成功回 ok:true + result
 *   - 错误回传：参数缺失、未知工具都回 ok:false + 说明，不把异常抛给监听器
 *   - payload 不合法（缺 id / tool）时不回执、不炸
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
import type { Book } from '../src/types/book';
import type { NormalizedSearchResult } from '../src/services/agentV2/protocol';
import type { ChatImportOutcome } from '../src/services/chatImportService';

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
    findChunk: vi.fn().mockResolvedValue(null),
    listChapterChunks: vi.fn().mockResolvedValue([]),
    searchBooks: vi.fn().mockResolvedValue([hit()]),
    findBookBySourceUrl: vi.fn().mockResolvedValue(null),
    importToBookshelf: vi.fn().mockResolvedValue([importOutcome()]),
    reportResult: vi.fn(async (reply: McpToolReply) => { reported.push(reply); }),
    ...patch,
  };
}

beforeEach(() => { reported = []; });

describe('browse_library', () => {
  it('不带参数时给主题总览 + 最近导入的书，字段对外语义化', async () => {
    const books = [
      book({ id: 'b1', createdAt: 100 }),
      book({ id: 'b2', title: '许三观卖血记', createdAt: 300, format: 'article', sourceUrl: 'https://x.com/a' }),
    ];
    const result = await executeMcpTool('browse_library', {}, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as {
      total_books: number;
      topics: Array<Record<string, unknown>>;
      recent_books: Array<Record<string, unknown>>;
    };

    expect(result.total_books).toBe(2);
    expect(result.topics).toEqual([{ topic_id: 't1', name: '余华', books: 0, source: 'ai' }]);
    expect(result.recent_books.map(b => b.book_id)).toEqual(['b2', 'b1']);
    expect(result.recent_books[0]).toMatchObject({
      title: '许三观卖血记',
      type: 'article',
      source_url: 'https://x.com/a',
      index_status: '可搜',
    });
    expect(result.recent_books[0].imported_at).toBe(new Date(300).toISOString());
  });

  it('带 query 时走 find_books 的匹配口径，limit 夹在上限内', async () => {
    const books = [book({ id: 'b1', title: '活着' }), book({ id: 'b2', title: '许三观卖血记' })];
    const result = await executeMcpTool('browse_library', { query: '余华 活着', limit: 999 }, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as { matched: number; books: Array<{ book_id: string }> };

    expect(result.matched).toBe(1);
    expect(result.books[0].book_id).toBe('b1');
  });
});

describe('search_library', () => {
  it('把书库全集喂给检索执行体，出参含书名、章节、名次', async () => {
    const searchBooks = vi.fn().mockResolvedValue([hit()]);
    const result = await executeMcpTool('search_library', { query: '活着的意义' }, deps({ searchBooks })) as {
      searched_books: number;
      passages: Array<Record<string, unknown>>;
    };

    const input = searchBooks.mock.calls[0][0];
    expect(input.action.query).toBe('活着的意义');
    expect(input.action.targetRefs).toEqual(['book:b1']);
    expect(input.searchableBookIds).toEqual(['b1']);
    expect(result.searched_books).toBe(1);
    expect(result.passages[0]).toMatchObject({
      rank: 1,
      // chunk_id 原样透出：read_source_context 靠它接力，断了模型就读不到上下文
      chunk_id: 'c1',
      book_id: 'b1',
      book_title: '活着',
      chapter: '第三章',
      quotable: true,
    });
  });

  it('限定 book_ids 时只搜这几本，单条正文超长截断', async () => {
    const long = 'あ'.repeat(3000);
    const searchBooks = vi.fn().mockResolvedValue([hit({ snippet: long })]);
    const result = await executeMcpTool(
      'search_library',
      { query: 'q', book_ids: ['b1', 'nope'] },
      deps({ searchBooks }),
    ) as { passages: Array<{ text: string }> };

    expect(searchBooks.mock.calls[0][0].searchableBookIds).toEqual(['b1']);
    expect(result.passages[0].text.length).toBe(2001); // 2000 字 + 省略号
  });

  it('book_ids 全部不在书库里 → 报错而不是全库乱搜', async () => {
    const searchBooks = vi.fn();
    await expect(
      executeMcpTool('search_library', { query: 'q', book_ids: ['zzz'] }, deps({ searchBooks })),
    ).rejects.toThrow(/browse_library/);
    expect(searchBooks).not.toHaveBeenCalled();
  });
});

describe('read_source_context', () => {
  it('按 chunk_id 取同章相邻块，命中块被标出来', async () => {
    const chunks = [0, 1, 2].map(seq => ({
      id: `c${seq}`, bookId: 'b1', chapterChunkId: 'ch1', seq, text: `第${seq}块`, chapterTitle: '第三章',
    }));
    const result = await executeMcpTool('read_source_context', { chunk_id: 'c1' }, deps({
      findChunk: vi.fn(async (id: string) => chunks.find(c => c.id === id) ?? null),
      listChapterChunks: vi.fn().mockResolvedValue(chunks),
    })) as { book_title: string; chapter: string; position: string; text: string };

    expect(result.book_title).toBe('活着');
    expect(result.chapter).toBe('第三章');
    expect(result.position).toContain('命中块为第 2 块');
    expect(result.text).toBe('第0块\n\n>>>\n第1块\n<<<\n\n第2块');
  });

  it('chunk_id 查不到 → 报错并指回 search_library', async () => {
    await expect(executeMcpTool('read_source_context', { chunk_id: 'zzz' }, deps()))
      .rejects.toThrow(/search_library/);
  });
});

describe('import_article', () => {
  it('导入成功 → 报书 id、书名与归入的主题', async () => {
    const importToBookshelf = vi.fn().mockResolvedValue([importOutcome()]);
    const result = await executeMcpTool(
      'import_article',
      { url: 'https://x.com/a', topic_hint: '阅读' },
      deps({ importToBookshelf }),
    ) as { status: string; book_id: string; title: string; topic: string; topic_hint_note: string };

    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/a' }]);
    expect(result).toMatchObject({
      status: 'imported', book_id: 'b9', title: '如何阅读一本书', topic: '阅读方法',
    });
    // topic_hint 收下但不生效，出参里明说，不让 Claude 以为归类听它的
    expect(result.topic_hint_note).toContain('未生效');
  });

  it('这个 URL 已经在书库里 → 报已有那本，不再导一遍', async () => {
    const importToBookshelf = vi.fn();
    const existing = book({ id: 'b7', title: '旧文章', topicId: 't1' });
    const result = await executeMcpTool('import_article', { url: 'https://x.com/a' }, deps({
      findBookBySourceUrl: vi.fn().mockResolvedValue(existing),
      importToBookshelf,
    })) as { status: string; book_id: string; title: string; topic_id: string };

    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'exists', book_id: 'b7', title: '旧文章', topic_id: 't1' });
  });

  it('缺 url / 不是网址 → 报错且不执行导入', async () => {
    const importToBookshelf = vi.fn();
    const d = deps({ importToBookshelf });
    await expect(executeMcpTool('import_article', {}, d)).rejects.toThrow('缺少 url 参数');
    await expect(executeMcpTool('import_article', { url: '/tmp/a.pdf' }, d)).rejects.toThrow(/http/);
    expect(importToBookshelf).not.toHaveBeenCalled();
  });
});

describe('大纲 / 画布呈现 · 已退役（知识库改造 · 批0b）', () => {
  // 这几件工具整条线下线：core 的定义已删，分发表里也没有它们，落到 default 分支报「未知工具」。
  it.each(['read_outline', 'revise_outline', 'present_outline', 'inspect_canvas_presentation'])(
    '%s → 未知工具',
    async tool => {
      await expect(executeMcpTool(tool, { topic_id: 't1' }, deps())).rejects.toThrow(/未知工具/);
    },
  );

  it('四件画布资产工具同样下线', async () => {
    for (const tool of [
      'upsert_canvas_asset_draft', 'preview_canvas_asset_draft',
      'publish_canvas_asset', 'inspect_canvas_asset_review',
    ]) {
      await expect(executeMcpTool(tool, {}, deps())).rejects.toThrow(/未知工具/);
    }
  });
});

describe('handleMcpToolCall · 回执', () => {
  it('执行成功 → ok:true + result', async () => {
    const d = deps();
    await handleMcpToolCall({ id: 3, tool: 'browse_library', args: {} }, d);
    expect(reported).toHaveLength(1);
    expect(reported[0].id).toBe(3);
    expect(reported[0].ok).toBe(true);
    expect((reported[0].result as { total_books: number }).total_books).toBe(1);
  });

  it('工具抛错 → ok:false + 错误信息，不往外抛', async () => {
    const d = deps({ listBooks: vi.fn().mockRejectedValue(new Error('数据库炸了')) });
    await handleMcpToolCall({ id: 4, tool: 'browse_library', args: {} }, d);
    expect(reported[0]).toMatchObject({ id: 4, ok: false, error: '数据库炸了' });
  });

  it('未知工具 → ok:false，并列出可用工具', async () => {
    await handleMcpToolCall({ id: 5, tool: 'delete_everything', args: {} }, deps());
    expect(reported[0].ok).toBe(false);
    expect(reported[0].error).toContain('browse_library');
  });

  it('payload 缺 id / tool → 忽略，不回执', async () => {
    const d = deps();
    await handleMcpToolCall({ tool: 'browse_library' }, d);
    await handleMcpToolCall({ id: 1 }, d);
    await handleMcpToolCall(null, d);
    expect(reported).toHaveLength(0);
  });
});
