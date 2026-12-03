/**
 * 模块桥（interactiveModuleBridge.js）的 app 动作通道：getContext、call ↔ callResult（含 60 秒超时）、
 * 宿主推来的 data / context（学习路线 · 批 0）。桥在真 iframe 里跑，这里把它当脚本在 jsdom 里执行一遍。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import bridgeSource from '../interactiveModuleBridge.js?raw';

const TOKEN = 'token-1';
type Api = {
  getContext: () => { page: string; topic: string | null; id: string | null };
  call: (action: string, params?: unknown) => Promise<unknown>;
};
let api: Api;
let post: { mock: { calls: unknown[][] }; mockRestore: () => void };

const fromHost = (data: Record<string, unknown>) => {
  window.dispatchEvent(new MessageEvent('message', { source: window, data: { channel: 'reading-module-v1', token: TOKEN, ...data } }));
};
const lastCall = () => {
  const calls = post.mock.calls.map(([data]) => data as Record<string, unknown>).filter(data => data.type === 'call');
  return calls[calls.length - 1];
};

beforeAll(() => {
  const boot = document.createElement('script');
  boot.dataset.token = TOKEN;
  boot.dataset.state = '{}';
  boot.dataset.texts = '{}';
  boot.dataset.lang = 'zh';
  boot.dataset.context = JSON.stringify({ page: 'AI/路线.md', topic: 'AI', id: 'route' });
  const doc = new Proxy(document, {
    get: (target, key) => {
      if (key === 'currentScript') return boot;
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  // 桥往 parent 发消息；这里 parent 就是 window 本身
  post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  new Function('document', 'parent', bridgeSource)(doc, window);
  api = (window as unknown as { readingModule: Api }).readingModule;
});
afterAll(() => post.mockRestore());

describe('模块桥的 app 动作通道', () => {
  it('getContext 给出启动时的位置；宿主推 context 后更新并派发 reading:context', () => {
    expect(api.getContext()).toEqual({ page: 'AI/路线.md', topic: 'AI', id: 'route' });
    const seen = vi.fn();
    window.addEventListener('reading:context', seen);
    fromHost({ type: 'context', value: { page: 'AI/新名.md', topic: 'AI', id: 'route' } });
    expect(api.getContext().page).toBe('AI/新名.md');
    expect(seen).toHaveBeenCalledOnce();
    window.removeEventListener('reading:context', seen);
  });

  it('call 发出带 callId 的消息，按 callId 收 callResult：成功 resolve、失败 reject；别的会话不认', async () => {
    const ok = api.call('data.read', { name: 'demo' });
    const okCall = lastCall();
    expect(okCall).toMatchObject({ channel: 'reading-module-v1', token: TOKEN, type: 'call', action: 'data.read', params: { name: 'demo' } });
    const bad = api.call('data.write', { name: 'demo', value: {} });
    const badCall = lastCall();
    expect(badCall.callId).not.toBe(okCall.callId);
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { channel: 'reading-module-v1', token: 'other', type: 'callResult', callId: okCall.callId, ok: true, value: 'x' } }));
    fromHost({ type: 'callResult', callId: badCall.callId, ok: false, error: '已拒绝这个模块的请求' });
    fromHost({ type: 'callResult', callId: okCall.callId, ok: true, value: { n: 1 } });
    await expect(ok).resolves.toEqual({ n: 1 });
    await expect(bad).rejects.toThrow('已拒绝这个模块的请求');
  });

  it('60 秒没回就报超时', async () => {
    vi.useFakeTimers();
    try {
      const pending = api.call('page.open', { path: 'x' });
      const caught = pending.catch((error: Error) => error.message);
      vi.advanceTimersByTime(60_000);
      expect(await caught).toMatch(/没有及时响应/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('宿主推来的共享数据派发成 reading:data 事件', () => {
    const seen = vi.fn();
    window.addEventListener('reading:data', seen);
    fromHost({ type: 'data', name: 'demo', value: { n: 2 } });
    expect((seen.mock.calls[0][0] as CustomEvent).detail).toEqual({ name: 'demo', value: { n: 2 } });
    window.removeEventListener('reading:data', seen);
  });
});
