/**
 * probeService.test.ts — 首轮模型调用回路（BEV-369）
 *
 * 模型调用全部走注入桩，不打网络。桩返回 toolCalls（function.arguments 为 JSON 字符串）。
 */
import { describe, it, expect, vi } from 'vitest';
import { createProbeService } from '../probe';
import { probeContext } from '../testing';
import { ProtocolValidationError, bookRef } from '../protocol';
import type { ChatResult, LlmToolCall } from '../../llm/types';

function toolCall(name: string, args: Record<string, unknown>, id = `call-${name}`): LlmToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function reply(toolCalls: LlmToolCall[]): ChatResult {
  return { content: '', finishReason: 'tool_calls', toolCalls };
}

function call(signal = new AbortController().signal) {
  return { operationId: 'op-1', idempotencyKey: 'op-1', signal, context: probeContext() };
}

const DIRECT_CALL = toolCall('answer_direct', { answerDraft: '你好', basis: 'conversation' });
const INITIAL_ASSESSMENT = {
  answerDimensions: [{
    id: 'd1', label: '核心证据', necessity: 'required', status: 'missing', supportingAliases: [],
  }],
  verdict: 'insufficient',
};

describe('createProbeService', () => {
  it('解析 toolCalls 并归一为 ProbeDecision', async () => {
    const complete = vi.fn().mockResolvedValue(reply([DIRECT_CALL]));
    const decision = await createProbeService({ complete }).probe(call());
    expect(decision.kind).toBe('direct');
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('function.arguments 被 markdown 围栏包住时容错解析（纯格式瑕疵不该让整轮失败）', async () => {
    const wrapped: LlmToolCall = {
      id: 'call-1', type: 'function',
      function: { name: 'answer_direct', arguments: '```json\n{"answerDraft":"你好","basis":"conversation"}\n```' },
    };
    const complete = vi.fn().mockResolvedValue(reply([wrapped]));
    const decision = await createProbeService({ complete }).probe(call());
    expect(decision.kind).toBe('direct');
  });

  it('系统提示与数据块各一条消息', async () => {
    const complete = vi.fn().mockResolvedValue(reply([DIRECT_CALL]));
    await createProbeService({ complete }).probe(call());
    const messages = complete.mock.calls[0][0];
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('任务探测器');
    expect(messages[1].content).toContain('<task>');
  });

  it('非法输出（无 toolCalls）触发一次修复重试，重试成功即返回', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(reply([]))
      .mockResolvedValueOnce(reply([DIRECT_CALL]));
    const decision = await createProbeService({ complete }).probe(call());
    expect(decision.kind).toBe('direct');
    expect(complete).toHaveBeenCalledTimes(2);
    const retryMessages = complete.mock.calls[1][0];
    expect(retryMessages[2].content).toContain('违反首轮路由约定');
  });

  it('二次失败上抛 ProtocolValidationError，绝不兜底成 direct', async () => {
    const complete = vi.fn().mockResolvedValue(reply([]));
    await expect(createProbeService({ complete }).probe(call()))
      .rejects.toBeInstanceOf(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('用户中止时穿透容错，不进修复重试', async () => {
    const controller = new AbortController();
    const complete = vi.fn().mockImplementation(() => {
      controller.abort();
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    });
    await expect(createProbeService({ complete }).probe(call(controller.signal))).rejects.toThrow();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('编造 ref 的剔除经 onRefRejected 上报', async () => {
    const onRefRejected = vi.fn();
    const complete = vi.fn().mockResolvedValue(reply([
      toolCall('begin_research', {
        resolvedQuestion: 'q',
        refs: [bookRef('nope')],
        sourceMode: 'none',
        // 阶段 5（§3.7 末段第 1 条）：evidenceGoal 是 begin_research 的入口必填项，缺失即协议错误。
        evidenceGoal: 'relevance',
        assessment: INITIAL_ASSESSMENT,
      }, 'r1'),
    ]));
    await createProbeService({ complete }).probe({ ...call(), onRefRejected });
    expect(onRefRejected).toHaveBeenCalledWith({ ref: bookRef('nope'), reason: 'unknown_ref' });
  });

  it('begin_research 同轮附带搜索会触发修复，重试为单路由后成功', async () => {
    const begin = toolCall('begin_research', {
      resolvedQuestion: 'q', refs: [], sourceMode: 'none',
      evidenceGoal: 'relevance', assessment: INITIAL_ASSESSMENT,
    }, 'r1');
    const complete = vi.fn()
      .mockResolvedValueOnce(reply([begin, toolCall('search_books', { query: 'a' }, 's1')]))
      .mockResolvedValueOnce(reply([begin]));
    const decision = await createProbeService({ complete }).probe(call());
    expect(decision.kind).toBe('investigate');
    expect(complete).toHaveBeenCalledTimes(2);
  });
});
