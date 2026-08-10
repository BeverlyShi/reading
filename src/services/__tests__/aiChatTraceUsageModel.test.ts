/**
 * aiChatTraceUsageModel.test.ts — BEV-378：traceUsage 新增可选 model 参数的透传单测。
 *
 * model 字段（TASK_MODELS 解析出的实际调用模型名）经 withLlmTrace → traceUsage → sinkUsage
 * 落进 NDJSON usage 记录，供仪表盘按 label 分模型对比提档前后指标。这里只验证 traceUsage
 * 把 model 参数原样转发给 sinkUsage（sinkUsage 自身落盘行为已有 aiChatTraceSinkV2.test.ts 覆盖）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sinkUsage = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../aiChatTraceSink', async (orig) => {
  const actual = await orig<typeof import('../aiChatTraceSink')>();
  return { ...actual, sinkUsage };
});

import { traceUsage } from '../aiChatTrace';

describe('traceUsage · model 透传', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sinkUsage.mockClear();
    window.__chatTrace = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete window.__chatTrace;
  });

  it('传入 model 时转发给 sinkUsage', () => {
    const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120 };
    traceUsage('研究循环', usage, 'deepseek-v4-flash');
    expect(sinkUsage).toHaveBeenCalledWith(expect.anything(), '研究循环', usage, 'deepseek-v4-flash');
  });

  it('不传 model 时以 undefined 转发（历史调用点行为不变）', () => {
    const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120 };
    traceUsage('研究循环', usage);
    expect(sinkUsage).toHaveBeenCalledWith(expect.anything(), '研究循环', usage, undefined);
  });

  it('证据充分性判定精确映射到 research phase', () => {
    const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120 };
    traceUsage('证据充分性判定', usage);
    expect(sinkUsage).toHaveBeenCalledWith('research', '证据充分性判定', usage, undefined);
  });
});
