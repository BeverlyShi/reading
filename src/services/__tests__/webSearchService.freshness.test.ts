import { describe, it, expect, vi, beforeEach } from 'vitest';
import { webSearch } from '../webSearchService';

// 记录每次 appFetch 的 URL 与请求体，返回可配置结果
const fetchCalls: Array<{ url: string; body: any }> = [];
let responder: (url: string, body: any) => any[] = () => [];

vi.mock('../httpClient', () => ({
  appFetch: vi.fn(async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    fetchCalls.push({ url, body });
    const items = responder(url, body);
    return {
      ok: true,
      json: async () =>
        url.includes('tavily')
          ? { results: items }
          : { results: items },
    };
  }),
}));

vi.mock('../apiKeyStore', () => ({
  getKeychainKey: vi.fn(async () => 'test-key'),
}));

vi.mock('../env', () => ({
  isTauri: () => false, // 跳过 rerank，聚焦请求参数与重试链路
}));

const tavilyItem = { title: 'T', url: 'https://a.com/1', content: 'snippet' };
const bochaItem = { title: 'B', link: 'https://b.com/1', content: 'snippet' };

describe('webSearch freshness 参数映射与降级重试 (BEV-329)', () => {
  beforeEach(() => {
    fetchCalls.length = 0;
    responder = () => [];
  });

  it('英文查询：Tavily time_range 直接透传 day/week/month/year（不许 1d/1w 写法）', async () => {
    responder = (url) => (url.includes('tavily') ? Array(3).fill(tavilyItem) : []);
    await webSearch('latest news about Anthropic', { freshness: 'week' });

    const tavilyCall = fetchCalls.find((c) => c.url.includes('tavily'));
    expect(tavilyCall).toBeDefined();
    expect(tavilyCall!.body.time_range).toBe('week');
  });

  it('中文查询：博查 freshness 映射为 oneDay/oneWeek/oneMonth/oneYear', async () => {
    responder = (url) => (url.includes('bochaai') ? Array(3).fill(bochaItem) : []);
    await webSearch('人工智能 最新进展', { freshness: 'week' });

    const bochaCall = fetchCalls.find((c) => c.url.includes('bochaai'));
    expect(bochaCall).toBeDefined();
    expect(bochaCall!.body.freshness).toBe('oneWeek');
  });

  it('带 freshness 两家全空 → 去掉 freshness 重试一次，重试成功则不判不可用', async () => {
    responder = (url, body) => {
      // 带时效参数时两家都空，去掉后 tavily 有结果
      const hasFreshness = body.time_range !== undefined || body.freshness !== undefined;
      if (hasFreshness) return [];
      return url.includes('tavily') ? Array(3).fill(tavilyItem) : [];
    };
    const { unavailable, results, traceMeta } = await webSearch('latest news', { freshness: 'day' });

    expect(unavailable).toBe(false);
    expect(results.length).toBeGreaterThan(0);
    expect(traceMeta?.retriedWithoutFreshness).toBe(true);
    expect(traceMeta?.freshness).toBe('day');
    // 首链 2 次（主+fallback）带时效，重试链不带
    const withFreshness = fetchCalls.filter((c) => c.body.time_range || c.body.freshness);
    const without = fetchCalls.filter((c) => !c.body.time_range && !c.body.freshness);
    expect(withFreshness.length).toBe(2);
    expect(without.length).toBeGreaterThan(0);
  });

  it('不带 freshness 两家全空 → 判不可用，且不做多余重试', async () => {
    responder = () => [];
    const { unavailable, traceMeta } = await webSearch('latest news');

    expect(unavailable).toBe(true);
    expect(traceMeta?.retriedWithoutFreshness).toBeUndefined();
    expect(fetchCalls.length).toBe(2); // 主 + fallback，各一次
  });
});
