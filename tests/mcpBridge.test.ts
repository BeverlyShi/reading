/**
 * MCP 工具调用 · app 侧执行端（工具面 V2 · 批 0）
 *
 * 覆盖：
 *   - 六件工具都进了分发：批 0 还没接线，一律回「还在开发中 · 批 N」，并明说不要改用别的
 *     工具替代——不给这句话模型会转头拿别的工具凑答案
 *   - 已下架 / 已退役的工具（browse_library、import_article、大纲与画布那几件）落到「未知
 *     工具」，文案里列出现在的六件
 *   - importArticle 的实现原样留着（批 3 由 manage_topics(move) 复用）：成功路径、入参非法、
 *     已存在的 URL、失败带下一步。它已不在分发表里，这几条直接调函数验
 *   - 错误回传：工具抛错、未知工具都回 ok:false + 说明，不把异常抛给监听器
 *   - payload 不合法（缺 id / tool）时不回执、不炸
 *
 * ok:true 那条回执路径本批没有工具能走到（六件全是 pending），等批 1 的 check_feeds 接上再补。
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

/** 对外六件，顺序同 core 的 defs.ts */
const SIX_TOOLS = [
  'check_feeds', 'manage_feeds',
  'browse_topics', 'manage_topics', 'edit_page',
  'get_relation_map',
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

describe('六件工具都进了分发（批 0 只挂骨架）', () => {
  it.each(SIX_TOOLS)('%s → 如实说还在开发中，不是「未知工具」', async tool => {
    await expect(executeMcpTool(tool, {}, deps())).rejects.toThrow(/还在开发中/);
    await expect(executeMcpTool(tool, {}, deps())).rejects.toThrow(new RegExp(tool));
  });

  it('报错里带批次号，并明说不要改用别的工具替代', async () => {
    await expect(executeMcpTool('edit_page', {}, deps()))
      .rejects.toThrow(/批 4[\s\S]*不要改用别的工具替代/);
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

describe('handleMcpToolCall · 回执', () => {
  it('工具抛错 → ok:false + 错误信息，不往外抛', async () => {
    await handleMcpToolCall({ id: 4, tool: 'browse_topics', args: {} }, deps());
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
