// @vitest-environment node
/**
 * bookService 导入链路集成测试（原 BEV-62 G7）
 *
 * 导入不再自动分类（问题导向知识库改造）：书一律落「未整理」，归类由用户手动做。
 * 这个文件因此从「钉住 enqueueLightweightAi 的触发时机」翻面为钉住两件事——
 *   1. 三种格式（article / pdf / epub）与扫描版 PDF 都不再触发 enqueueLightweightAi；
 *   2. deepParse 本身照常跑：正文进 content_raw、字数回写、扫描版错误码照旧上报。
 *
 * 通过 mock lightweightAiService 模块观察 enqueueLightweightAi 是否被调用。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock（vi.mock 自动提升到文件顶部） ────────────────────────────────────────

vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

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
// bookService.importBook：不再自动分类 + deepParse 照常
// ═══════════════════════════════════════════════════════════════════════════════

describe('bookService.importBook: 导入不再触发自动分类', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]); // 无重复书
  });

  it('Article：正文进 content_raw，但不入分类队列', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: '测试文章', format: 'article',
      rawText: '这是文章全文内容。',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 });

    const book = await importBook(pathSource('https://example.com/article'));
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(book.topicId).toBeNull();
    const rawInsert = dbExecute.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO content_raw'));
    expect(rawInsert?.[1]?.[1]).toBe('这是文章全文内容。');
  });

  it('PDF：deepParse 完成后回写字数与正文，仍不入分类队列', async () => {
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: 'PDF 书', format: 'pdf' });
    mockDeepParse.mockResolvedValue({ totalChars: 10000, rawText: 'X'.repeat(3000) });

    await importBook(pathSource('/docs/book.pdf'));
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(dbExecute.mock.calls.some(([sql]) => String(sql).includes('UPDATE books SET total_chars'))).toBe(true);
    expect(dbExecute.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO content_raw'))).toBe(true);
  });

  it('EPUB：目录 + 前言都齐也不入分类队列', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: 'EPUB 书', format: 'epub',
      seedText: '书名：EPUB 书\n作者：作者\n目录：引言、第一章、第二章',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 50000, introText: '这是前言正文内容。' });

    await importBook(pathSource('/books/novel.epub'));
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('扫描版 PDF：书名有无信息量都不入队，只按老口径报错误码', async () => {
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: '万历十五年', format: 'pdf' });
    mockDeepParse.mockResolvedValue({ totalChars: 0, scanError: 'SCANNED_PDF' });

    const onErr = vi.fn();
    await importBook(pathSource('/docs/wanli.pdf'), undefined, onErr);
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(onErr).toHaveBeenCalledWith(expect.any(String), 'SCANNED_PDF');

    onErr.mockClear();
    mockQuickParse.mockResolvedValue({ ...BASE_PARSE, title: '扫描件_2024', format: 'pdf' });
    await importBook(pathSource('/docs/scanned.pdf'), undefined, onErr);
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(onErr).toHaveBeenCalledWith(expect.any(String), 'SCANNED_PDF_LOW_INFO');
  });

  it('传了归类回调也不会被调用——链路上已没有触发点', async () => {
    mockQuickParse.mockResolvedValue({
      ...BASE_PARSE, title: '文章', format: 'article',
      rawText: '文章正文',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 });

    const onAiDone = vi.fn();
    await importBook(pathSource('https://example.com/post'), undefined, undefined, onAiDone);
    await flushAsync(15);

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(onAiDone).not.toHaveBeenCalled();
  });
});
