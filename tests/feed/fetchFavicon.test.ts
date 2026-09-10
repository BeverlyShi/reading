/**
 * 收件箱 · 源站图标
 *
 * 覆盖（技术方案 §5.5）：发现阶段给了地址就用它 ／ 没给就按站点根探 /favicon.ico ／
 * 抓不到、太大、地址都没有一律返回 null（UI 有首字母头像兜底，抓图标不该是个错误）。
 * fetch 全靠注入，不打网络。
 */
import { describe, it, expect, vi } from 'vitest';
import { fetchFavicon } from '../../src/services/feed/fetchFavicon';

function iconResponse(bytes: number[], contentType = 'image/png'): Response {
  return {
    ok: true,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  } as unknown as Response;
}

describe('fetchFavicon', () => {
  it('优先抓发现阶段给的地址，转成 data URL', async () => {
    const fetchImpl = vi.fn(async () => iconResponse([1, 2, 3]));

    const result = await fetchFavicon('https://a.example.com/icon.png', 'https://a.example.com', fetchImpl);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://a.example.com/icon.png');
    expect(result).toBe(`data:image/png;base64,${btoa('\x01\x02\x03')}`);
  });

  it('没给地址就按站点根探 /favicon.ico', async () => {
    const fetchImpl = vi.fn(async () => iconResponse([9], 'image/x-icon'));

    const result = await fetchFavicon(null, 'https://a.example.com/blog', fetchImpl);

    expect(fetchImpl.mock.calls[0][0]).toBe('https://a.example.com/favicon.ico');
    expect(result).toBe(`data:image/x-icon;base64,${btoa('\x09')}`);
  });

  it('第一个候选失败时退到下一个', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(iconResponse([7]));

    const result = await fetchFavicon('https://a.example.com/icon.png', 'https://a.example.com', fetchImpl);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result).toBe(`data:image/png;base64,${btoa('\x07')}`);
  });

  it.each([
    ['响应不是 2xx', { ok: false, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) }],
    ['图标大得不像图标', iconResponse(new Array(70 * 1024).fill(1))],
    ['空响应', iconResponse([])],
  ])('%s 时留空', async (_name, response) => {
    const fetchImpl = vi.fn(async () => response as unknown as Response);

    expect(await fetchFavicon('https://a.example.com/icon.png', null, fetchImpl)).toBeNull();
  });

  it('连地址都没有时不瞎猜', async () => {
    const fetchImpl = vi.fn();

    expect(await fetchFavicon(null, null, fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
