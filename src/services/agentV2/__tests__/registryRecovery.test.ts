/**
 * registryRecovery.test.ts — locateResumePoint 各分支（BEV-370）
 *
 * 纯函数测试，不接库：直接构造 session/transcript/attempts 输入。
 */
import { describe, it, expect } from 'vitest';
import { locateResumePoint } from '../research/registryRecovery';
import { actionIdFor } from '../research/actionId';
import type { ResearchSessionV2, SearchAttemptRecord, TranscriptEntry } from '../protocol';

function session(status: ResearchSessionV2['status']): Pick<ResearchSessionV2, 'researchSessionId' | 'status'> {
  return { researchSessionId: 'rs-1', status };
}

describe('locateResumePoint', () => {
  it('answer_pending → { kind: answer_pending }', () => {
    expect(locateResumePoint(session('answer_pending'), [], [])).toEqual({ kind: 'answer_pending' });
  });

  it.each(['completed', 'partial', 'blocked', 'cancelled'] as const)(
    '终态 %s → { kind: terminal }（transcript/attempts 均忽略）',
    status => {
      expect(locateResumePoint(session(status), [], [])).toEqual({ kind: 'terminal' });
    },
  );

  it('空 transcript → next_model_call turnIndex 0', () => {
    expect(locateResumePoint(session('active'), [], [])).toEqual({
      kind: 'next_model_call', turnIndex: 0,
    });
  });

  it('最后一轮全部工具调用都有 tool_result → next_model_call 下一轮', () => {
    const transcript: TranscriptEntry[] = [
      {
        kind: 'assistant', turnIndex: 0, ordinal: 0,
        toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' } }],
      },
      { kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-1', content: 'r1' },
    ];
    expect(locateResumePoint(session('active'), transcript, [])).toEqual({
      kind: 'next_model_call', turnIndex: 1,
    });
  });

  it('begin_research 崩溃恢复：assistant 已落、无 tool_result，attempt 未认领 → retry', () => {
    const transcript: TranscriptEntry[] = [
      {
        kind: 'assistant', turnIndex: 0, ordinal: 0,
        toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' } }],
      },
    ];
    const point = locateResumePoint(session('active'), transcript, []);
    expect(point).toEqual({
      kind: 'pending_tool_executions',
      turnIndex: 0,
      pending: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' }, resumeAction: 'retry' }],
    });
  });

  it('缺 tool_result 且对应 attempt 为 running → retry（可安全重试，同 actionId 不重复扣费）', () => {
    const toolCall = { toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' } };
    const transcript: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [toolCall] },
    ];
    const actionId = actionIdFor('rs-1', 0, toolCall.tool, toolCall.input, 1);
    const attempts: SearchAttemptRecord[] = [{
      actionId, researchSessionId: 'rs-1', turnIndex: 0, tool: 'search_books',
      query: 'a', queryFingerprint: 'a', targetRefs: [], status: 'running',
    }];
    const point = locateResumePoint(session('active'), transcript, attempts);
    expect(point.kind).toBe('pending_tool_executions');
    if (point.kind !== 'pending_tool_executions') throw new Error('unreachable');
    expect(point.pending[0].resumeAction).toBe('retry');
  });

  it('缺 tool_result 且对应 attempt 已 completed → finalize_only（只差写 tool_result 汇总）', () => {
    const toolCall = { toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' } };
    const transcript: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [toolCall] },
    ];
    const actionId = actionIdFor('rs-1', 0, toolCall.tool, toolCall.input, 1);
    const attempts: SearchAttemptRecord[] = [{
      actionId, researchSessionId: 'rs-1', turnIndex: 0, tool: 'search_books',
      query: 'a', queryFingerprint: 'a', targetRefs: [], status: 'completed',
    }];
    const point = locateResumePoint(session('active'), transcript, attempts);
    expect(point.kind).toBe('pending_tool_executions');
    if (point.kind !== 'pending_tool_executions') throw new Error('unreachable');
    expect(point.pending[0].resumeAction).toBe('finalize_only');
  });

  it('多工具调用部分已回：只返回仍缺 tool_result 的那些，ordinal 按原始位置计算', () => {
    const call1 = { toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' } };
    const call2 = { toolUseId: 'tu-2', tool: 'search_web', input: { query: 'b' } };
    const transcript: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [call1, call2] },
      { kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-1', content: 'r1' },
    ];
    const actionId2 = actionIdFor('rs-1', 0, call2.tool, call2.input, 2);
    const attempts: SearchAttemptRecord[] = [{
      actionId: actionId2, researchSessionId: 'rs-1', turnIndex: 0, tool: 'search_web',
      query: 'b', queryFingerprint: 'b', targetRefs: [], status: 'empty',
    }];
    const point = locateResumePoint(session('active'), transcript, attempts);
    if (point.kind !== 'pending_tool_executions') throw new Error('unreachable');
    expect(point.pending).toEqual([{ ...call2, resumeAction: 'finalize_only' }]);
  });
});
