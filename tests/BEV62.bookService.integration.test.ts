/**
 * BEV-62 — bookService 触发时机集成测试（G7）
 *
 * 覆盖验收标准：
 *   AC1 — 三种格式在正确时机调用 enqueueLightweightAi
 *       - EPUB：deepParse 完成后入队，种子文本 = seedText
 *       - PDF：deepParse 完成后入队，种子文本 = rawText 前 1500 字
 *       - Article：quickParse 完成后立即入队，种子文本 = rawText 全文
 *   AC4 — onLightweightAiDone 回调被正确传递
 *
 * 通过 mock lightweightAiService 模块捕获 enqueueLightweightAi 的调用参数。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock（vi.mock 自动提升到文件顶部） ────────────────────────────────────────

vi.mock('../src/services/env', () => ({ isTauri: () => true }));

const dbExecute = vi.fn().mockResolvedValue(undefined);
const dbSelect  = vi.fn().mockResolvedValue([]); // 无重复书
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
}));

vi.mock('../src/services/fileService', () => ({
  getFileName: (p: string) => p.split('/').pop() ?? p,
}));

const mockQuickParse = vi.fn();
const mockDeepParse  = vi.fn();
vi.mock('../src/services/parsers', () => ({
  getParser: () => ({
    quickParse: (...args: unknown[]) => mockQuickParse(...args),
    deepParse:  (...args: unknown[]) => mockDeepParse(...args),
  }),
}));

// lightweightAiService 部分 mock：只替换 enqueueLightweightAi，保留其他导出
const mockEnqueue = vi.fn();
vi.mock('../src/services/lightweightAiService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/lightweightAiService')>();
  return { ...actual, enqueueLightweightAi: (...args: unknown[]) => mockEnqueue(...args) };
});

// ── 导入被测模块 ──────────────────────────────────────────────────────────────

import { importBook } from '../src/services/bookService';
import type { ParseSource } from '../src/services/parsers/base';

// ── 辅助 ─────────────────────────────────────────────────────────────────────

function pathSource(p: string): ParseSource {
  return { type: 'path', path: p };
}

async function flushAsync(ticks = 10): Promise<void> {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

const BASE_PARSE = {
  author: '作者', language: 'zh', coverData: null, toc: [],
};

// ═══════════════════════════════════════════════════════════════════════════════
// G7 — bookService.importBook 触发时机（AC1 / AC4）
// ═══════════════════════════════════════════════════════════════════════════════

describe('G7 — bookService.importBook: enqueueLightweightAi 触发时机', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]); // 无重复书
  });

  it('AC1 — Article：quickParse 完成后立即入队（不等 deepParse）', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: '测试文章', format: 'article',
      rawText: '这是文章全文内容，用于种子文本。',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 });

    await importBook(pathSource('https://example.com/article'));

    // importBook 同步返回时，Article 已入队
    expect(mockEnqueue).toHaveBeenCalledOnce();
    const [bookId, seedText] = mockEnqueue.mock.calls[0] as [string, string];
    expect(typeof bookId).toBe('string');
    expect(seedText).toBe('这是文章全文内容，用于种子文本。');
  });

  it('AC1 — Article：quickParse 无 rawText 时不入队', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: '测试文章', format: 'article',
      // rawText 未设置
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 });

    await importBook(pathSource('https://example.com/article'));

    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('AC1 — PDF：quickParse 后不立即入队，deepParse 完成后才入队', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: 'PDF 书', format: 'pdf',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 10000, rawText: 'X'.repeat(3000) });

    await importBook(pathSource('/docs/book.pdf'));

    // importBook 返回时 deepParse 尚未完成（fire-and-forget）
    expect(mockEnqueue).not.toHaveBeenCalled();

    await flushAsync(15);

    expect(mockEnqueue).toHaveBeenCalledOnce();
  });

  it('AC1 — PDF（BEV-189）：种子文本带书名/作者前缀 + rawText 前 1500 字', async () => {
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: 'PDF', format: 'pdf' });
    mockDeepParse.mockResolvedValue({ totalChars: 10000, rawText: 'Y'.repeat(3000) });

    await importBook(pathSource('/docs/book.pdf'));
    await flushAsync(15);

    const [, seedText] = mockEnqueue.mock.calls[0] as [string, string];
    expect(seedText).toBe(`书名：PDF\n作者：作者\n正文节选：\n${'Y'.repeat(1500)}`);
  });

  it('AC1 — EPUB（BEV-189 一段式）：quickParse 不入队，deepParse 完成后用「目录+前言」联合种子入队', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: 'EPUB 书', format: 'epub',
      seedText: '书名：EPUB 书\n作者：作者\n目录：引言、第一章、第二章',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 50000, introText: '这是前言正文内容。' });

    await importBook(pathSource('/books/novel.epub'));

    // 一段式：importBook 同步返回时不入队
    expect(mockEnqueue).not.toHaveBeenCalled();

    await flushAsync(15);

    expect(mockEnqueue).toHaveBeenCalledOnce();
    const [, seedText] = mockEnqueue.mock.calls[0] as [string, string];
    expect(seedText).toContain('书名：EPUB 书');
    expect(seedText).toContain('章节内容：这是前言正文内容。');
  });

  it('EPUB quickParse 无 seedText（纯空书）时不入队', async () => {
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: 'EPUB', format: 'epub' }); // 无 seedText
    mockDeepParse.mockResolvedValue({ totalChars: 50000 });

    await importBook(pathSource('/books/novel.epub'));
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('EPUB 无 introText 时：退化为仅目录种子文本，仍只入队一次', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: 'EPUB', format: 'epub',
      seedText: '书名：EPUB\n目录：第一章',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 50000, seedText: '第一章正文…' });

    await importBook(pathSource('/books/novel.epub'));
    await flushAsync(15);

    expect(mockEnqueue).toHaveBeenCalledOnce();
    const [, seedText] = mockEnqueue.mock.calls[0] as [string, string];
    expect(seedText).toBe('书名：EPUB\n目录：第一章');
  });

  it('扫描版 PDF（BEV-189 分支B）：书名低信息量 → 不入队，留未归类', async () => {
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: '扫描件_2024', format: 'pdf' });
    mockDeepParse.mockResolvedValue({ totalChars: 0, scanError: 'SCANNED_PDF' });

    await importBook(pathSource('/docs/scanned.pdf'));
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('扫描版 PDF（BEV-189 分支A）：书名有意义 → 用书名兜底种子入队', async () => {
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: '万历十五年', format: 'pdf' });
    mockDeepParse.mockResolvedValue({ totalChars: 0, scanError: 'SCANNED_PDF' });

    await importBook(pathSource('/docs/wanli.pdf'));
    await flushAsync(15);

    expect(mockEnqueue).toHaveBeenCalledOnce();
    const [, seedText] = mockEnqueue.mock.calls[0] as [string, string];
    expect(seedText).toBe('书名：万历十五年\n作者：作者\n（注：该书为扫描版 PDF，无可提取文字）');
  });

  it('AC4 — onLightweightAiDone 作为第三个参数被传入 enqueueLightweightAi', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: '文章', format: 'article',
      rawText: '文章正文',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 });

    const onAiDone = vi.fn();
    await importBook(pathSource('https://example.com/post'), undefined, undefined, onAiDone);

    const [,, callback] = mockEnqueue.mock.calls[0] as [string, string, unknown];
    expect(typeof callback).toBe('function');
  });

  it('AC4 — onLightweightAiDone 被触发时调用 patchBook（模拟回调执行）', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: '文章', format: 'article',
      rawText: '文章正文',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 });

    const onAiDone = vi.fn();
    await importBook(pathSource('https://example.com/post'), undefined, undefined, onAiDone);

    // 手动触发 callback（模拟 AI 完成），验证 onAiDone 被正确调用
    const [bookId,, callback] = mockEnqueue.mock.calls[0] as [string, string, Function];
    callback(bookId, { aiSummary: '摘要', tags: ['t'], topicId: 'tid' });

    expect(onAiDone).toHaveBeenCalledWith(bookId, {
      aiSummary: '摘要',
      tags: ['t'],
      topicId: 'tid',
    });
  });
});
