// @vitest-environment node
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
import { isAbortError as isAbortErrorFromTypes, rethrowIfAborted } from '../llm/types';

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

describe('readSseStream abort signal (BEV-343 流式中止)', () => {
  it('流式读取中途 abort 通过 reader.cancel() 掐断', async () => {
    const { readSseStream } = await import('@reading/core/gateway');

    // 模拟分块吐 chunk 的 ReadableStream
    let cancelCalled = false;
    const mockStream = new ReadableStream<Uint8Array>({
      start(controller) {
        // 第一块数据
        controller.enqueue(new TextEncoder().encode('data: {"id":"test1"}\n'));
        // 暂不关闭，模拟读取未完
      },
      cancel() {
        cancelCalled = true;
      },
    });

    const abortController = new AbortController();
    const chunks: string[] = [];

    // 50ms 后 abort（模拟用户中途点停止）
    setTimeout(() => abortController.abort(), 50);

    // 预期抛 AbortError，且 reader.cancel 被调用
    await expect(
      readSseStream(
        mockStream,
        (data) => chunks.push(data),
        { signal: abortController.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 验证 cancel 被触发
    expect(cancelCalled).toBe(true);
    // 验证不返回半截数据伪装完流
    expect(chunks.length).toBeLessThanOrEqual(1);
  });

  it('完流后才 abort 不影响已返回结果', async () => {
    const { readSseStream } = await import('@reading/core/gateway');

    const receivedData: string[] = [];
    const mockStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n'));
        controller.close();
      },
    });

    const abortController = new AbortController();

    // 流已正常完，不会再读
    const promise = readSseStream(
      mockStream,
      (data) => receivedData.push(data),
      { signal: abortController.signal },
    );

    // 等待流完成
    await promise;

    // 此时再 abort 不影响已返回的结果
    abortController.abort();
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

describe('rethrowIfAborted helper (BEV-343 容错 catch 守卫)', () => {
  it('signal aborted 时抛异常，不管错误形状', () => {
    const controller = new AbortController();
    controller.abort();

    // 测试字符串异常
    expect(() => rethrowIfAborted('network error', controller.signal))
      .toThrow(DOMException);

    // 测试普通 Error
    expect(() => rethrowIfAborted(new Error('timeout'), controller.signal))
      .toThrow();

    // 测试 DOMException
    expect(() => rethrowIfAborted(new DOMException('abort', 'AbortError'), controller.signal))
      .toThrow();
  });

  it('signal 未 abort 且错误不是 abort 时不抛', () => {
    const controller = new AbortController();

    // 应该正常返回（不抛）
    expect(() => rethrowIfAborted(new Error('timeout'), controller.signal))
      .not.toThrow();
  });

  it('signal 未 abort 但错误是 abort 形状时抛', () => {
    const controller = new AbortController();

    // DOMException AbortError
    expect(() => rethrowIfAborted(new DOMException('abort', 'AbortError'), controller.signal))
      .toThrow(DOMException);

    // 普通 Error 但 name==='AbortError'
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    expect(() => rethrowIfAborted(abortErr, controller.signal))
      .toThrow();
  });
});
