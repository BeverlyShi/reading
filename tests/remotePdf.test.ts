/**
 * 网址导入 PDF · 识别与元数据
 *
 * 覆盖：
 *   - arxiv 网址归一 / 取编号 / 按网址形态认 PDF
 *   - fetchArxivMeta 解析 Atom，任何失败返回 null
 *   - ArticleParser 抓到 PDF 响应（content-type 或 %PDF- 开头）抛 RemotePdfError，不当网页正文存下
 *   - 订阅全文抓到 PDF 返回 null，不出乱码
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockAppFetch = vi.fn();
vi.mock('../src/services/httpClient', () => ({
  appFetch: (...args: unknown[]) => mockAppFetch(...args),
}));

import {
  RemotePdfError,
  arxivIdOf,
  fetchArxivMeta,
  looksLikePdfUrl,
  normalizeArxivUrl,
} from '../src/services/remotePdf';
import { ArticleParser } from '../src/services/parsers/article';
import { fetchFullContent } from '../src/services/feed/fetchFullContent';

beforeEach(() => {
  mockAppFetch.mockReset();
});

describe('arxivIdOf', () => {
  it('新格式、带版本号、老格式都认', () => {
    expect(arxivIdOf('https://arxiv.org/abs/2312.08935')).toBe('2312.08935');
    expect(arxivIdOf('https://arxiv.org/pdf/2312.08935')).toBe('2312.08935');
    expect(arxivIdOf('https://arxiv.org/pdf/2312.08935v2')).toBe('2312.08935v2');
    expect(arxivIdOf('https://arxiv.org/pdf/2312.08935v2.pdf')).toBe('2312.08935v2');
    expect(arxivIdOf('http://www.arxiv.org/abs/2312.08935/')).toBe('2312.08935');
    expect(arxivIdOf('https://arxiv.org/abs/cs/0112017')).toBe('cs/0112017');
    expect(arxivIdOf('https://arxiv.org/pdf/math.GT/0309136v1')).toBe('math.GT/0309136v1');
  });

  it('非 arxiv 论文页返回 null', () => {
    expect(arxivIdOf('https://example.com/abs/2312.08935')).toBeNull();
    expect(arxivIdOf('https://arxiv.org/list/cs.AI/recent')).toBeNull();
    expect(arxivIdOf('https://arxiv.org/')).toBeNull();
    expect(arxivIdOf('not a url')).toBeNull();
  });
});

describe('normalizeArxivUrl', () => {
  it('abs 与 pdf 统一成 https://arxiv.org/pdf/<id>', () => {
    expect(normalizeArxivUrl('https://arxiv.org/abs/2312.08935')).toBe('https://arxiv.org/pdf/2312.08935');
    expect(normalizeArxivUrl('http://arxiv.org/abs/2312.08935v2')).toBe('https://arxiv.org/pdf/2312.08935v2');
    expect(normalizeArxivUrl('https://arxiv.org/pdf/2312.08935')).toBe('https://arxiv.org/pdf/2312.08935');
    expect(normalizeArxivUrl('https://arxiv.org/pdf/2312.08935.pdf')).toBe('https://arxiv.org/pdf/2312.08935');
    expect(normalizeArxivUrl('https://arxiv.org/abs/cs/0112017')).toBe('https://arxiv.org/pdf/cs/0112017');
  });

  it('其他网址原样返回', () => {
    const urls = ['https://example.com/post', 'https://example.com/a.pdf?x=1', 'https://arxiv.org/list/cs.AI/recent'];
    for (const u of urls) expect(normalizeArxivUrl(u)).toBe(u);
  });
});

describe('looksLikePdfUrl', () => {
  it('arxiv 论文与 .pdf 结尾（忽略大小写和 query）', () => {
    expect(looksLikePdfUrl('https://arxiv.org/pdf/2312.08935')).toBe(true);
    expect(looksLikePdfUrl('https://arxiv.org/abs/2312.08935')).toBe(true);
    expect(looksLikePdfUrl('https://example.com/papers/foo.pdf')).toBe(true);
    expect(looksLikePdfUrl('https://example.com/papers/FOO.PDF?download=1#p2')).toBe(true);
  });

  it('普通网页不算', () => {
    expect(looksLikePdfUrl('https://example.com/post')).toBe(false);
    expect(looksLikePdfUrl('https://example.com/post?file=a.pdf')).toBe(false);
    expect(looksLikePdfUrl('https://example.com/pdf-guide')).toBe(false);
  });
});

const ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title type="html">ArXiv Query: id_list=2312.08935</title>
  <entry>
    <id>http://arxiv.org/abs/2312.08935v3</id>
    <title>Math-Shepherd: Verify and Reinforce LLMs
      Step-by-step without Human Annotations</title>
    <author><name>Peiyi Wang</name></author>
    <author><name>Lei Li</name></author>
    <author><name>Zhifang Sui</name></author>
  </entry>
</feed>`;

function textResponse(body: string, init: { status?: number; contentType?: string } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.contentType ? { 'content-type': init.contentType } : {},
  });
}

describe('fetchArxivMeta', () => {
  it('取 entry 的标题（压缩空白）与作者列表', async () => {
    mockAppFetch.mockResolvedValue(textResponse(ATOM, { contentType: 'application/atom+xml' }));
    const meta = await fetchArxivMeta('2312.08935');
    expect(meta).toEqual({
      title: 'Math-Shepherd: Verify and Reinforce LLMs Step-by-step without Human Annotations',
      author: 'Peiyi Wang, Lei Li, Zhifang Sui',
    });
    expect(mockAppFetch.mock.calls[0][0]).toBe('https://export.arxiv.org/api/query?id_list=2312.08935');
  });

  it('网络失败、HTTP 错误、没有 entry、坏 XML 都返回 null', async () => {
    mockAppFetch.mockRejectedValueOnce(new Error('offline'));
    expect(await fetchArxivMeta('2312.08935')).toBeNull();
    mockAppFetch.mockResolvedValueOnce(textResponse('', { status: 503 }));
    expect(await fetchArxivMeta('2312.08935')).toBeNull();
    mockAppFetch.mockResolvedValueOnce(textResponse('<feed xmlns="http://www.w3.org/2005/Atom"></feed>'));
    expect(await fetchArxivMeta('2312.08935')).toBeNull();
    mockAppFetch.mockResolvedValueOnce(textResponse('<feed><entry>'));
    expect(await fetchArxivMeta('2312.08935')).toBeNull();
  });
});

describe('ArticleParser 认出 PDF 响应', () => {
  const url = 'https://example.com/download?id=42';

  it('content-type 是 application/pdf 抛 RemotePdfError', async () => {
    mockAppFetch.mockResolvedValue(textResponse('%PDF-1.7 binary', { contentType: 'application/pdf' }));
    const err = await new ArticleParser().quickParse({ type: 'path', path: url }).catch(e => e);
    expect(err).toBeInstanceOf(RemotePdfError);
    expect((err as RemotePdfError).url).toBe(url);
  });

  it('类型乱报但正文以 %PDF- 开头也抛 RemotePdfError', async () => {
    mockAppFetch.mockResolvedValue(textResponse('%PDF-1.5\n%âãÏÓ\n1 0 obj', { contentType: 'text/html' }));
    await expect(new ArticleParser().quickParse({ type: 'path', path: url })).rejects.toBeInstanceOf(RemotePdfError);
  });

  it('普通网页照旧解析', async () => {
    mockAppFetch.mockResolvedValue(textResponse(
      '<html><head><title>标题</title></head><body><article><h1>标题</h1><p>正文段落。</p></article></body></html>',
      { contentType: 'text/html; charset=utf-8' },
    ));
    const r = await new ArticleParser().quickParse({ type: 'path', path: 'https://example.com/post' });
    expect(r.format).toBe('article');
    expect(r.rawText).toContain('正文段落');
  });

  it('订阅全文抓到 PDF 返回 null，不出乱码', async () => {
    mockAppFetch.mockResolvedValue(textResponse('%PDF-1.7', { contentType: 'application/pdf' }));
    expect(await fetchFullContent(url)).toBeNull();
  });
});
