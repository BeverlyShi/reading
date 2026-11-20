/**
 * DeepSeek 独立接口客户端（假 fetch，不真调）：请求形状、结果解析、错误翻成人话、超时、识字的保活空行与标记清理，
 * 以及扫描版 PDF 识字的几样小工具（费用、超限、按页对齐）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  cleanOcrText,
  deepseekFetch,
  deepseekHttpError,
  deepseekOcr,
  deepseekSearch,
  DeepseekToolError,
} from '../index.js';
import { formatOcrCost, mergeOcrIntoPages, ocrCostCny, ocrLimitReason, ocrPdfFile } from '../pdfOcr.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fetcher, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('搜索', () => {
  it('Bearer 鉴权、JSON 请求体，结果字段改成驼峰', async () => {
    const { fetcher, calls } = fakeFetch(() => json({
      results: [{ rerank_score: 2.1, title: 'T', url: 'https://a.test', snippet: 's', summary: '', content: '', site_name: 'A', date: '2026-11-01', authority: 'high' }],
    }));
    const out = await deepseekSearch({ query: ' 深度学习 site:arxiv.org ', count: 99 }, { apiKey: 'k', fetcher });
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/tools/search');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer k');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ query: '深度学习 site:arxiv.org', count: 50, need_content: false });
    expect(out).toEqual([{ rerankScore: 2.1, title: 'T', url: 'https://a.test', snippet: 's', summary: '', content: '', siteName: 'A', date: '2026-11-01', authority: 'high' }]);
  });

  it('搜索词超过 128 字、没有 Key：不发请求直接报', async () => {
    const { fetcher, calls } = fakeFetch(() => json({ results: [] }));
    await expect(deepseekSearch({ query: 'x'.repeat(129) }, { apiKey: 'k', fetcher })).rejects.toThrow(/1–128/);
    await expect(deepseekSearch({ query: 'x' }, { apiKey: '', fetcher })).rejects.toThrow(/还没有填 DeepSeek API Key/);
    expect(calls).toHaveLength(0);
  });

  it('超时翻成「多少秒内没有响应」；调用方取消原样抛', async () => {
    const hang = (call: Call) => new Promise<Response>((_, reject) => {
      call.init.signal?.addEventListener('abort', () => reject(call.init.signal?.reason));
    });
    const { fetcher } = fakeFetch(hang);
    const err = await deepseekSearch({ query: 'x' }, { apiKey: 'k', fetcher, timeoutMs: 20 }).catch(e => e);
    expect(err).toBeInstanceOf(DeepseekToolError);
    expect(err.code).toBe('timeout');
    const ctrl = new AbortController();
    const p = deepseekSearch({ query: 'x' }, { apiKey: 'k', fetcher, signal: ctrl.signal }).catch(e => e);
    ctrl.abort();
    expect(await p).not.toBeInstanceOf(DeepseekToolError);
  });

  it('网络错翻成「连不上 DeepSeek」', async () => {
    const { fetcher } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    await expect(deepseekSearch({ query: 'x' }, { apiKey: 'k', fetcher })).rejects.toThrow(/连不上 DeepSeek（fetch failed）/);
  });
});

describe('HTTP 错误翻成人话', () => {
  it.each([
    [401, 'auth', /Key 无效/],
    [402, 'balance', /余额不足.*充值/],
    [408, 'timeout', /超时/],
    [413, 'too_large', /100 MiB/],
    [429, 'rate_limit', /稍后再试/],
    [503, 'server', /服务暂时出错（503）/],
  ])('%i → %s', async (status, code, re) => {
    const { fetcher } = fakeFetch(() => json({ error: { message: 'x' } }, status));
    const err = await deepseekSearch({ query: 'x' }, { apiKey: 'k', fetcher }).catch(e => e);
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
    expect(err.message).toMatch(re);
  });

  it('读网页的 403 / 404 有专门的说法；英文版', () => {
    expect(deepseekHttpError('fetch', 403).message).toMatch(/安全策略拒绝/);
    expect(deepseekHttpError('fetch', 404).message).toMatch(/没有取到可用的内容/);
    expect(deepseekHttpError('ocr', 402, 'en').message).toMatch(/balance is insufficient.*top up/);
    expect(deepseekHttpError('ocr', 429, 'en').message).toMatch(/too many OCR jobs/);
  });

  it('400 带上接口给的说明', async () => {
    const { fetcher } = fakeFetch(() => json({ error: { message: 'bad query' } }, 400));
    await expect(deepseekSearch({ query: 'x' }, { apiKey: 'k', fetcher })).rejects.toThrow(/请求参数不对（bad query）/);
  });
});

describe('读网页', () => {
  it('发网址，回标题和 Markdown 正文', async () => {
    const { fetcher, calls } = fakeFetch(() => json({ title: '标题', content: '# 正文' }));
    expect(await deepseekFetch('https://a.test/x', { apiKey: 'k', fetcher })).toEqual({ title: '标题', content: '# 正文' });
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/tools/fetch');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ url: 'https://a.test/x' });
  });
});

describe('识字', () => {
  it('multipart 只带 file 和 purpose；保活空行后的 JSON 照常解析', async () => {
    const { fetcher, calls } = fakeFetch(() => new Response(`\n\n\n${JSON.stringify({
      object: 'ocr.result',
      page_count: 2,
      pages: [{ index: 0, text: '甲', finish_reason: 'stop' }, { index: 1, text: '乙', finish_reason: 'length' }],
    })}\n`, { status: 200 }));
    const out = await deepseekOcr({ data: new Uint8Array([1, 2, 3]), name: 'a.pdf' }, { apiKey: 'k', fetcher });
    expect(out).toEqual({ pageCount: 2, pages: [{ index: 0, text: '甲', finishReason: 'stop' }, { index: 1, text: '乙', finishReason: 'length' }] });
    const form = calls[0].init.body as FormData;
    expect([...form.keys()].sort()).toEqual(['file', 'purpose']);
    expect(form.get('purpose')).toBe('text_recognition');
    expect((form.get('file') as File).name).toBe('a.pdf');
  });

  it('HTTP 200 里带 error 也算失败', async () => {
    const { fetcher } = fakeFetch(() => json({ error: { message: 'page render failed' } }));
    await expect(deepseekOcr({ data: new Uint8Array([1]), name: 'a.pdf' }, { apiKey: 'k', fetcher }))
      .rejects.toThrow(/DeepSeek 识字失败（page render failed）/);
    const { fetcher: f2 } = fakeFetch(() => json({ error: { code: 402, message: 'no money' } }));
    const err = await deepseekOcr({ data: new Uint8Array([1]), name: 'a.pdf' }, { apiKey: 'k', fetcher: f2 }).catch(e => e);
    expect(err.code).toBe('balance');
  });

  it('清掉 ref / det / box 标记与坐标，正文留下', () => {
    const raw = '<｜ref｜>text<｜/ref｜><｜det｜>[[12, 30, 400, 80]]<｜/det｜>\n第一章 总论\n<|ref|>第二段<|/ref|> 接着 [[1,2,3,4], [5,6,7,8]]\n<｜box｜>[[1, 2, 3, 4]]<｜/box｜>结尾';
    expect(cleanOcrText(raw)).toBe('第一章 总论\n第二段 接着\n结尾');
  });
});

describe('扫描版 PDF 识字的小工具', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wenji-ocr-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('费用：$0.225 / 千页 × 7.2，向上取到角，最少一角', () => {
    expect(ocrCostCny(150)).toBe(0.3);
    expect(ocrCostCny(1000)).toBe(1.7);
    expect(ocrCostCny(1)).toBe(0.1);
    expect(formatOcrCost(300, 'zh')).toBe('约 ¥0.5');
  });

  it('超过 1000 页或 100 MiB 识不了', () => {
    expect(ocrLimitReason('书', 1001, 10, 'zh')).toMatch(/1001 页.*最多 1000 页/);
    expect(ocrLimitReason('书', 10, 101 * 1024 * 1024, 'zh')).toMatch(/101 MiB.*最多 100 MiB/);
    expect(ocrLimitReason('书', 1000, 100 * 1024 * 1024, 'zh')).toBeNull();
  });

  it('整本识字：页码 = index + 1，没识别完的标出来', async () => {
    const file = join(dir, '扫描.pdf');
    writeFileSync(file, Buffer.from('%PDF-1.4'));
    const { fetcher } = fakeFetch(() => json({
      page_count: 2,
      pages: [{ index: 1, text: '<｜ref｜>乙<｜/ref｜>', finish_reason: 'length' }, { index: 0, text: '甲', finish_reason: 'stop' }],
    }));
    expect(await ocrPdfFile(file, { apiKey: 'k', fetcher })).toEqual([
      { page: 1, text: '甲', truncated: false },
      { page: 2, text: '乙', truncated: true },
    ]);
  });

  it('并进逐页行：识出来的换掉，没覆盖到的照旧', () => {
    const pages = [{ page: 1, text: '', hasText: false }, { page: 2, text: '', hasText: false }];
    expect(mergeOcrIntoPages(pages, [{ page: 2, text: '乙', truncated: false }])).toEqual([{ page: 1, text: '' }, { page: 2, text: '乙' }]);
  });
});
