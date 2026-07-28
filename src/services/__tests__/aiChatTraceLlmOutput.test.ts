/**
 * aiChatTraceLlmOutput.test.ts — BEV-368：traceLlmOutput（模型调用输出侧打点）单测
 *
 * traceLlmOutput 是 traceLlm.ts withLlmTrace 补的输出侧打点，console/落盘复用 aiChatTrace.ts
 * 的 enabled() 开关与 sinkLlmOutput（同 traceContext/traceUsage/traceTiming 的既有约定）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sinkLlmOutput = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../aiChatTraceSink', async (orig) => {
  const actual = await orig<typeof import('../aiChatTraceSink')>();
  return { ...actual, sinkLlmOutput };
});

import { traceLlmOutput } from '../aiChatTrace';
import type { ChatResult } from '../llm/types';

describe('traceLlmOutput', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    sinkLlmOutput.mockClear();
    window.__chatTrace = true;
  });

  afterEach(() => {
    logSpy.mockRestore();
    delete window.__chatTrace;
  });

  it('guard 关闭时不打印 console，也不调用 sink', () => {
    window.__chatTrace = false;
    const result: ChatResult = { content: '正文', finishReason: 'stop' };
    traceLlmOutput('研究循环', result);
    expect(logSpy).not.toHaveBeenCalled();
    expect(sinkLlmOutput).not.toHaveBeenCalled();
  });

  it('有正文无 toolCalls：console 标"正文"，不打 toolCalls 段；sink 转发全量', () => {
    const result: ChatResult = { content: '这是模型的完整回答正文', finishReason: 'stop' };
    traceLlmOutput('作答定向修复', result);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('正文 11字'));
    expect(logSpy).toHaveBeenCalledWith(expect.not.stringContaining('toolCalls'));
    expect(sinkLlmOutput).toHaveBeenCalledWith(expect.anything(), '作答定向修复', result.content, undefined, 'stop');
  });

  it('无正文有 toolCalls：console 标"无正文"且列出 toolCalls', () => {
    const result: ChatResult = {
      content: '',
      finishReason: 'tool_calls',
      toolCalls: [
        { id: 'tu-1', type: 'function', function: { name: 'search_books', arguments: '{"query":"深度工作"}' } },
        { id: 'tu-2', type: 'function', function: { name: 'read_page', arguments: '{"alias":"src_1"}' } },
      ],
    };
    traceLlmOutput('研究循环', result);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('无正文'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('search_books'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('read_page'));
    expect(sinkLlmOutput).toHaveBeenCalledWith(
      expect.anything(),
      '研究循环',
      '',
      [
        { name: 'search_books', arguments: '{"query":"深度工作"}' },
        { name: 'read_page', arguments: '{"alias":"src_1"}' },
      ],
      'tool_calls',
    );
  });
});
