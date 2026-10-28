import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';

import { classifyError, collapseCarriageReturns, lastOutputLine, translateEvent } from '../events.js';

const ev = (e: unknown) => translateEvent(e as AgentSessionEvent);

describe('命令实时输出', () => {
  it('进度条的 \\r 重写只留最后一次；最新一行去空行', () => {
    expect(collapseCarriageReturns('##   10%\r####   40%\r######  60%\nok\r\n')).toBe('######  60%\nok\n');
    expect(lastOutputLine('下载中\n##   10%\r#####  52.3%\r')).toBe('52.3%');
    expect(lastOutputLine('frame=  120 fps= 30 time=00:00:04.00')).toBe('frame=  120 fps= 30 time=00:00:04.00');
    expect(lastOutputLine('\n  \n')).toBe('');
  });

  it('bash 的中途输出出成 tool_progress，别的工具和空输出不出', () => {
    const update = (toolName: string, text: string) => ev({
      type: 'tool_execution_update', toolCallId: 'b1', toolName, args: {},
      partialResult: { content: [{ type: 'text', text }] },
    });
    expect(update('bash', '#####  52.3%\r')).toEqual([{ type: 'tool_progress', id: 'b1', line: '52.3%' }]);
    expect(update('bash', '')).toEqual([]);
    expect(update('read', 'x')).toEqual([]);
  });
});

describe('translateEvent：Pi 事件 → 界面事件', () => {
  it('文字和思考增量', () => {
    expect(ev({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '你好' } })).toEqual([{ type: 'text', delta: '你好' }]);
    expect(ev({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '想' } })).toEqual([{ type: 'thinking', delta: '想' }]);
    expect(ev({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta' } })).toEqual([]);
  });

  it('工具开始、成功带出页面卡片（删除不出卡）、失败带原因', () => {
    expect(ev({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'check_feeds', args: { action: 'list' } }))
      .toEqual([{ type: 'tool_start', id: 'c1', tool: 'check_feeds', args: { action: 'list' } }]);
    const create = { action: 'create', path: 'concepts/x.md', title: 'x' };
    const del = { action: 'delete', path: 'concepts/y.md', title: 'y' };
    expect(ev({
      type: 'tool_execution_end', toolCallId: 'c2', toolName: 'edit_page', isError: false,
      result: { content: [], details: { tool: 'edit_page', result: {}, pageChanges: [create, del] } },
    })).toEqual([
      { type: 'tool_end', id: 'c2', tool: 'edit_page', ok: true },
      { type: 'page_change', change: create },
    ]);
    expect(ev({
      type: 'tool_execution_end', toolCallId: 'c3', toolName: 'read', isError: true,
      result: { content: [{ type: 'text', text: '只能读 wiki 目录里的文件' }] },
    })).toEqual([{ type: 'tool_end', id: 'c3', tool: 'read', ok: false, error: '只能读 wiki 目录里的文件' }]);
  });

  it('整理开始 / 结束、重试', () => {
    expect(ev({ type: 'compaction_start', reason: 'threshold' })).toEqual([{ type: 'compaction_start' }]);
    expect(ev({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false })).toEqual([{ type: 'compaction_end', ok: true }]);
    expect(ev({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false, errorMessage: 'x' }))
      .toEqual([{ type: 'compaction_end', ok: false, error: 'x' }]);
    expect(ev({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: '429' }))
      .toEqual([{ type: 'retry', attempt: 1, maxAttempts: 3, error: '429' }]);
  });

  it('真放弃了才报错，还要重试时不报', () => {
    const failed = { role: 'assistant', stopReason: 'error', errorMessage: '401 Unauthorized: invalid api key' };
    expect(ev({ type: 'agent_end', messages: [failed], willRetry: true })).toEqual([]);
    expect(ev({ type: 'agent_end', messages: [{ role: 'user' }, failed], willRetry: false }))
      .toEqual([{ type: 'error', kind: 'invalid_key', message: failed.errorMessage }]);
    expect(ev({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }], willRetry: false })).toEqual([]);
  });
});

describe('classifyError', () => {
  it.each([
    ['401 Authentication Fails, Your api key is invalid', 'invalid_key'],
    ['402 Insufficient Balance', 'quota'],
    ['fetch failed: ECONNRESET', 'network'],
    ['No API key for provider deepseek', 'missing_key'],
    ['500 server exploded', 'other'],
  ])('%s → %s', (message, kind) => {
    expect(classifyError(message)).toBe(kind);
  });
});
