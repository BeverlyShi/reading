import { describe, it, expect, vi, beforeEach } from 'vitest';
import { webSearch } from '../webSearchService';

// 记录每次 appFetch 的 URL 与请求体（按调用顺序），用于验证 primary/fallback 顺序
const fetchCalls: Array<{ url: string; body: any }> = [];
let responder: (url: string, body: any) => any[] = () => [];

vi.mock('../httpClient', () => ({
  appFetch: vi.fn(async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    fetchCalls.push({ url, body });
    const items = responder(url, body);
    return {
      ok: true,
      json: async () => ({ results: items }),
    };
  }),
}));

vi.mock('../apiKeyStore', () => ({
  getKeychainKey: vi.fn(async () => 'test-key'),
}));

vi.mock('../env', () => ({
  isTauri: () => false, // 跳过 rerank，聚焦请求参数与供应商路由顺序
}));

const tavilyItem = { title: 'T', url: 'https://a.com/1', content: 'snippet' };
const bochaItem = { title: 'B', link: 'https://b.com/1', content: 'snippet' };

describe('webSearch topic=finance 路由 (BEV-368 方案 B)', () => {
  beforeEach(() => {
    fetchCalls.length = 0;
    responder = () => [];
  });

  it('中文查询 + topic=finance → Tavily 为 primary（覆盖中文→博查默认路由），body 含 topic', async () => {
    responder = (url) => (url.includes('tavily') ? Array(3).fill(tavilyItem) : []);
    await webSearch('特斯拉 股价', { topic: 'finance' });

    expect(fetchCalls.length).toBeGreaterThan(0);
    // primary 应先于 fallback 被调用：首个请求是 tavily
    expect(fetchCalls[0].url).toContain('tavily');
    const tavilyCall = fetchCalls.find((c) => c.url.includes('tavily'));
    expect(tavilyCall!.body.topic).toBe('finance');
  });

  it('英文查询 + topic=finance → Tavily 仍为 primary（与默认路由一致），body 含 topic', async () => {
    responder = (url) => (url.includes('tavily') ? Array(3).fill(tavilyItem) : []);
    await webSearch('Tesla stock price', { topic: 'finance' });

    expect(fetchCalls[0].url).toContain('tavily');
    const tavilyCall = fetchCalls.find((c) => c.url.includes('tavily'));
    expect(tavilyCall!.body.topic).toBe('finance');
  });

  it('无 topic：中文查询仍博查优先（回归）', async () => {
    responder = (url) => (url.includes('bochaai') ? Array(3).fill(bochaItem) : []);
    await webSearch('人工智能 最新进展');

    expect(fetchCalls[0].url).toContain('bochaai');
    // 博查请求体不应带 topic 字段（不支持该参数）
    expect(fetchCalls[0].body.topic).toBeUndefined();
  });

  it('无 topic：博查 fallback 到 Tavily 时，Tavily 请求体不含 topic', async () => {
    responder = (url) => (url.includes('tavily') ? Array(3).fill(tavilyItem) : []);
    await webSearch('人工智能 最新进展');

    const tavilyCall = fetchCalls.find((c) => c.url.includes('tavily'));
    expect(tavilyCall).toBeDefined();
    expect(tavilyCall!.body.topic).toBeUndefined();
  });
});
