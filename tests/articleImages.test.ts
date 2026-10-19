/**
 * 文章图片本地化 · 前端编排（插件导入批次 3）
 *
 * 覆盖：
 *   - 外链 img 提取：跳过 data:/asset: 等已就地或已本地化的图，重复 URL 去重
 *   - src 改写：下载成功的图改成 convertFileSrc 产出的本地地址，写回 raw_text
 *   - 单张失败降级：失败的那张保留原外链，其余照常本地化
 *   - 无外链 / 全部失败：不写库
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/services/env', () => ({ isTauri: () => true }));

const mockInvoke = vi.fn();
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: (...a: unknown[]) => mockInvoke(...a),
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}));

const mockGetContentRawText = vi.fn();
vi.mock('../src/services/contentRawService', () => ({
  getContentRawText: (...a: unknown[]) => mockGetContentRawText(...a),
}));

const mockUpdateArticleRawText = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/services/bookService', () => ({
  updateArticleRawText: (...a: unknown[]) => mockUpdateArticleRawText(...a),
}));

import {
  extractRemoteImageUrls,
  hasRemoteImages,
  imageFileName,
  localizeArticleImages,
} from '../src/services/articleImageService';
import { sanitizeArticleHtml } from '../src/services/htmlSanitize';

describe('消毒白名单放行本地化后的图片地址', () => {
  it('asset:// 与 http://asset.localhost 保留，javascript: 仍被拦', () => {
    // 本地化后的 src 若被消毒掉，阅读器就是一片空图——这条是防回归
    expect(sanitizeArticleHtml('<img src="asset://localhost/a.png">')).toContain('asset://localhost/a.png');
    expect(sanitizeArticleHtml('<img src="http://asset.localhost/a.png">')).toContain('http://asset.localhost/a.png');
    expect(sanitizeArticleHtml('<img src="https://img.cn/a.png">')).toContain('https://img.cn/a.png');
    expect(sanitizeArticleHtml('<img src="data:image/png;base64,AAAA">')).toContain('data:image/png');
    expect(sanitizeArticleHtml('<a href="javascript:alert(1)">x</a>')).not.toContain('javascript:');
  });
});

describe('外链图片识别', () => {
  it('只挑 http(s) 图，data:/asset: 与相对路径跳过', () => {
    const html = `
      <p>正文</p>
      <img src="https://img.cn/a.png">
      <img src="http://img.cn/b.jpg">
      <img src="data:image/png;base64,AAAA">
      <img src="asset://localhost/x.png">
      <img src="/local/c.png">
      <img>
    `;
    expect(extractRemoteImageUrls(html)).toEqual(['https://img.cn/a.png', 'http://img.cn/b.jpg']);
  });

  it('同一 URL 出现多次只算一张', () => {
    const html = '<img src="https://img.cn/a.png"><img src="https://img.cn/a.png">';
    expect(extractRemoteImageUrls(html)).toEqual(['https://img.cn/a.png']);
  });

  it('hasRemoteImages 是补跑判据：全本地化后为 false', () => {
    expect(hasRemoteImages('<p>纯文字</p>')).toBe(false);
    expect(hasRemoteImages('<img src="asset://localhost/a.png">')).toBe(false);
    expect(hasRemoteImages('<img src="https://img.cn/a.png">')).toBe(true);
  });

  it('文件名同 URL 稳定、异 URL 不同，URL 带扩展名则附上', () => {
    expect(imageFileName('https://img.cn/a.png')).toBe(imageFileName('https://img.cn/a.png'));
    expect(imageFileName('https://img.cn/a.png')).not.toBe(imageFileName('https://img.cn/b.png'));
    expect(imageFileName('https://img.cn/a.png')).toMatch(/^[0-9a-f]{16}\.png$/);
    // 微信图床这类看不出格式的 URL：只给 hash，扩展名交给 Rust 按 Content-Type 定
    expect(imageFileName('https://mmbiz.qpic.cn/x/640?wx_fmt=jpeg')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('localizeArticleImages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockReset();
  });

  it('逐张下载并改写 src，改写后的正文写回 raw_text', async () => {
    mockGetContentRawText.mockResolvedValue(
      '<p>正文</p><img src="https://img.cn/a.png"><img src="https://img.cn/b.png">',
    );
    mockInvoke.mockImplementation((_cmd: string, args: { url: string }) =>
      Promise.resolve(`/data/article_images/b1/${args.url.endsWith('a.png') ? 'aaa.png' : 'bbb.png'}`),
    );

    expect(await localizeArticleImages('b1', 'https://site.com/post')).toBe(2);

    // 下载带上原文 URL 作 referer（防盗链图床据此放行）
    expect(mockInvoke).toHaveBeenCalledWith('download_article_image', {
      url: 'https://img.cn/a.png',
      referer: 'https://site.com/post',
      destDir: 'b1',
      fileName: imageFileName('https://img.cn/a.png'),
    });

    const [bookId, html] = mockUpdateArticleRawText.mock.calls[0];
    expect(bookId).toBe('b1');
    expect(html).toContain('asset://localhost/');
    expect(html).not.toContain('https://img.cn/');
    expect(html).toContain('<p>正文</p>');
  });

  it('单张失败只降级那一张，其余照常本地化', async () => {
    mockGetContentRawText.mockResolvedValue(
      '<img src="https://img.cn/ok.png"><img src="https://img.cn/bad.png">',
    );
    mockInvoke.mockImplementation((_cmd: string, args: { url: string }) =>
      args.url.includes('bad') ? Promise.reject(new Error('HTTP 403')) : Promise.resolve('/data/ok.png'),
    );

    expect(await localizeArticleImages('b1')).toBe(1);

    const html = mockUpdateArticleRawText.mock.calls[0][1] as string;
    expect(html).toContain('https://img.cn/bad.png');
    expect(html).not.toContain('https://img.cn/ok.png');
  });

  it('正文没有外链图 → 不下载不写库', async () => {
    mockGetContentRawText.mockResolvedValue('<p>纯文字</p><img src="asset://localhost/a.png">');

    expect(await localizeArticleImages('b1')).toBe(0);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockUpdateArticleRawText).not.toHaveBeenCalled();
  });

  it('全部下载失败 → 保留原样，不写库', async () => {
    mockGetContentRawText.mockResolvedValue('<img src="https://img.cn/a.png">');
    mockInvoke.mockRejectedValue(new Error('超时'));

    expect(await localizeArticleImages('b1')).toBe(0);
    expect(mockUpdateArticleRawText).not.toHaveBeenCalled();
  });

  it('同一 URL 重复出现只下一次', async () => {
    mockGetContentRawText.mockResolvedValue(
      '<img src="https://img.cn/a.png"><img src="https://img.cn/a.png">',
    );
    mockInvoke.mockResolvedValue('/data/a.png');

    await localizeArticleImages('b1');
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    const html = mockUpdateArticleRawText.mock.calls[0][1] as string;
    expect(html).not.toContain('https://img.cn/a.png');
  });
});
