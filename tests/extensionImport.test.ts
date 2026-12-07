/**
 * 浏览器插件导入 · app 端接收通道（批次 1）
 *
 * 覆盖：
 *   - ArticleParser 的 extension 分支：title 走 clampTitle、正文过 htmlSanitize、format='article'
 *   - getParser 把 extension 来源路由到 ArticleParser
 *   - payload 校验：缺 url / 缺 html / 非字符串一律忽略
 *   - 查重分支：source_url 未命中走 importBooks 新建，命中走「只更新正文与标题」
 *   - YouTube 重存：简介转纯文本再写、送来的简介为空只改标题（不把 HTML 写进音视频资料）
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// parsers/index 会连带加载 PdfParser，而 pdfjs-dist 在 jsdom 里缺 DOMMatrix（同 BEV61.parsers.test.ts）
vi.mock('pdfjs-dist', () => ({
  getDocument: () => ({ promise: Promise.resolve({}), destroy: () => Promise.resolve() }),
  GlobalWorkerOptions: { workerSrc: '' },
}));

vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

const mockFindBookBySourceUrl = vi.fn();
const mockUpdateArticleContent = vi.fn().mockResolvedValue(undefined);
const mockUpdateBookMeta = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/services/bookService', () => ({
  findBookBySourceUrl: (...a: unknown[]) => mockFindBookBySourceUrl(...a),
  updateArticleContent: (...a: unknown[]) => mockUpdateArticleContent(...a),
  updateBookMeta: (...a: unknown[]) => mockUpdateBookMeta(...a),
}));

const mockResetBookIndex = vi.fn().mockResolvedValue(undefined);
const mockEnsureBookIndexed = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/services/indexingService', () => ({
  resetBookIndex: (...a: unknown[]) => mockResetBookIndex(...a),
  ensureBookIndexed: (...a: unknown[]) => mockEnsureBookIndexed(...a),
}));

const mockImportBooks = vi.fn().mockResolvedValue([{ filePath: 'x', book: { id: 'b1', title: '标题' } }]);
const mockPatchBook = vi.fn();
vi.mock('../src/stores/bookStore', () => ({
  useBookStore: {
    getState: () => ({ importBooks: mockImportBooks, patchBook: mockPatchBook }),
  },
}));

vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { getParser } from '../src/services/parsers';
import { ArticleParser } from '../src/services/parsers/article';
import { handleExtensionImport } from '../src/services/extensionImportService';
import type { ExtensionPayload, ParseSource } from '../src/services/parsers/base';

function payload(patch: Partial<ExtensionPayload> = {}): ExtensionPayload {
  return {
    url: 'https://example.com/a',
    title: '一篇文章',
    html: '<h2>小标题</h2><p>正文段落</p>',
    ...patch,
  };
}

function extSource(p: ExtensionPayload): ParseSource {
  return { type: 'extension', path: p.url, extensionPayload: p };
}

describe('getParser 路由', () => {
  it('extension 来源 → ArticleParser', () => {
    expect(getParser(extSource(payload()))).toBeInstanceOf(ArticleParser);
  });
});

describe('ArticleParser · extension 分支', () => {
  const parser = new ArticleParser();

  it('落 format=article，正文进 rawText，站点名兜底作者', async () => {
    const r = await parser.quickParse(extSource(payload({ siteName: '少数派' })));
    expect(r.format).toBe('article');
    expect(r.rawText).toContain('<h2>小标题</h2>');
    expect(r.author).toBe('少数派');
    expect(r.coverData).toBeNull();
  });

  it('title 过 clampTitle：取首行、超长截断、空则回落', async () => {
    const multiline = await parser.quickParse(extSource(payload({ title: '真标题\n正文第一段被误当标题' })));
    expect(multiline.title).toBe('真标题');

    const long = await parser.quickParse(extSource(payload({ title: '长'.repeat(200) })));
    expect(long.title.length).toBe(121); // 120 字 + 省略号

    const empty = await parser.quickParse(extSource(payload({ title: '   ' })));
    expect(empty.title).toBe('未知书名');
  });

  it('正文过消毒白名单：script 及其内容被去掉，正文标签保留', async () => {
    const r = await parser.quickParse(
      extSource(payload({ html: '<p>正文</p><script>alert(1)</script><iframe src="x"></iframe>' })),
    );
    expect(r.rawText).toContain('<p>正文</p>');
    expect(r.rawText).not.toContain('script');
    expect(r.rawText).not.toContain('alert(1)');
    expect(r.rawText).not.toContain('iframe');
  });

  it('deepParse 不触网，就地给出正文字数', async () => {
    const r = await parser.deepParse(extSource(payload({ html: '<p>一二三四五</p>' })));
    expect(r.totalChars).toBe(5);
  });
});

describe('handleExtensionImport · payload 校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindBookBySourceUrl.mockResolvedValue(null);
    mockImportBooks.mockResolvedValue([{ filePath: 'x', book: { id: 'b1', title: '标题' } }]);
  });

  it('缺 url / 缺 html / 非字符串一律忽略，不碰入库链路', async () => {
    const bad = [
      null,
      'not-an-object',
      { html: '<p>x</p>' },
      { url: 'https://a.com' },
      { url: 'https://a.com', html: '   ' },
      { url: 123, html: '<p>x</p>' },
      { url: 'https://a.com', html: ['<p>x</p>'] },
    ];
    for (const raw of bad) {
      expect(await handleExtensionImport(raw)).toBe('ignored');
    }
    expect(mockFindBookBySourceUrl).not.toHaveBeenCalled();
    expect(mockImportBooks).not.toHaveBeenCalled();
  });

  it('有效 YouTube 视频没有描述时仍可进入导入链路', async () => {
    mockFindBookBySourceUrl.mockResolvedValue(null);
    const raw = {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: '演示视频',
      html: '',
    };

    expect(await handleExtensionImport(raw)).toBe('created');
    expect(mockImportBooks).toHaveBeenCalledTimes(1);
    expect(mockImportBooks.mock.calls[0][0][0].extensionPayload).toMatchObject(raw);
  });
});

describe('handleExtensionImport · 查重分支', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockImportBooks.mockResolvedValue([{ filePath: 'x', book: { id: 'b1', title: '标题' } }]);
  });

  it('source_url 未命中 → 走 importBooks 新建（落库由既有链路接手）', async () => {
    mockFindBookBySourceUrl.mockResolvedValue(null);

    const outcome = await handleExtensionImport(payload({ siteName: '少数派', capturedAt: 1 }));

    expect(outcome).toBe('created');
    expect(mockFindBookBySourceUrl).toHaveBeenCalledWith('https://example.com/a');
    expect(mockImportBooks).toHaveBeenCalledTimes(1);
    const [sources] = mockImportBooks.mock.calls[0];
    expect(sources[0]).toMatchObject({ type: 'extension', path: 'https://example.com/a' });
    expect(sources[0].extensionPayload.html).toContain('正文段落');
    expect(mockUpdateArticleContent).not.toHaveBeenCalled();
  });

  it('source_url 命中 → 更新正文与标题，不新建、不碰索引（写侧触发已断）', async () => {
    mockFindBookBySourceUrl.mockResolvedValue({ id: 'b9', title: '旧标题', format: 'article' });

    const outcome = await handleExtensionImport(
      payload({ title: '新标题', html: '<p>新正文</p><script>alert(1)</script>' }),
    );

    expect(outcome).toBe('updated');
    expect(mockImportBooks).not.toHaveBeenCalled();
    const [bookId, title, html] = mockUpdateArticleContent.mock.calls[0];
    expect(bookId).toBe('b9');
    expect(title).toBe('新标题');
    expect(html).toContain('<p>新正文</p>');
    expect(html).not.toContain('script');
    expect(mockPatchBook).toHaveBeenCalledWith('b9', { title: '新标题' });
    // 旧索引留着变陈旧也不删（resetBookIndex 会删数据），更不重跑索引
    expect(mockResetBookIndex).not.toHaveBeenCalled();
    expect(mockEnsureBookIndexed).not.toHaveBeenCalled();
  });

  it('YouTube 重存：简介转纯文本，不写 HTML；没送简介只改标题', async () => {
    mockFindBookBySourceUrl.mockResolvedValue({ id: 'y1', title: '旧标题', format: 'transcript' });
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s';
    expect(await handleExtensionImport({ url, title: '新标题', html: '<p>第一段 &amp; 更多</p><p>00:30 第二段</p>' })).toBe('updated');
    expect(mockFindBookBySourceUrl).toHaveBeenCalledWith(url);
    expect(mockUpdateArticleContent).toHaveBeenCalledWith('y1', '新标题', '第一段 & 更多\n\n00:30 第二段');
    expect(mockPatchBook).toHaveBeenCalledWith('y1', { title: '新标题' });

    mockUpdateArticleContent.mockClear();
    expect(await handleExtensionImport({ url, title: '再改', html: '' })).toBe('updated');
    expect(mockUpdateArticleContent).not.toHaveBeenCalled();
    expect(mockUpdateBookMeta).toHaveBeenCalledWith('y1', { title: '再改' });
    expect(mockImportBooks).not.toHaveBeenCalled();
  });

  it('新建失败（解析/落库报错）不抛给事件回调，落 ignored', async () => {
    mockFindBookBySourceUrl.mockResolvedValue(null);
    mockImportBooks.mockResolvedValue([{ filePath: 'x', error: 'PARSE_FAILED', errorMessage: 'boom' }]);

    expect(await handleExtensionImport(payload())).toBe('ignored');
  });
});
