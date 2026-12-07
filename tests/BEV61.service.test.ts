// @vitest-environment node
/**
 * BEV-61 验收测试 - 服务层（bookService.importBook）
 *
 * 覆盖：
 *   AC1 — PDF 导入：quickParse 完成后书籍立即入库；deepParse 后 content_raw 写入
 *   AC2 — Article 导入：quickParse 完成即写 content_raw（无需等待 deepParse）
 *   AC3 — 扫描版 PDF：onDeepParseError 回调触发，不写 content_raw
 *   AC4 — Article 的 file_path 和 source_url 均写入原始 URL
 *   AC5 — EPUB 导入路径：不写 content_raw（保持原有行为）
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── 依赖 mock（vi.mock 会自动提升到文件顶部）────────────────────────────────

// isDesktop 始终返回 true，确保 DB 路径执行
vi.mock('../src/services/env', () => ({
  isDesktop: () => true,
}));

// DB mock
const dbExecute = vi.fn().mockResolvedValue(undefined);
const dbSelect = vi.fn().mockResolvedValue([]); // 默认无重复
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
}));

// fileService.getFileName mock（避免依赖 Node 路径模块）
vi.mock('../src/services/fileService', () => ({
  getFileName: (p: string) => p.split('/').pop() ?? p,
}));

// parsers mock：通过可控变量切换每个测试的解析器行为
const mockQuickParse = vi.fn();
const mockDeepParse = vi.fn();
vi.mock('../src/services/parsers', () => ({
  getParser: () => ({
    quickParse: (...args: unknown[]) => mockQuickParse(...args),
    deepParse: (...args: unknown[]) => mockDeepParse(...args),
  }),
}));

// ── 导入被测模块 ──────────────────────────────────────────────────────────────
import { importBook } from '../src/services/bookService';
import type { ParseSource } from '../src/services/parsers/base';

// ── 辅助 ─────────────────────────────────────────────────────────────────────

function pathSource(p: string): ParseSource {
  return { type: 'path', path: p };
}

/** 等待所有微任务（deepParse 的 fire-and-forget .then() 链）执行完毕 */
async function flushAsync(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

/** 断言 db.execute 被调用过含特定 SQL 片段的语句 */
function executedSql(fragment: string) {
  return dbExecute.mock.calls.some(([sql]: [string]) =>
    typeof sql === 'string' && sql.includes(fragment),
  );
}

/** 获取匹配 SQL 片段的第一次调用参数 */
function getExecuteArgs(fragment: string): unknown[] | undefined {
  const call = dbExecute.mock.calls.find(([sql]: [string]) =>
    typeof sql === 'string' && sql.includes(fragment),
  );
  return call?.[1] as unknown[] | undefined;
}

// ── 测试 ──────────────────────────────────────────────────────────────────────

describe('AC5 — EPUB 导入：原有行为不变，不写 content_raw', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]); // 无重复

    mockQuickParse.mockResolvedValue({
      title: 'EPUB 书名',
      author: '作者',
      language: 'zh',
      coverData: null,
      toc: [],
      format: 'epub',
      // rawText 未设置
    });
    mockDeepParse.mockResolvedValue({ totalChars: 50000 });
  });

  it('quickParse 后立即写 INSERT INTO books', async () => {
    await importBook(pathSource('/books/novel.epub'));

    expect(executedSql('INSERT INTO books')).toBe(true);
  });

  it('deepParse 后写 UPDATE total_chars，不写 content_raw', async () => {
    await importBook(pathSource('/books/novel.epub'));
    await flushAsync();

    expect(executedSql('UPDATE books SET total_chars')).toBe(true);
    expect(executedSql('INSERT INTO content_raw')).toBe(false);
  });

  it('返回的 Book 对象 format=epub', async () => {
    const book = await importBook(pathSource('/books/novel.epub'));

    expect(book.format).toBe('epub');
    // filePath 和 format 无误，保证书架卡片能正确渲染
  });
});

describe('AC4 / AC2 — Article 导入：source_url 正确，content_raw 立即写入', () => {
  const URL = 'https://example.com/article/reading';

  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]);

    mockQuickParse.mockResolvedValue({
      title: '深度阅读指南',
      author: '张三',
      language: 'zh',
      coverData: null,
      toc: [],
      format: 'article',
      rawText: '深度阅读的核心原则是主动理解和内化知识，而非被动浏览。',
    });
    mockDeepParse.mockResolvedValue({ totalChars: 0 }); // article deepParse 是空实现
  });

  it('AC4 — INSERT INTO books 中 source_url = 原始 URL', async () => {
    await importBook(pathSource(URL));

    const args = getExecuteArgs('INSERT INTO books');
    expect(args).toBeDefined();
    // source_url 是倒数第二个参数（最后一个是收件箱来源 feed_id，普通导入为 null）
    const sourceUrl = args?.[args.length - 2];
    expect(sourceUrl).toBe(URL);
    expect(args?.[args.length - 1]).toBeNull();
  });

  it('AC4 — INSERT INTO books 中 file_path = 原始 URL（作为唯一键）', async () => {
    await importBook(pathSource(URL));

    const args = getExecuteArgs('INSERT INTO books');
    // file_path 是第二个参数（index 1）
    expect(args?.[1]).toBe(URL);
  });

  it('AC2 — quickParse 完成后立即写 content_raw（不等 deepParse）', async () => {
    // importBook 返回时，content_raw 应已写入（同步路径）
    await importBook(pathSource(URL));

    expect(executedSql('INSERT INTO content_raw')).toBe(true);
  });

  it('AC2 — content_raw 存储 quickParse 提取的 rawText', async () => {
    await importBook(pathSource(URL));

    const args = getExecuteArgs('INSERT INTO content_raw');
    expect(args?.[1]).toBe('深度阅读的核心原则是主动理解和内化知识，而非被动浏览。');
  });

  it('返回的 Book 对象 format=article', async () => {
    const book = await importBook(pathSource(URL));

    expect(book.format).toBe('article');
  });
});

describe('AC1 — PDF 正常导入：deepParse 后写 content_raw', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]);

    mockQuickParse.mockResolvedValue({
      title: 'PDF 测试书',
      author: 'PDF 作者',
      language: 'zh',
      coverData: null,
      toc: [],
      format: 'pdf',
      // rawText 在 quickParse 时不可用
    });
    mockDeepParse.mockResolvedValue({
      totalChars: 120000,
      rawText: '第一章正文内容…第二章正文内容…',
    });
  });

  it('quickParse 完成后立即写 INSERT INTO books（卡片立即出现）', async () => {
    await importBook(pathSource('/docs/book.pdf'));

    expect(executedSql('INSERT INTO books')).toBe(true);
    // 此时 content_raw 尚未写入（deepParse 是异步后台）
    expect(executedSql('INSERT INTO content_raw')).toBe(false);
  });

  it('deepParse 完成后写 content_raw', async () => {
    await importBook(pathSource('/docs/book.pdf'));
    await flushAsync();

    expect(executedSql('INSERT INTO content_raw')).toBe(true);
  });

  it('deepParse 完成后写 UPDATE total_chars', async () => {
    await importBook(pathSource('/docs/book.pdf'));
    await flushAsync();

    expect(executedSql('UPDATE books SET total_chars')).toBe(true);
  });

  it('content_raw 存储 deepParse 提取的 rawText', async () => {
    await importBook(pathSource('/docs/book.pdf'));
    await flushAsync();

    const args = getExecuteArgs('INSERT INTO content_raw');
    expect(args?.[1]).toContain('第一章正文内容');
  });

  it('onStatsReady 在 deepParse 完成后被调用', async () => {
    const onStatsReady = vi.fn();
    await importBook(pathSource('/docs/book.pdf'), onStatsReady);
    await flushAsync();

    expect(onStatsReady).toHaveBeenCalledWith(expect.any(String), 120000);
  });

  it('PDF 的 source_url 为 null（非网页来源）', async () => {
    await importBook(pathSource('/docs/book.pdf'));

    const args = getExecuteArgs('INSERT INTO books');
    const sourceUrl = args?.[args.length - 1];
    expect(sourceUrl).toBeNull();
  });
});

describe('AC3 — 扫描版 PDF：onDeepParseError 触发，不写 content_raw', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]);

    mockQuickParse.mockResolvedValue({
      // BEV-189：≥4 字的有意义书名走分支 A（SCANNED_PDF + 书名兜底 AI）
      title: '扫描版测试书',
      author: '',
      language: 'zh',
      coverData: null,
      toc: [],
      format: 'pdf',
    });
    mockDeepParse.mockResolvedValue({
      totalChars: 0,
      scanError: 'SCANNED_PDF',
    });
  });

  it('AC3 — onDeepParseError 以 SCANNED_PDF 为参数被调用', async () => {
    const onDeepParseError = vi.fn();
    await importBook(pathSource('/docs/scanned.pdf'), undefined, onDeepParseError);
    await flushAsync();

    expect(onDeepParseError).toHaveBeenCalledWith(
      expect.any(String),
      'SCANNED_PDF',
    );
  });

  it('BEV-189 — 低信息量书名以 SCANNED_PDF_LOW_INFO 为参数被调用', async () => {
    mockQuickParse.mockResolvedValue({
      title: '扫描件_2024', author: '', language: 'zh', coverData: null, toc: [], format: 'pdf',
    });
    const onDeepParseError = vi.fn();
    await importBook(pathSource('/docs/scanned2.pdf'), undefined, onDeepParseError);
    await flushAsync();

    expect(onDeepParseError).toHaveBeenCalledWith(
      expect.any(String),
      'SCANNED_PDF_LOW_INFO',
    );
  });

  it('AC3 — 不写 content_raw（扫描版无文本，不存空值）', async () => {
    await importBook(pathSource('/docs/scanned.pdf'));
    await flushAsync();

    expect(executedSql('INSERT INTO content_raw')).toBe(false);
  });

  it('AC3 — 不更新 total_chars（scanError 提前返回）', async () => {
    await importBook(pathSource('/docs/scanned.pdf'));
    await flushAsync();

    expect(executedSql('UPDATE books SET total_chars')).toBe(false);
  });

  it('AC3 — 书籍 INSERT 仍然执行（卡片出现，不崩溃）', async () => {
    // quickParse 正常完成，书籍应该出现在书架
    await importBook(pathSource('/docs/scanned.pdf'));

    expect(executedSql('INSERT INTO books')).toBe(true);
  });
});

describe('重复导入检测（所有格式通用）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('同路径第二次导入抛出 DUPLICATE 错误', async () => {
    dbSelect.mockResolvedValue([{ id: 'existing-id' }]); // 已存在

    await expect(importBook(pathSource('/books/dup.epub'))).rejects.toThrow('DUPLICATE');
  });

  it('DUPLICATE 时不调用 quickParse', async () => {
    dbSelect.mockResolvedValue([{ id: 'existing-id' }]);
    mockQuickParse.mockResolvedValue({} as any);

    await importBook(pathSource('/books/dup.epub')).catch(() => {});

    expect(mockQuickParse).not.toHaveBeenCalled();
  });
});
