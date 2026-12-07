// @vitest-environment node
/**
 * PDF 按页存（迁移 v114）—— 导入落表 + 存量补抽。
 *   importBook：deepParse 带 pages 就整本写 book_pages（扫描版也写），写失败只告警不影响导入
 *   runPdfPagesBackfill：只挑没有行的 PDF、串行重抽、只写 book_pages；读不到 / 解析失败插哨兵
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

const dbExecute = vi.fn().mockResolvedValue(undefined);
const dbSelect = vi.fn().mockResolvedValue([]);
const executeBatchAtomic = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
  executeBatchAtomic: (...args: unknown[]) => executeBatchAtomic(...args),
}));

vi.mock('../src/services/fileService', () => ({
  getFileName: (p: string) => p.split('/').pop() ?? p,
}));

const mockQuickParse = vi.fn();
const mockDeepParse = vi.fn();
vi.mock('../src/services/parsers', () => ({
  getParser: () => ({
    quickParse: (...args: unknown[]) => mockQuickParse(...args),
    deepParse: (...args: unknown[]) => mockDeepParse(...args),
  }),
}));

const pdfDeepParse = vi.fn();
vi.mock('../src/services/parsers/pdf', () => ({
  PdfParser: class { deepParse(...args: unknown[]) { return pdfDeepParse(...args); } },
}));

import { importBook } from '../src/services/bookService';
import { runPdfPagesBackfill } from '../src/services/pdfPagesBackfill';

type Stmt = { sql: string; params: unknown[] };

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

function batches(): Stmt[][] {
  return executeBatchAtomic.mock.calls.map(([statements]) => statements as Stmt[]);
}

const PDF_QUICK = { title: '某本论文集', author: '', language: 'zh', coverData: null, toc: [], format: 'pdf' };

describe('importBook 写 book_pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]);
    mockQuickParse.mockResolvedValue(PDF_QUICK);
  });

  it('有字的 PDF：先删旧行再按页插入，has_text 按有无字算；content_raw 照写', async () => {
    mockDeepParse.mockResolvedValue({
      totalChars: 4, rawText: '甲\n\n丙',
      pages: [{ page: 1, text: '甲' }, { page: 2, text: '' }, { page: 3, text: '丙' }],
    });
    const book = await importBook({ type: 'path', path: '/docs/a.pdf' });
    await flushAsync();

    expect(batches()).toHaveLength(1);
    const [del, insert] = batches()[0];
    expect(del.sql).toContain('DELETE FROM book_pages');
    expect(del.params).toEqual([book.id]);
    expect(insert.sql).toContain('INSERT INTO book_pages');
    expect(insert.params).toEqual([book.id, 1, '甲', 1, book.id, 2, '', 0, book.id, 3, '丙', 1]);
    expect(dbExecute.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO content_raw'))).toBe(true);
  });

  it('扫描版：照样写满页数，仍回报 SCANNED_PDF', async () => {
    mockDeepParse.mockResolvedValue({
      totalChars: 0, scanError: 'SCANNED_PDF',
      pages: [{ page: 1, text: '' }, { page: 2, text: '' }],
    });
    const onErr = vi.fn();
    await importBook({ type: 'path', path: '/docs/s.pdf' }, undefined, onErr);
    await flushAsync();

    expect(batches()[0][1].params).toEqual([expect.any(String), 1, '', 0, expect.any(String), 2, '', 0]);
    expect(onErr).toHaveBeenCalledWith(expect.any(String), 'SCANNED_PDF');
  });

  it('写表失败只告警，导入照常完成', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    executeBatchAtomic.mockRejectedValueOnce(new Error('locked'));
    mockDeepParse.mockResolvedValue({ totalChars: 1, rawText: '甲', pages: [{ page: 1, text: '甲' }] });
    const onStats = vi.fn();
    await importBook({ type: 'path', path: '/docs/b.pdf' }, onStats);
    await flushAsync();

    expect(onStats).toHaveBeenCalledWith(expect.any(String), 1);
    expect(warn).toHaveBeenCalledWith('[book_pages]', expect.any(Error));
    warn.mockRestore();
  });

  it('不带 pages 的结果（EPUB 等）不碰 book_pages', async () => {
    mockQuickParse.mockResolvedValue({ ...PDF_QUICK, format: 'epub' });
    mockDeepParse.mockResolvedValue({ totalChars: 10 });
    await importBook({ type: 'path', path: '/books/n.epub' });
    await flushAsync();
    expect(executeBatchAtomic).not.toHaveBeenCalled();
  });
});

describe('runPdfPagesBackfill', () => {
  const pending = [
    { id: 'p1', file_path: '/old/p1.pdf', rel_path: '甲/p1.pdf' },
    { id: 'p2', file_path: '/old/p2.pdf', rel_path: null },
    { id: 'p3', file_path: '/old/p3.pdf', rel_path: null },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes("format = 'pdf'")) return pending;
      return [{ n: 1 }];
    });
  });

  it('只选没有行的 PDF，逐本从文件重抽，只写 book_pages；解析失败插哨兵', async () => {
    pdfDeepParse.mockImplementation(async (src: { path: string }) => {
      if (src.path.endsWith('p2.pdf')) throw new Error('ENOENT');
      return { totalChars: 0, scanError: 'SCANNED_PDF', pages: [{ page: 1, text: '' }] };
    });
    const result = await runPdfPagesBackfill('/wiki');

    const pendingSql = String(dbSelect.mock.calls[0][0]);
    expect(pendingSql).toContain("format = 'pdf'");
    expect(pendingSql).toContain('NOT EXISTS (SELECT 1 FROM book_pages');
    // 落在 wiki 里的读 wiki 那份，其余读 file_path
    expect(pdfDeepParse.mock.calls.map(([src]) => (src as { path: string }).path))
      .toEqual(['/wiki/甲/p1.pdf', '/old/p2.pdf', '/old/p3.pdf']);
    expect(result).toEqual({ done: ['p1', 'p3'], failed: ['p2'] });

    const [b1, b2, b3] = batches();
    expect(b1[1].params).toEqual(['p1', 1, '', 0]);
    expect(b2[1].params).toEqual(['p2', 0]); // 哨兵行 page = 0
    expect(b3[1].params).toEqual(['p3', 1, '', 0]);
    // content_raw / books 一概不动
    expect(dbExecute).not.toHaveBeenCalled();
  });

  it('选书后已有行的书跳过；没有 wiki 根时落在 wiki 里的书跳过且不记失败', async () => {
    dbSelect.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("format = 'pdf'")) return pending;
      return [{ n: params?.[0] === 'p3' ? 0 : 1 }];
    });
    pdfDeepParse.mockResolvedValue({ totalChars: 1, rawText: 'x', pages: [{ page: 1, text: 'x' }] });
    const result = await runPdfPagesBackfill(null);
    expect(result).toEqual({ done: ['p2'], failed: [] });
    expect(pdfDeepParse).toHaveBeenCalledTimes(1);
  });

  it('写库失败不记哨兵，下次启动再试', async () => {
    pdfDeepParse.mockResolvedValue({ totalChars: 1, rawText: 'x', pages: [{ page: 1, text: 'x' }] });
    executeBatchAtomic.mockRejectedValue(new Error('locked'));
    const result = await runPdfPagesBackfill('/wiki');
    expect(result).toEqual({ done: [], failed: [] });
    expect(batches().every(b => b[1].sql.includes('(?, ?, ?, ?)'))).toBe(true);
    executeBatchAtomic.mockResolvedValue(undefined);
  });

  it('取消后在下一本之前停下', async () => {
    let calls = 0;
    pdfDeepParse.mockImplementation(async () => { calls++; return { totalChars: 1, pages: [{ page: 1, text: 'x' }] }; });
    const result = await runPdfPagesBackfill('/wiki', () => calls >= 1);
    expect(result.done).toEqual(['p1']);
    expect(calls).toBe(1);
  });
});
