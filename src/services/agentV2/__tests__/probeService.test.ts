/**
 * probeService.test.ts — 探测服务调用回路（BEV-361 §3.6）
 *
 * 模型调用全部走注入桩，不打网络。
 */
import { describe, it, expect, vi } from 'vitest';
import { createProbeService } from '../probe';
import { probeContext } from '../testing';
import { ProtocolValidationError, bookRef } from '../protocol';
import type { ChatResult } from '../../llm/types';

const DIRECT = {
  kind: 'direct', resolvedQuestion: '你好', basis: 'conversation',
  resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'none' },
};

function reply(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

function call(signal = new AbortController().signal) {
  return { operationId: 'op-1', idempotencyKey: 'op-1', signal, context: probeContext() };
}

describe('createProbeService', () => {
  it('解析被 markdown 围栏包住的 JSON（纯格式瑕疵不该让整轮失败）', async () => {
    const complete = vi.fn().mockResolvedValue(reply('```json\n' + JSON.stringify(DIRECT) + '\n```'));
    const decision = await createProbeService({ complete }).probe(call());
    expect(decision.kind).toBe('direct');
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('系统提示与数据块各一条消息', async () => {
    const complete = vi.fn().mockResolvedValue(reply(JSON.stringify(DIRECT)));
    await createProbeService({ complete }).probe(call());
    const messages = complete.mock.calls[0][0];
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('探测模型');
    expect(messages[1].content).toContain('<task>');
  });

  it('非法输出触发一次修复重试，重试成功即返回', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(reply(JSON.stringify({ ...DIRECT, basis: 'i_just_know' })))
      .mockResolvedValueOnce(reply(JSON.stringify(DIRECT)));
    const decision = await createProbeService({ complete }).probe(call());
    expect(decision.kind).toBe('direct');
    expect(complete).toHaveBeenCalledTimes(2);
    const retryMessages = complete.mock.calls[1][0];
    expect(retryMessages[2].content).toContain('不符合 ProbeDecision');
  });

  it('二次失败上抛 ProtocolValidationError，绝不兜底成 direct', async () => {
    const complete = vi.fn().mockResolvedValue(reply('这不是 JSON'));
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
    const complete = vi.fn().mockResolvedValue(reply(JSON.stringify({
      kind: 'investigate', resolvedQuestion: 'q', sourceConstraint: { mode: 'none' },
      resolvedScope: {
        status: 'resolved', confidence: 'high',
        targets: [{ type: 'named_book', ref: bookRef('nope'), label: '编的' }],
      },
    })));
    await createProbeService({ complete }).probe({ ...call(), onRefRejected });
    expect(onRefRejected).toHaveBeenCalledWith({ ref: bookRef('nope'), reason: 'unknown_ref' });
  });
});
