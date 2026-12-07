// @vitest-environment node
/**
 * 网址导入 PDF · importBook 分流与删书清文件
 *
 * 覆盖：
 *   - arxiv abs 网址：下载归一后的 pdf 网址，按本地 PDF 解析，落 format='pdf'、file_path=本地路径、
 *     source_url=用户贴的原始网址，标题作者用 arxiv 接口查到的
 *   - .pdf 结尾但下下来不是 PDF（NOT_PDF）：退回网页解析
 *   - 网页解析途中发现是 PDF（RemotePdfError）：改走远程 PDF 导入，标题兜底取网址文件名
 *   - 查重按原始/归一网址查 source_url
 *   - 删书：网址导入的 PDF 清掉下载文件；本地选择的 PDF 不碰
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

const dbExecute = vi.fn().mockResolvedValue(undefined);
const dbSelect = vi.fn().mockResolvedValue([]);
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
}));

const mockInvoke = vi.fn();
vi.mock('@/platform', () => ({
  invoke: (...a: unknown[]) => mockInvoke(...a),
}));

vi.mock('../src/services/fileService', () => ({
  getFileName: (p: string) => p.split('/').pop() ?? p,
}));

// 两个解析器分开 mock：网址交文章解析器，本地 .pdf 交 PDF 解析器（与真 getParser 的分派一致）
const articleQuick = vi.fn();
const pdfQuick = vi.fn();
const pdfDeep = vi.fn();
vi.mock('../src/services/parsers', () => ({
  getParser: (s: { path: string }) => /^https?:\/\//.test(s.path)
    ? { quickParse: (...a: unknown[]) => articleQuick(...a), deepParse: async () => ({ totalChars: 0 }) }
    : { quickParse: (...a: unknown[]) => pdfQuick(...a), deepParse: (...a: unknown[]) => pdfDeep(...a) },
}));

const mockFetchArxivMeta = vi.fn();
vi.mock('../src/services/remotePdf', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/services/remotePdf')>();
  return { ...actual, fetchArxivMeta: (...a: unknown[]) => mockFetchArxivMeta(...a) };
});

import { importBook, removeBook } from '../src/services/bookService';
import { RemotePdfError } from '../src/services/remotePdf';

const LOCAL_PDF = '/data/pdfs/abc.pdf';
const PDF_PARSE = { title: '', author: '', language: 'en', coverData: null, toc: [], format: 'pdf' as const };

function insertArgs(): unknown[] {
  const call = dbExecute.mock.calls.find(c => String(c[0]).includes('INSERT INTO books'));
  return call![1] as unknown[];
}

async function flushAsync(ticks = 10): Promise<void> {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  dbSelect.mockResolvedValue([]);
  pdfQuick.mockResolvedValue(PDF_PARSE);
  pdfDeep.mockResolvedValue({ totalChars: 12, rawText: 'pdf 正文' });
  mockFetchArxivMeta.mockResolvedValue(null);
});

describe('importBook：网址导入 PDF', () => {
  it('arxiv abs 网址：下载归一网址、落 pdf、source_url 记原始网址、标题作者取 arxiv', async () => {
    mockInvoke.mockResolvedValue(LOCAL_PDF);
    mockFetchArxivMeta.mockResolvedValue({ title: 'Math-Shepherd', author: 'Peiyi Wang, Lei Li' });

    const input = 'https://arxiv.org/abs/2312.08935';
    const book = await importBook({ type: 'path', path: input });

    expect(mockInvoke).toHaveBeenCalledWith('download_remote_pdf', { url: 'https://arxiv.org/pdf/2312.08935' });
    expect(mockFetchArxivMeta).toHaveBeenCalledWith('2312.08935');
    expect(articleQuick).not.toHaveBeenCalled();
    expect(pdfQuick).toHaveBeenCalledWith({ type: 'path', path: LOCAL_PDF });
    expect(book).toMatchObject({
      format: 'pdf', filePath: LOCAL_PDF, sourceUrl: input, title: 'Math-Shepherd', author: 'Peiyi Wang, Lei Li',
    });
    const args = insertArgs();
    expect(args[1]).toBe(LOCAL_PDF);       // file_path
    expect(args[2]).toBe('Math-Shepherd'); // title
    expect(args[3]).toBe('Peiyi Wang, Lei Li');
    expect(args[6]).toBe('pdf');           // format
    expect(args[10]).toBe(input);          // source_url

    // deepParse 用本地路径跑，正文与字数照常回写
    await flushAsync();
    expect(pdfDeep).toHaveBeenCalledWith({ type: 'path', path: LOCAL_PDF });
    expect(dbExecute.mock.calls.some(c => String(c[0]).includes('UPDATE books SET total_chars'))).toBe(true);
    expect(dbExecute.mock.calls.some(c => String(c[0]).includes('INSERT INTO content_raw') && (c[1] as unknown[])[1] === 'pdf 正文')).toBe(true);
  });

  it('arxiv 接口查不到时：PDF 元数据优先，再兜底 arXiv <id>', async () => {
    mockInvoke.mockResolvedValue(LOCAL_PDF);
    const book = await importBook({ type: 'path', path: 'https://arxiv.org/pdf/2312.08935' });
    expect(book.title).toBe('arXiv 2312.08935');

    vi.clearAllMocks();
    dbSelect.mockResolvedValue([]);
    mockInvoke.mockResolvedValue(LOCAL_PDF);
    mockFetchArxivMeta.mockResolvedValue(null);
    pdfQuick.mockResolvedValue({ ...PDF_PARSE, title: 'PDF 元数据标题', author: '某作者' });
    const book2 = await importBook({ type: 'path', path: 'https://arxiv.org/pdf/2312.08935' });
    expect(book2).toMatchObject({ title: 'PDF 元数据标题', author: '某作者' });
  });

  it('查重按原始与归一网址查 source_url，命中抛 DUPLICATE', async () => {
    dbSelect.mockResolvedValue([{ id: 'old' }]);
    await expect(importBook({ type: 'path', path: 'https://arxiv.org/abs/2312.08935' })).rejects.toThrow('DUPLICATE');
    expect(dbSelect.mock.calls[0][1]).toEqual([
      'https://arxiv.org/abs/2312.08935', 'https://arxiv.org/abs/2312.08935', 'https://arxiv.org/pdf/2312.08935',
    ]);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('.pdf 结尾但下下来不是 PDF：退回网页解析', async () => {
    mockInvoke.mockRejectedValue(new Error("Error invoking remote method 'wenji:cmd': Error: NOT_PDF"));
    articleQuick.mockResolvedValue({
      title: '登录页', author: '', language: 'zh', coverData: null, toc: [], format: 'article', rawText: '<p>x</p>',
    });
    const url = 'https://example.com/paper.pdf';
    const book = await importBook({ type: 'path', path: url });
    expect(book).toMatchObject({ format: 'article', filePath: url, sourceUrl: url });
  });

  it('网页解析发现是 PDF：改走远程 PDF，标题兜底取网址文件名', async () => {
    articleQuick.mockRejectedValue(new RemotePdfError('https://example.com/files/deep-learning.PDF?x=1'));
    mockInvoke.mockResolvedValue(LOCAL_PDF);
    const url = 'https://example.com/files/deep-learning.PDF?x=1';
    const book = await importBook({ type: 'path', path: url });
    expect(mockInvoke).toHaveBeenCalledWith('download_remote_pdf', { url });
    expect(book).toMatchObject({ format: 'pdf', filePath: LOCAL_PDF, sourceUrl: url, title: 'deep-learning' });
  });

  it('普通网页导入行为不变：不调下载', async () => {
    articleQuick.mockResolvedValue({
      title: '文章', author: 'a', language: 'zh', coverData: null, toc: [], format: 'article', rawText: '<p>x</p>',
    });
    const url = 'https://example.com/post';
    const book = await importBook({ type: 'path', path: url });
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(book).toMatchObject({ format: 'article', filePath: url, sourceUrl: url, title: '文章' });
  });
});

describe('removeBook：清掉网址导入的 PDF 文件', () => {
  it('网址导入的 PDF：删书后删下载文件', async () => {
    dbSelect.mockResolvedValue([{ file_path: LOCAL_PDF, format: 'pdf', source_url: 'https://arxiv.org/abs/1' }]);
    mockInvoke.mockResolvedValue(undefined);
    await removeBook('b1');
    // 删书顺手清掉本地化的文章图片目录（批 2b 补的漏删）
    expect(mockInvoke.mock.calls.map(c => c[0])).toEqual(['delete_book_with_degrade', 'remove_article_images', 'remove_downloaded_pdf']);
    expect(mockInvoke).toHaveBeenLastCalledWith('remove_downloaded_pdf', { path: LOCAL_PDF });
  });

  it('本地选择的 PDF：只删书，不碰文件', async () => {
    dbSelect.mockResolvedValue([{ file_path: '/Users/me/Downloads/a.pdf', format: 'pdf', source_url: null }]);
    mockInvoke.mockResolvedValue(undefined);
    await removeBook('b2');
    expect(mockInvoke.mock.calls.map(c => c[0])).toEqual(['delete_book_with_degrade', 'remove_article_images']);
  });
});
