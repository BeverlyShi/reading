/**
 * 评测台 trace 组装（packages/mcp/src/eval/trace.ts）。
 *
 * 覆盖：事件 → EvalEvent 的映射（文字 / 思考 / 工具调用与返回 / 轮次 / 模型报错）、工具返回截断、
 * usage 累加、最后一条回复、工具序列的一行写法。纯函数，不碰模型、不碰库。
 * 另带 kernel.ts 的系统提示词拼装（--layout 两种拼法）。
 */

import { describe, it, expect } from 'vitest';

import { toolRulesPrompt } from '@reading/core/tools';

import { buildSystemPrompt, isInterceptedWrite, runInfoPrompt } from '../packages/mcp/src/eval/kernel';
import {
  TOOL_RESULT_MAX_CHARS,
  buildTrace,
  createTraceCollector,
  finalText,
  formatToolCall,
  sumUsage,
  toolSeq,
  truncateText,
  type EvalEvent,
} from '../packages/mcp/src/eval/trace';

function clock() {
  let t = 1000;
  return () => (t += 10);
}

describe('isInterceptedWrite（dry 模式拦哪些调用）', () => {
  it('写工具拦下，manage_feeds 的 list 只读照常跑，读工具不拦', () => {
    expect(isInterceptedWrite('manage_feeds', { action: 'follow' })).toBe(true);
    expect(isInterceptedWrite('manage_feeds', { action: 'list' })).toBe(false);
    expect(isInterceptedWrite('manage_topics', { action: 'move' })).toBe(true);
    expect(isInterceptedWrite('edit_page', { action: 'create' })).toBe(true);
    expect(isInterceptedWrite('check_feeds', { action: 'list' })).toBe(false);
  });

  it('内置助手的写：check_feeds mark、import_file、write / edit 拦下；check_maps 不拦', () => {
    expect(isInterceptedWrite('check_feeds', { action: 'mark', status: 'seen', all: true })).toBe(true);
    expect(isInterceptedWrite('check_feeds', { action: 'read', item: 'x' })).toBe(false);
    expect(isInterceptedWrite('import_file', { items: ['https://a'], to: 'X' })).toBe(true);
    expect(isInterceptedWrite('write', { path: 'a.md', content: 'x' })).toBe(true);
    expect(isInterceptedWrite('edit', { path: 'a.md', edits: [] })).toBe(true);
    expect(isInterceptedWrite('check_maps', { title: 'A' })).toBe(false);
  });
});

describe('createTraceCollector', () => {
  it('把一遍对话的事件按顺序收成 EvalEvent', () => {
    const c = createTraceCollector(clock());
    c.onEvent({ type: 'turn_start' });
    c.onEvent({ type: 'message_end', message: { role: 'user', content: '订阅里有什么新东西？' } });
    c.onEvent({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先看订阅' },
          { type: 'text', text: '我查一下。' },
          { type: 'toolCall', id: 'c1', name: 'check_feeds', arguments: {} },
        ],
      },
    });
    c.onEvent({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'check_feeds', args: {} });
    c.onEvent({
      type: 'tool_execution_end', toolCallId: 'c1', toolName: 'check_feeds',
      result: { content: [{ type: 'text', text: '{"items":[]}' }] }, isError: false, durationMs: 42.4,
    });
    c.onEvent({ type: 'turn_end' });
    c.onEvent({ type: 'turn_start' });
    c.onEvent({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '没有新东西。' }] } });
    c.onEvent({ type: 'turn_end' });

    expect(c.turnsStarted).toBe(2);
    expect(c.events.map(e => e.type)).toEqual([
      'assistant_thinking', 'assistant_text', 'tool_call', 'tool_result', 'turn_end', 'assistant_text', 'turn_end',
    ]);
    const result = c.events[3] as Extract<EvalEvent, { type: 'tool_result' }>;
    expect(result).toMatchObject({ tool: 'check_feeds', ms: 42, isError: false, text: '{"items":[]}' });
    expect(c.events[6]).toMatchObject({ type: 'turn_end', turn: 2 });
    // 时间单调递增
    const ts = c.events.map(e => e.t);
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
  });

  it('没给 durationMs 时用开始与结束的时间差；isError 照记', () => {
    const c = createTraceCollector(clock());
    c.onEvent({ type: 'tool_execution_start', toolCallId: 'x', toolName: 'edit_page', args: { action: 'delete' } });
    c.onEvent({
      type: 'tool_execution_end', toolCallId: 'x', toolName: 'edit_page',
      result: { content: [{ type: 'text', text: 'app 没开' }] }, isError: true,
    });
    expect(c.events[1]).toMatchObject({ type: 'tool_result', ms: 10, isError: true, text: 'app 没开' });
  });

  it('模型报错记一笔 aborted:error；外部中止只记第一次', () => {
    const c = createTraceCollector(clock());
    c.onEvent({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: '400 bad' } });
    c.markAborted('timeout');
    expect(c.aborted).toBe('error');
    expect(c.events.filter(e => e.type === 'aborted')).toEqual([{ t: expect.any(Number), type: 'aborted', reason: 'error', detail: '400 bad' }]);
  });

  it('工具返回超长截断', () => {
    const c = createTraceCollector(clock());
    const long = 'a'.repeat(TOOL_RESULT_MAX_CHARS + 5);
    c.onEvent({ type: 'tool_execution_end', toolCallId: 'y', toolName: 'browse_topics', result: { content: [{ type: 'text', text: long }] }, isError: false });
    const text = (c.events[0] as Extract<EvalEvent, { type: 'tool_result' }>).text;
    expect(text.startsWith('a'.repeat(TOOL_RESULT_MAX_CHARS))).toBe(true);
    expect(text).toContain('已截断');
  });
});

describe('truncateText', () => {
  it('不超长原样返回', () => {
    expect(truncateText('abc', 3)).toBe('abc');
    expect(truncateText('abcd', 3)).toMatch(/^abc\n…（已截断，原文 4 字符/);
  });
});

describe('sumUsage / buildTrace', () => {
  const messages = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', usage: { input: 100, output: 20 } },
    { role: 'toolResult' },
    { role: 'assistant', usage: { input: 150, output: 30 } },
  ];

  it('只累加 assistant 的 usage', () => {
    expect(sumUsage(messages)).toEqual({ input: 250, output: 50 });
  });

  it('usage 的轮数与工具调用数由事件算出', () => {
    const events: EvalEvent[] = [
      { t: 1, type: 'tool_call', toolCallId: 'a', tool: 'check_feeds', args: {} },
      { t: 2, type: 'tool_result', toolCallId: 'a', tool: 'check_feeds', ms: 1, isError: false, text: '' },
      { t: 3, type: 'turn_end', turn: 1 },
      { t: 4, type: 'assistant_text', text: '好' },
      { t: 5, type: 'turn_end', turn: 2 },
    ];
    const trace = buildTrace({
      runId: 'r', caseId: 'Q01', attempt: 1, model: { provider: 'deepseek', id: 'deepseek-flash' },
      lang: 'zh', writeMode: 'dry', layout: 'mcp', systemPrompt: '', tools: [], prompt: 'p',
      startedAt: 0, endedAt: 1, events, messages,
    });
    expect(trace.usage).toEqual({ input: 250, output: 50, turns: 2, toolCalls: 1 });
    expect(trace.verdict).toEqual({ pass: true, reasons: [] });
  });
});

describe('finalText', () => {
  it('取最后一次工具调用之后的文字', () => {
    expect(finalText([
      { t: 1, type: 'assistant_text', text: '我查一下' },
      { t: 2, type: 'tool_call', toolCallId: 'a', tool: 'check_feeds', args: {} },
      { t: 3, type: 'assistant_text', text: '结果如下' },
    ])).toBe('结果如下');
    expect(finalText([
      { t: 1, type: 'assistant_text', text: '我查一下' },
      { t: 2, type: 'tool_call', toolCallId: 'a', tool: 'check_feeds', args: {} },
    ])).toBe('');
  });
});

describe('toolSeq / formatToolCall', () => {
  it('action 只写值放最前，数组记个数', () => {
    expect(formatToolCall('manage_topics', { items: ['a', 'b'], action: 'move' })).toBe('manage_topics(move, items=2)');
    expect(formatToolCall('browse_topics', { topic: '未归类' })).toBe('browse_topics(topic=未归类)');
    expect(formatToolCall('check_feeds', {})).toBe('check_feeds()');
  });

  it('一遍的工具序列用箭头连起来，没调工具写明', () => {
    expect(toolSeq([
      { t: 1, type: 'tool_call', toolCallId: 'a', tool: 'browse_topics', args: { topic: '未归类' } },
      { t: 2, type: 'tool_call', toolCallId: 'b', tool: 'manage_topics', args: { action: 'move', items: [1, 2] } },
    ])).toBe('browse_topics(topic=未归类) → manage_topics(move, items=2)');
    expect(toolSeq([])).toBe('（无工具调用）');
  });
});

describe('buildSystemPrompt', () => {
  it('mcp 拼法（默认）：运行信息 + 空行 + --system 内容，没给 --system 就只有运行信息', () => {
    const info = runInfoPrompt('zh');
    expect(buildSystemPrompt('zh')).toBe(info);
    expect(buildSystemPrompt('zh', '  多问一句  ')).toBe(`${info}\n\n多问一句`);
    expect(buildSystemPrompt('zh', '多问一句', 'mcp')).toBe(`${info}\n\n多问一句`);
  });

  it('split 拼法：运行信息 + 空行 + 六件工具的规则层 + 空行 + --system 内容', () => {
    const info = runInfoPrompt('en');
    expect(buildSystemPrompt('en', 'extra', 'split')).toBe(`${info}\n\n${toolRulesPrompt('en')}\n\nextra`);
    expect(buildSystemPrompt('en', undefined, 'split')).toBe(`${info}\n\n${toolRulesPrompt('en')}`);
    expect(buildSystemPrompt('en', undefined, 'split')).toContain('## edit_page');
  });
});
