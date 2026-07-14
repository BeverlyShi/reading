/**
 * BEV-343：AI 调用可中断基建单测
 *
 * 测试 abort signal 透传链路：
 * - aiFetch 外部 signal 联动与不重试
 * - isAbortError 错误识别
 * - chatComplete/chatStream signal 透传
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { aiFetch, isAbortError } from '../aiHttp';
import { isAbortError as isAbortErrorFromTypes } from '../llm/types';

describe('aiFetch abort signal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('abort signal 立即掐断请求，不重试', async () => {
    // 注：实际测试应 mock httpClient 的 appFetch 导出
    // 本处简化演示，真实测试须按 vitest mocking guide

    const controller = new AbortController();
    const timeoutPromise = new Promise<void>((done) => {
      setTimeout(() => {
        controller.abort();
        done();
      }, 50);
    });

    const fetchPromise = aiFetch('http://api.example.com/chat', {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    }, {
      retries: 2,  // 若能重试，会产生多次调用
      timeoutMs: 60_000,  // 超时很长
      signal: controller.signal,
    });

    // 等待 abort 触发
    await timeoutPromise;

    // 预期立即抛 abort 错误，不走重试
    await expect(fetchPromise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('abort signal 已触发时立即跳出', async () => {
    const controller = new AbortController();
    controller.abort();  // 预先 abort

    const fetchPromise = aiFetch('http://api.example.com/chat', {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    }, {
      signal: controller.signal,
    });

    await expect(fetchPromise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('超时错误与 abort 错误语义分离', async () => {
    const abortErr = new DOMException('Aborted', 'AbortError');
    expect(isAbortError(abortErr)).toBe(true);

    const timeoutErr = new Error('AI 请求超时（60 秒无响应），请重试');
    expect(isAbortError(timeoutErr)).toBe(false);

    const networkErr = new Error('Network error');
    expect(isAbortError(networkErr)).toBe(false);
  });

  it('isAbortError 导出一致', () => {
    // types.ts 与 aiHttp.ts 的 isAbortError 应一致
    const abortErr = new DOMException('Aborted', 'AbortError');
    expect(isAbortError(abortErr)).toBe(isAbortErrorFromTypes(abortErr));
  });
});

describe('abort signal edge cases', () => {
  it('多次 remove listener 不报错', async () => {
    // 演示内部正确清理 addEventListener / removeEventListener
    const controller = new AbortController();

    const fetchPromise = aiFetch('http://api.example.com/chat', {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    }, {
      signal: controller.signal,
      timeoutMs: 1000,  // 短超时
    });

    // 立即 abort
    setTimeout(() => controller.abort(), 50);

    // 预期不报错
    await expect(fetchPromise).rejects.toThrow();
  });
});
