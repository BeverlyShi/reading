/**
 * MCP 工具调用 · app 侧执行端（MCP 接入批次 1）
 *
 * 覆盖：
 *   - 唯一读工具 browse_library 的分发与三档出参形状
 *   - 大纲 / 画布相关工具已退役、search_library / read_source_context 已下架：落到「未知工具」
 *   - 唯一写工具 import_article：成功路径、入参非法、已存在的 URL、失败带下一步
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
    getBookRawText: vi.fn().mockResolvedValue('<p>正文第一段</p>'),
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
  it('不带参数时给主题总览 + 未归类那一档，字段对外语义化', async () => {
    const books = [
      book({ id: 'b1', createdAt: 100 }),
      book({ id: 'b2', title: '许三观卖血记', createdAt: 300, format: 'article', sourceUrl: 'https://x.com/a' }),
    ];
    const result = await executeMcpTool('browse_library', {}, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as {
      total_books: number;
      topics: Array<Record<string, unknown>>;
      uncategorized: Record<string, unknown>;
    };

    expect(result.total_books).toBe(2);
    expect(result.topics).toEqual([{ topic_id: 't1', name: '余华', books: 0 }]);
    expect(result.uncategorized).toMatchObject({ topic_id: 'uncategorized', books: 2 });
  });

  it('传 topic_id 列书单，传 book_id 直接给原文（不碰索引）', async () => {
    const books = [
      book({ id: 'b1', title: '活着', topicId: 't1' }),
      book({ id: 'b2', title: '许三观卖血记', format: 'article', sourceUrl: 'https://x.com/a' }),
    ];
    const d = deps({ listBooks: vi.fn().mockResolvedValue(books) });

    const list = await executeMcpTool('browse_library', { topic_id: 't1' }, d) as {
      book_count: number; books: Array<{ book_id: string; status: string }>;
    };
    expect(list.book_count).toBe(1);
    expect(list.books[0]).toMatchObject({ book_id: 'b1', status: '正常' });

    const raw = await executeMcpTool('browse_library', { book_id: 'b2' }, d) as {
      text: string; has_more: boolean; total_chars: number;
    };
    expect(raw.text).toBe('正文第一段');
    expect(raw.total_chars).toBe(5);
    expect(raw.has_more).toBe(false);
  });
});


describe('import_article', () => {
  it('导入成功 → 只报 url / 书名 / book_id / status，不带正文与主题', async () => {
    const importToBookshelf = vi.fn().mockResolvedValue([importOutcome({ summary: '一段摘要' })]);
    const result = await executeMcpTool(
      'import_article',
      { url: 'https://x.com/a' },
      deps({ importToBookshelf }),
    ) as Record<string, unknown>;

    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/a' }]);
    expect(result).toMatchObject({
      url: 'https://x.com/a', status: 'imported', book_id: 'b9', title: '如何阅读一本书',
    });
    expect(result).not.toHaveProperty('topic');
    expect(result).not.toHaveProperty('summary');
    expect(result.note).toContain('browse_library');
  });

  it('topic_hint 已下线：传了也只当没传，不再有 topic_hint_note', async () => {
    const result = await executeMcpTool(
      'import_article',
      { url: 'https://x.com/a', topic_hint: '阅读' },
      deps(),
    ) as Record<string, unknown>;

    expect(result).not.toHaveProperty('topic_hint_note');
  });

  it('这个 URL 已经在书库里 → 报已有那本的 book_id，不再导一遍', async () => {
    const importToBookshelf = vi.fn();
    const existing = book({ id: 'b7', title: '旧文章', topicId: 't1' });
    const result = await executeMcpTool('import_article', { url: 'https://x.com/a' }, deps({
      findBookBySourceUrl: vi.fn().mockResolvedValue(existing),
      importToBookshelf,
    })) as { status: string; book_id: string; title: string; note: string };

    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'exists', book_id: 'b7', title: '旧文章' });
    expect(result.note).toContain('browse_library');
  });

  it('导入链路自己判重（duplicate）→ 同样带上 book_id 与「多久以前导的」', async () => {
    const result = await executeMcpTool('import_article', { url: 'https://x.com/a' }, deps({
      importToBookshelf: vi.fn().mockResolvedValue([
        importOutcome({ status: 'duplicate', bookId: 'b8', importedAgo: '3 天前' }),
      ]),
    })) as { status: string; book_id: string; imported_ago: string };

    expect(result).toMatchObject({ status: 'exists', book_id: 'b8', imported_ago: '3 天前' });
  });

  it('转写 / 后台中 → 带 book_id 并让模型过一会儿再查', async () => {
    const transcribing = await executeMcpTool('import_article', { url: 'https://x.com/a' }, deps({
      importToBookshelf: vi.fn().mockResolvedValue([importOutcome({ status: 'transcribing' })]),
    })) as { status: string; book_id: string; note: string };

    expect(transcribing).toMatchObject({ status: 'transcribing', book_id: 'b9' });
    expect(transcribing.note).toContain('browse_library');
  });

  it('抓取失败 → error_code + reason，reason 里给下一步动作', async () => {
    const result = await executeMcpTool('import_article', { url: 'https://x.com/a' }, deps({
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
    await expect(executeMcpTool('import_article', {}, d)).rejects.toThrow('缺少 url 参数');
    await expect(executeMcpTool('import_article', { url: '/tmp/a.pdf' }, d)).rejects.toThrow(/http/);
    expect(importToBookshelf).not.toHaveBeenCalled();
  });
});

describe('已退役 / 已下架的工具都落到「未知工具」', () => {
  // 这几件工具整条线下线：core 的定义已删，分发表里也没有它们，落到 default 分支报「未知工具」。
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
