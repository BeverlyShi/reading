/**
 * BEV-61 验收测试 - 解析器层
 *
 * 覆盖：
 *   AC5 — getParser 路由正确（EPUB 不受影响，PDF/Article 新增分发）
 *   AC1 — PdfParser.quickParse 返回 format='pdf'，deepParse 提取文本
 *   AC3 — PdfParser.deepParse 检测扫描版 PDF → scanError，不返回 rawText
 *   AC2 — ArticleParser.quickParse 返回 format='article'，rawText，title，author
 *   AC4 — ArticleParser.quickParse 中 source.path（URL）可作为 file_path/source_url
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ParseSource } from '../src/services/parsers/base';

// ── pdfjs-dist mock ───────────────────────────────────────────────────────────
// 必须在 import 语句之前，vi.mock 会被 Vitest 自动提升到文件顶部

const mockPage = {
  getTextContent: vi.fn(),
  cleanup: vi.fn(),
};
const mockPdfDoc = {
  numPages: 2,
  getMetadata: vi.fn(),
  getPage: vi.fn().mockResolvedValue(mockPage),
};
const mockLoadingTask = {
  get promise() {
    return Promise.resolve(mockPdfDoc);
  },
  destroy: vi.fn().mockResolvedValue(undefined),
};
const mockGetDocument = vi.fn().mockReturnValue(mockLoadingTask);

vi.mock('pdfjs-dist', () => ({
  getDocument: (...args: unknown[]) => mockGetDocument(...args),
  GlobalWorkerOptions: { workerSrc: '' },
}));

// ── httpClient mock（ArticleParser 使用 appFetch）──────────────────────────────
const mockAppFetch = vi.fn();
vi.mock('../src/services/httpClient', () => ({
  appFetch: (...args: unknown[]) => mockAppFetch(...args),
}));

// ── 真实模块导入（mock 已就位）────────────────────────────────────────────────
import { getParser } from '../src/services/parsers';
import { EpubParser } from '../src/services/parsers/epub';
import { PdfParser } from '../src/services/parsers/pdf';
import { ArticleParser } from '../src/services/parsers/article';

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

function fileSource(name: string): ParseSource {
  return {
    type: 'file',
    file: new File([new ArrayBuffer(10)], name),
    path: name,
  };
}

function urlSource(url: string): ParseSource {
  return { type: 'path', path: url };
}

function makeHtmlResponse(html: string): Response {
  return {
    ok: true,
    status: 200,
    text: async () => html,
    blob: async () => new Blob(),
  } as unknown as Response;
}

const ARTICLE_HTML = `<!DOCTYPE html>
<html lang="zh">
<head>
  <meta property="og:title" content="OG 标题覆盖">
  <meta name="author" content="张三">
</head>
<body>
  <article>
    <h1>深度阅读的核心原则</h1>
    <p>第一段：深度阅读不仅仅是快速浏览文字，而是主动理解和内化知识的过程。</p>
    <p>第二段：有效的阅读需要专注、反思和主动联系已有知识，这三者缺一不可。</p>
    <p>第三段：通过做笔记、提问和总结，读者能够显著提升知识留存率和理解深度。</p>
    <p>第四段：研究表明，间隔复习配合深度阅读可以将长期记忆提升三到五倍。</p>
  </article>
</body>
</html>`;

// ── AC5：解析器路由测试 ───────────────────────────────────────────────────────

describe('AC5 — getParser 路由正确，EPUB 不受影响', () => {
  it('.epub 文件路由到 EpubParser', () => {
    const parser = getParser(fileSource('book.epub'));
    expect(parser).toBeInstanceOf(EpubParser);
  });

  it('.EPUB（大写扩展名）同样路由到 EpubParser', () => {
    const parser = getParser(fileSource('book.EPUB'));
    expect(parser).toBeInstanceOf(EpubParser);
  });

  it('.pdf 文件路由到 PdfParser', () => {
    const parser = getParser(fileSource('document.pdf'));
    expect(parser).toBeInstanceOf(PdfParser);
  });

  it('https:// URL 路由到 ArticleParser', () => {
    const parser = getParser(urlSource('https://example.com/article'));
    expect(parser).toBeInstanceOf(ArticleParser);
  });

  it('http:// URL 路由到 ArticleParser', () => {
    const parser = getParser(urlSource('http://example.com/post/123'));
    expect(parser).toBeInstanceOf(ArticleParser);
  });

  // 注：.txt 已在「对话内导入」里解锁（走 TxtParser，复用 article 落库），
  // 这里换一个仍不支持的扩展名继续守「认不出就抛」这条不变量
  it('不支持的格式抛出错误', () => {
    expect(() => getParser(fileSource('note.docx'))).toThrow('Unsupported format');
  });
});

// ── AC1 / AC3：PdfParser 测试 ─────────────────────────────────────────────────

describe('AC1 / AC3 — PdfParser', () => {
  const parser = new PdfParser();

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadingTask.destroy.mockResolvedValue(undefined);
    mockPdfDoc.getMetadata.mockResolvedValue({
      info: { Title: 'PDF 测试书名', Author: 'PDF 作者', Language: 'zh' },
    });
    mockPdfDoc.getPage.mockResolvedValue(mockPage);
    mockPage.cleanup.mockReturnValue(undefined);
  });

  // AC1 - quickParse
  it('quickParse 返回 format=pdf，coverData=null，元数据正确', async () => {
    const result = await parser.quickParse(fileSource('book.pdf'));

    expect(result.format).toBe('pdf');
    expect(result.coverData).toBeNull();
    expect(result.title).toBe('PDF 测试书名');
    expect(result.author).toBe('PDF 作者');
    expect(result.toc).toEqual([]);
  });

  it('quickParse 在元数据缺失时返回空字符串而非崩溃', async () => {
    mockPdfDoc.getMetadata.mockResolvedValue({ info: {} });

    const result = await parser.quickParse(fileSource('book.pdf'));

    expect(result.format).toBe('pdf');
    expect(result.title).toBe('');
    expect(result.author).toBe('');
  });

  // AC3 - 扫描版 PDF 检测
  it('AC3 — deepParse 扫描版 PDF：返回 scanError=SCANNED_PDF，totalChars=0，无 rawText', async () => {
    // 第一页无文字（扫描版）
    mockPage.getTextContent.mockResolvedValue({ items: [] });

    const result = await parser.deepParse(fileSource('scanned.pdf'));

    expect(result.scanError).toBe('SCANNED_PDF');
    expect(result.totalChars).toBe(0);
    expect(result.rawText).toBeUndefined();
    // 确认 destroy 被调用（不泄漏内存）
    expect(mockLoadingTask.destroy).toHaveBeenCalled();
  });

  it('AC3 — 第一页仅有空白字符也判定为扫描版', async () => {
    mockPage.getTextContent.mockResolvedValue({
      items: [{ str: '   ' }, { str: '\n' }],
    });

    const result = await parser.deepParse(fileSource('scanned2.pdf'));

    expect(result.scanError).toBe('SCANNED_PDF');
  });

  // AC1 - 正常 PDF 文本提取
  it('AC1 — deepParse 正常 PDF：返回 rawText 和 totalChars，无 scanError', async () => {
    mockPage.getTextContent.mockResolvedValue({
      items: [{ str: '第一章 ' }, { str: '正文内容在此。' }],
    });

    const result = await parser.deepParse(fileSource('normal.pdf'));

    expect(result.scanError).toBeUndefined();
    expect(result.rawText).toBeTruthy();
    expect(result.totalChars).toBeGreaterThan(0);
    expect(result.rawText).toContain('第一章');
    expect(mockLoadingTask.destroy).toHaveBeenCalled();
  });
});

// ── AC2 / AC4：ArticleParser 测试 ────────────────────────────────────────────

describe('AC2 / AC4 — ArticleParser', () => {
  const parser = new ArticleParser();
  const TEST_URL = 'https://example.com/deep-reading-guide';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('AC2 — quickParse 返回 format=article，rawText 非空，包含文章正文', async () => {
    mockAppFetch.mockResolvedValue(makeHtmlResponse(ARTICLE_HTML));

    const result = await parser.quickParse(urlSource(TEST_URL));

    expect(result.format).toBe('article');
    expect(result.rawText).toBeTruthy();
    expect(result.rawText).toContain('深度阅读');
    expect(result.toc).toEqual([]);
  });

  it('AC2 — quickParse 正确提取 title 和 author', async () => {
    mockAppFetch.mockResolvedValue(makeHtmlResponse(ARTICLE_HTML));

    const result = await parser.quickParse(urlSource(TEST_URL));

    // Readability 优先使用 h1 作为标题，author 从 byline 或 meta 提取
    expect(result.title).toBeTruthy();
    expect(result.author).toBeTruthy();
  });

  it('AC4 — source.path（URL）在 quickParse 流程中可作为唯一键（不崩溃）', async () => {
    mockAppFetch.mockResolvedValue(makeHtmlResponse(ARTICLE_HTML));

    // ArticleParser.quickParse 接受 URL 为 path 的 source 不报错
    const result = await parser.quickParse(urlSource(TEST_URL));

    expect(result).toBeDefined();
    // format='article' 标识 bookService 应将 path 写入 source_url
    expect(result.format).toBe('article');
  });

  it('AC2 — deepParse 返回空结果（Article 无需第二阶段）', async () => {
    const result = await parser.deepParse(urlSource(TEST_URL));

    expect(result.totalChars).toBe(0);
    expect(result.rawText).toBeUndefined();
    expect(result.scanError).toBeUndefined();
  });

  it('HTTP 错误时抛出明确错误，不崩溃', async () => {
    mockAppFetch.mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => 'Not Found',
    } as unknown as Response);

    await expect(parser.quickParse(urlSource(TEST_URL))).rejects.toThrow('HTTP 404');
  });

  it('网络请求完全失败时（appFetch reject）抛出错误', async () => {
    mockAppFetch.mockRejectedValue(new Error('Network error'));

    await expect(parser.quickParse(urlSource(TEST_URL))).rejects.toThrow();
  });
});
