/**
 * 收件箱 · feed 自动发现
 *
 * 覆盖（技术方案 §5.5 四步）：贴 feed 直链 / 贴首页靠 link[rel=alternate] /
 * 首页没线索时探常见路径 / 都没有给 null。favicon 只回地址不下载。
 * 全程 mock fetch，不打网络。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { discoverFeed } from '../../src/services/feed/discoverFeed';

const fixture = (name: string) =>
  readFileSync(resolve(process.cwd(), 'tests/fixtures/feed', name), 'utf-8');

const RSS = fixture('rss2.xml');
const HTML = fixture('site-with-link.html');
const BARE_HTML = '<!doctype html><html><head><title>无线索</title></head><body>纯页面</body></html>';

function ok(body: string, contentType: string): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': contentType }),
    text: async () => body,
  } as unknown as Response;
}

function notFound(): Response {
  return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as unknown as Response;
}

/** 按 URL 查表的假 fetch：表里没有的一律 404。 */
function fakeFetch(routes: Record<string, Response | (() => Response)>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const hit = routes[url];
    if (!hit) return notFound();
    return typeof hit === 'function' ? hit() : hit;
  });
}

describe('discoverFeed', () => {
  it('① 贴进来的就是 feed：原样返回', async () => {
    const fetchImpl = fakeFetch({
      'https://dengxia.example.com/feed.xml': ok(RSS, 'application/rss+xml; charset=utf-8'),
    });
    const found = await discoverFeed('https://dengxia.example.com/feed.xml', fetchImpl);
    expect(found).toEqual({ feedUrl: 'https://dengxia.example.com/feed.xml' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('① Content-Type 是 text/plain 也认（按正文开头判）', async () => {
    const fetchImpl = fakeFetch({ 'https://x.example.com/rss': ok(RSS, 'text/plain') });
    expect(await discoverFeed('https://x.example.com/rss', fetchImpl))
      .toEqual({ feedUrl: 'https://x.example.com/rss' });
  });

  it('② 首页：取 link[rel=alternate] 并解析成绝对地址，顺带带回 favicon 地址', async () => {
    const fetchImpl = fakeFetch({
      'https://dengxia.example.com/': ok(HTML, 'text/html'),
    });
    const found = await discoverFeed('https://dengxia.example.com/', fetchImpl);
    expect(found).toEqual({
      feedUrl: 'https://dengxia.example.com/feed.xml',
      iconUrl: 'https://dengxia.example.com/static/favicon.png',
    });
    // favicon 只回地址，发现阶段不下载
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('② 首页声明了好几个订阅地址：第一个当 feedUrl，全部候选（带标题、去重）放进 candidates', async () => {
    const page = '<!doctype html><html><head>'
      + '<link rel="alternate" type="application/rss+xml" title="全部文章" href="/feed">'
      + '<link rel="alternate" type="application/atom+xml" title="只看播客" href="https://multi.example.com/podcast.xml">'
      + '<link rel="alternate" type="application/rss+xml" href="/feed">'
      + '<link rel="alternate" type="text/html" href="/en">'
      + '</head><body></body></html>';
    const fetchImpl = fakeFetch({ 'https://multi.example.com/': ok(page, 'text/html') });
    const found = await discoverFeed('https://multi.example.com/', fetchImpl);
    expect(found?.feedUrl).toBe('https://multi.example.com/feed');
    expect(found?.candidates).toEqual([
      { url: 'https://multi.example.com/feed', title: '全部文章' },
      { url: 'https://multi.example.com/podcast.xml', title: '只看播客' },
    ]);
  });

  it('③ 首页没线索：依次探常见路径，命中即止；favicon 兜底 /favicon.ico', async () => {
    const fetchImpl = fakeFetch({
      'https://bare.example.com/': ok(BARE_HTML, 'text/html'),
      'https://bare.example.com/rss.xml': ok(RSS, 'application/xml'),
    });
    const found = await discoverFeed('https://bare.example.com/', fetchImpl);
    expect(found).toEqual({
      feedUrl: 'https://bare.example.com/rss.xml',
      iconUrl: 'https://bare.example.com/favicon.ico',
    });
    // 首页 + /feed（404）+ /rss.xml（命中）＝ 3 次，后面的路径不再探
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('④ 什么都没有：给 null', async () => {
    const fetchImpl = fakeFetch({ 'https://empty.example.com/': ok(BARE_HTML, 'text/html') });
    expect(await discoverFeed('https://empty.example.com/', fetchImpl)).toBeNull();
  });

  it('首次请求直接抛（网络错/证书错）也不崩，继续探常见路径', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://down.example.com/') throw new Error('network down');
      if (url === 'https://down.example.com/feed') return ok(RSS, 'application/xml');
      return notFound();
    });
    expect(await discoverFeed('https://down.example.com/', fetchImpl))
      .toEqual({ feedUrl: 'https://down.example.com/feed', iconUrl: undefined });
  });
});
