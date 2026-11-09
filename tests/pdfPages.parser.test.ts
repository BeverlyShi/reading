/**
 * PdfParser.deepParse 逐页结果（PDF 按页存，迁移 v114）：
 *   - 有字的 PDF 一页不漏，空白页 text 为 ''；rawText 只拼有字的页（同改动前）
 *   - 某页抽取失败记成 ''，不中断
 *   - 一页字都没有才算扫描版：仍报 SCANNED_PDF，按 numPages 记满页数、每页无字
 *   - 第一页是整页图片、后面有字的不算扫描版
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getTextContent = vi.fn();
const mockPdfDoc = {
  numPages: 4,
  getPage: vi.fn(async (n: number) => {
    if (n === failingPage) throw new Error('bad page');
    return { getTextContent: () => getTextContent(n), cleanup: vi.fn() };
  }),
};
let failingPage = -1;
const destroy = vi.fn().mockResolvedValue(undefined);

vi.mock('pdfjs-dist', () => ({
  getDocument: () => ({ promise: Promise.resolve(mockPdfDoc), destroy }),
  GlobalWorkerOptions: { workerSrc: '' },
}));

import { PdfParser } from '../src/services/parsers/pdf';

function source() {
  return { type: 'file' as const, file: new File([new ArrayBuffer(4)], 'a.pdf'), path: 'a.pdf' };
}

function textOf(map: Record<number, string[]>) {
  getTextContent.mockImplementation(async (n: number) => ({ items: (map[n] ?? []).map(str => ({ str })) }));
}

describe('PdfParser.deepParse 逐页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    failingPage = -1;
    mockPdfDoc.numPages = 4;
  });

  it('有字的 PDF：逐页记录含空页，rawText 只拼有字的页', async () => {
    textOf({ 1: ['第一页', ' 正文'], 2: ['   '], 3: [], 4: ['第四页'] });
    const result = await new PdfParser().deepParse(source());
    expect(result.scanError).toBeUndefined();
    expect(result.pages).toEqual([
      { page: 1, text: '第一页 正文' },
      { page: 2, text: '' },
      { page: 3, text: '' },
      { page: 4, text: '第四页' },
    ]);
    expect(result.rawText).toBe('第一页 正文\n\n第四页');
    expect(result.totalChars).toBe('第一页 正文'.length + '第四页'.length);
    expect(destroy).toHaveBeenCalled();
  });

  it('单页抽取失败记成空串，不中断', async () => {
    textOf({ 1: ['一'], 2: ['二'], 3: ['三'], 4: ['四'] });
    failingPage = 3;
    const result = await new PdfParser().deepParse(source());
    expect(result.pages?.map(p => p.text)).toEqual(['一', '二', '', '四']);
    expect(result.rawText).toBe('一\n\n二\n\n四');
  });

  it('第一页没字、后面有字：不算扫描版，正文照常存', async () => {
    textOf({ 2: ['第二页'], 4: ['第四页'] });
    const result = await new PdfParser().deepParse(source());
    expect(result.scanError).toBeUndefined();
    expect(result.pages?.map(p => p.text)).toEqual(['', '第二页', '', '第四页']);
    expect(result.rawText).toBe('第二页\n\n第四页');
  });

  it('扫描版：仍报 SCANNED_PDF，按 numPages 记满页数、每页无字', async () => {
    mockPdfDoc.numPages = 7;
    textOf({});
    const result = await new PdfParser().deepParse(source());
    expect(result.scanError).toBe('SCANNED_PDF');
    expect(result.totalChars).toBe(0);
    expect(result.rawText).toBeUndefined();
    expect(result.pages).toHaveLength(7);
    expect(result.pages?.every((p, i) => p.page === i + 1 && p.text === '')).toBe(true);
    expect(destroy).toHaveBeenCalled();
  });
});
