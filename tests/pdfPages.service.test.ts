// @vitest-environment node
/**
 * PDF 按页存（迁移 v114）—— 导入落表 + 存量补抽。
 *   importBook：deepParse 带 pages 就整本写 book_pages（扫描版也写），写失败只告警不影响导入
 *   runPdfPagesBackfill：只挑没有行的 PDF、串行重抽、只写 book_pages；读不到 / 解析失败插哨兵
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

// 库读写经契约（架构 v2 任务 B4）：逐页文字 books.savePages（语句在 core 的 bookPages，服务一个事务写），补抽选书 books.pendingText
vi.mock('../src/services/api', async () => (await import('../src/services/__tests__/libraryApiStub')).libraryApiModule());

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
import { libraryApi } from '../src/services/__tests__/libraryApiStub';

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

const savePages = () => libraryApi.callsOf('books.savePages');

const PDF_QUICK = { title: '某本论文集', author: '', language: 'zh', coverData: null, toc: [], format: 'pdf' };

describe('importBook 写 book_pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    libraryApi.reset();
    mockQuickParse.mockResolvedValue(PDF_QUICK);
  });

  it('有字的 PDF：整本逐页文字交给 books.savePages；正文照写', async () => {
    mockDeepParse.mockResolvedValue({
      totalChars: 4, rawText: '甲\n\n丙',
      pages: [{ page: 1, text: '甲' }, { page: 2, text: '' }, { page: 3, text: '丙' }],
    });
    const book = await importBook({ type: 'path', path: '/docs/a.pdf' });
    await flushAsync();

    expect(savePages()).toEqual([{ id: book.id, pages: [{ page: 1, text: '甲' }, { page: 2, text: '' }, { page: 3, text: '丙' }] }]);
    expect(libraryApi.called('books.setContent', a => a.rawText === '甲\n\n丙')).toBe(true);
  });

  it('扫描版：照样写满页数，仍回报 SCANNED_PDF', async () => {
    mockDeepParse.mockResolvedValue({
      totalChars: 0, scanError: 'SCANNED_PDF',
      pages: [{ page: 1, text: '' }, { page: 2, text: '' }],
    });
    const onErr = vi.fn();
    await importBook({ type: 'path', path: '/docs/s.pdf' }, undefined, onErr);
    await flushAsync();

    expect(savePages()[0].pages).toEqual([{ page: 1, text: '' }, { page: 2, text: '' }]);
    expect(onErr).toHaveBeenCalledWith(expect.any(String), 'SCANNED_PDF');
  });

  it('写表失败只告警，导入照常完成', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    libraryApi.on('books.savePages', () => { throw new Error('locked'); });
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
    expect(savePages()).toEqual([]);
  });
});

describe('runPdfPagesBackfill', () => {
  const pending = [
    { id: 'p1', format: 'pdf', filePath: '/old/p1.pdf', relPath: '甲/p1.pdf' },
    { id: 'p2', format: 'pdf', filePath: '/old/p2.pdf', relPath: null },
    { id: 'p3', format: 'pdf', filePath: '/old/p3.pdf', relPath: null },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    libraryApi.reset();
    libraryApi.on('books.pendingText', () => pending);
    libraryApi.on('books.get', ({ id }) => ({ id }));
  });

  it('只选没有行的 PDF，逐本从文件重抽，只写 book_pages；解析失败插哨兵', async () => {
    pdfDeepParse.mockImplementation(async (src: { path: string }) => {
      if (src.path.endsWith('p2.pdf')) throw new Error('ENOENT');
      return { totalChars: 0, scanError: 'SCANNED_PDF', pages: [{ page: 1, text: '' }] };
    });
    const result = await runPdfPagesBackfill('/wiki');

    expect(libraryApi.argsOf('books.pendingText')).toEqual({ kind: 'pdfPages' });
    // 落在 wiki 里的读 wiki 那份，其余读 file_path
    expect(pdfDeepParse.mock.calls.map(([src]) => (src as { path: string }).path))
      .toEqual(['/wiki/甲/p1.pdf', '/old/p2.pdf', '/old/p3.pdf']);
    expect(result).toEqual({ done: ['p1', 'p3'], failed: ['p2'] });

    expect(savePages()).toEqual([
      { id: 'p1', pages: [{ page: 1, text: '' }] },
      { id: 'p2', pages: [], failed: true }, // 失败哨兵
      { id: 'p3', pages: [{ page: 1, text: '' }] },
    ]);
    // 正文 / books 一概不动
    expect(libraryApi.called('books.setContent') || libraryApi.called('books.patch')).toBe(false);
  });

  it('选书后已有行的书跳过；没有 wiki 根时落在 wiki 里的书跳过且不记失败', async () => {
    // p3 选书之后被导入流程写了逐页文字
    libraryApi.on('books.pages', ({ id }) => (id === 'p3' ? [{ page: 1, text: 'x', hasText: true }] : []));
    pdfDeepParse.mockResolvedValue({ totalChars: 1, rawText: 'x', pages: [{ page: 1, text: 'x' }] });
    const result = await runPdfPagesBackfill(null);
    expect(result).toEqual({ done: ['p2'], failed: [] });
    expect(pdfDeepParse).toHaveBeenCalledTimes(1);
  });

  it('写库失败不记哨兵，下次启动再试', async () => {
    pdfDeepParse.mockResolvedValue({ totalChars: 1, rawText: 'x', pages: [{ page: 1, text: 'x' }] });
    libraryApi.on('books.savePages', () => { throw new Error('locked'); });
    const result = await runPdfPagesBackfill('/wiki');
    expect(result).toEqual({ done: [], failed: [] });
    expect(savePages().every(a => !a.failed)).toBe(true);
  });

  it('取消后在下一本之前停下', async () => {
    let calls = 0;
    pdfDeepParse.mockImplementation(async () => { calls++; return { totalChars: 1, pages: [{ page: 1, text: 'x' }] }; });
    const result = await runPdfPagesBackfill('/wiki', () => calls >= 1);
    expect(result.done).toEqual(['p1']);
    expect(calls).toBe(1);
  });
});
