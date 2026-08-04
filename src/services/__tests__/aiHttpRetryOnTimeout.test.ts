/**
 * aiFetch 的 retryOnTimeout 开关单测。
 *
 * 背景：上下文注释把整章全文塞进 system 消息（6000+ prompt token），实测正常返回要
 * 29.6s~96s。超时后重试同一个大 prompt 只会把耗时和 token 成倍烧掉，故该链路声明
 * retryOnTimeout: false。本文件把关三件事：
 *  ① 缺省仍重试（不改动存量调用方行为）；
 *  ② 传 false 时超时即放弃，只发一次；
 *  ③ 传 false 不影响 5xx/429 的重试（那是真·瞬时抖动，值得重试）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// appFetch 由各用例自行改写行为；默认永挂（模拟服务端迟迟不返回 → 触发 aiFetch 超时）
const appFetch = vi.fn();
vi.mock('../httpClient', () => ({
  appFetch: (...args: unknown[]) => appFetch(...args),
}));

const { aiFetch } = await import('../aiHttp');

/** 永不 resolve，但响应内部 abort（超时）→ 抛 AbortError，等价真实 fetch 的超时表现 */
function hangUntilAborted(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () =>
      reject(new DOMException('Aborted', 'AbortError')),
    );
  });
}

describe('aiFetch retryOnTimeout', () => {
  beforeEach(() => {
    appFetch.mockReset();
  });

  it('缺省行为不变：超时仍按 retries 重试', async () => {
    appFetch.mockImplementation(hangUntilAborted);

    await expect(
      aiFetch('http://x/chat', { method: 'POST' }, { timeoutMs: 10, retries: 2 }),
    ).rejects.toThrow(/超时/);

    // 首发 + 2 次重试
    expect(appFetch).toHaveBeenCalledTimes(3);
  });

  it('retryOnTimeout: false → 超时只发一次，不重试', async () => {
    appFetch.mockImplementation(hangUntilAborted);

    await expect(
      aiFetch('http://x/chat', { method: 'POST' },
        { timeoutMs: 10, retries: 2, retryOnTimeout: false }),
    ).rejects.toThrow(/超时/);

    expect(appFetch).toHaveBeenCalledTimes(1);
  });

  it('retryOnTimeout: false 不影响 5xx 重试', async () => {
    // 前两次 503，第三次成功——服务端过载是瞬时抖动，仍应重试
    appFetch
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const res = await aiFetch('http://x/chat', { method: 'POST' },
      { timeoutMs: 5_000, retries: 2, retryOnTimeout: false });

    expect(res.status).toBe(200);
    expect(appFetch).toHaveBeenCalledTimes(3);
  });

  it('retryOnTimeout: false 不影响网络错重试', async () => {
    appFetch
      .mockRejectedValueOnce(new TypeError('Network error'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const res = await aiFetch('http://x/chat', { method: 'POST' },
      { timeoutMs: 5_000, retries: 2, retryOnTimeout: false });

    expect(res.status).toBe(200);
    expect(appFetch).toHaveBeenCalledTimes(2);
  });
});
