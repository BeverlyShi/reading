/**
 * 订阅面板 · 粘贴网址的识别（previewFeed）
 *
 * 覆盖：按格式猜「像网址」、补协议；识别到一个 → 预览（名称、网站、最近 3 篇新 → 旧）；页面声明好几个 → 候选；
 * 没找到 → none；feed 拉不动也算识别到（名字退回域名、没有文章）；rsshub:// 跳过发现直接拉。全程打桩，不打网络。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { looksLikeFeedAddress, normalizeFeedAddress, previewFeed } from '../../src/services/feed/previewFeed';

const RSS = readFileSync(resolve(process.cwd(), 'tests/fixtures/feed', 'rss2.xml'), 'utf-8');

const ok = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/rss+xml' } });

describe('looksLikeFeedAddress / normalizeFeedAddress', () => {
  it('网址、域名写法、rsshub 路由算；关键词、带空格、空串不算', () => {
    for (const s of ['https://a.com/feed', 'http://x.org', 'www.a.com', 'sspai.com', 'blog.example.com/rss.xml', 'rsshub://github/trending']) {
      expect(looksLikeFeedAddress(s)).toBe(true);
    }
    for (const s of ['经济', 'AI', 'paul graham', '', '   ', 'rsshub://']) {
      expect(looksLikeFeedAddress(s)).toBe(false);
    }
  });

  it('不带协议的补 https://，rsshub 与带协议的原样', () => {
    expect(normalizeFeedAddress(' sspai.com ')).toBe('https://sspai.com');
    expect(normalizeFeedAddress('http://a.com')).toBe('http://a.com');
    expect(normalizeFeedAddress('rsshub://x/y')).toBe('rsshub://x/y');
  });
});

describe('previewFeed', () => {
  it('识别到一个：拉 feed 出名称、网站与最近 3 篇（新 → 旧）', async () => {
    const discover = vi.fn(async () => ({ feedUrl: 'https://a.com/feed', iconUrl: 'https://a.com/favicon.ico' }));
    const fetchImpl = vi.fn(async () => ok(RSS));
    const result = await previewFeed('a.com', { discover, fetchImpl: fetchImpl as never });
    expect(discover).toHaveBeenCalledWith('https://a.com');
    expect(result.kind).toBe('feed');
    if (result.kind !== 'feed') return;
    expect(result.feedUrl).toBe('https://a.com/feed');
    expect(result.iconUrl).toBe('https://a.com/favicon.ico');
    expect(result.title).not.toBe('');
    expect(result.items.length).toBeLessThanOrEqual(3);
    const times = result.items.map(item => item.publishedAt ?? 0);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('页面声明了好几个：给候选，不默默取第一个', async () => {
    const candidates = [{ url: 'https://a.com/posts.xml', title: '文章' }, { url: 'https://a.com/comments.xml', title: '评论' }];
    const discover = vi.fn(async () => ({ feedUrl: candidates[0].url, candidates }));
    const result = await previewFeed('https://a.com', { discover, fetchImpl: vi.fn() as never });
    expect(result).toEqual({ kind: 'choices', candidates });
  });

  it('没找到（含发现过程抛错）→ none', async () => {
    expect(await previewFeed('https://a.com', { discover: vi.fn(async () => null) })).toEqual({ kind: 'none' });
    expect(await previewFeed('https://a.com', { discover: vi.fn(async () => { throw new Error('网断了'); }) })).toEqual({ kind: 'none' });
  });

  it('识别到但拉不动：仍算识别到，名字退回域名、没有文章', async () => {
    const discover = vi.fn(async () => ({ feedUrl: 'https://www.a.com/feed' }));
    const fetchImpl = vi.fn(async () => new Response('', { status: 500 }));
    const result = await previewFeed('https://www.a.com', { discover, fetchImpl: fetchImpl as never });
    expect(result).toMatchObject({ kind: 'feed', title: 'a.com', items: [] });
  });

  it('rsshub:// 跳过发现，直接拿实例拉；拉不动就是 none', async () => {
    const discover = vi.fn();
    const result = await previewFeed('rsshub://github/trending', { discover, fetchImpl: vi.fn(async () => ok(RSS)) as never });
    expect(discover).not.toHaveBeenCalled();
    expect(result).toMatchObject({ kind: 'feed', feedUrl: 'rsshub://github/trending' });
    expect(await previewFeed('rsshub://x/y', { discover, fetchImpl: vi.fn(async () => { throw new Error('限流'); }) as never }))
      .toEqual({ kind: 'none' });
  });
});
