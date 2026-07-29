/**
 * aiChatTraceContextDump.test.ts — BEV-368：context 全文落盘的增量判定单测
 *
 * planContextDump / contextStateFromMessages 是纯逻辑（不依赖 sinkEnabled/appendLine/
 * fullTraceEnabled），覆盖增量策略本身：首次全量、前缀成立走增量、前缀被破坏回全量、
 * 跨流互不干扰（互不干扰在这里体现为「同一份 prior 指纹只描述单个流」，多流场景由
 * sinkContext 内的 contextStreamStates Map 按 streamKey 区分，见下方集成风格用例）。
 */
import { describe, expect, it } from 'vitest';
import {
  contextStateFromMessages,
  planContextDump,
  type ContextDumpMessage,
  type ContextStreamState,
} from '../aiChatTraceSink';

function msg(role: string, content: string | null): ContextDumpMessage {
  return { role, content };
}

describe('planContextDump', () => {
  it('首次落盘（无 prior）→ 全量', () => {
    const messages = [msg('system', 'S'), msg('user', 'hello')];
    const plan = planContextDump(undefined, messages);
    expect(plan.mode).toBe('full');
    expect(plan.newMessages).toEqual(messages);
  });

  it('本次数组以上次为前缀（首尾匹配）→ 增量，只落新增尾部', () => {
    const first = [msg('system', 'S'), msg('user', 'Q1')];
    const prior = contextStateFromMessages(first)!;
    const second = [...first, msg('assistant', 'A1'), msg('user', 'Q2')];
    const plan = planContextDump(prior, second);
    expect(plan.mode).toBe('incremental');
    if (plan.mode === 'incremental') {
      expect(plan.baseCount).toBe(2);
      expect(plan.newMessages).toEqual([msg('assistant', 'A1'), msg('user', 'Q2')]);
    }
  });

  it('长度变短（前缀不可能成立）→ 回退全量', () => {
    const first = [msg('system', 'S'), msg('user', 'Q1'), msg('assistant', 'A1')];
    const prior = contextStateFromMessages(first)!;
    const second = [msg('system', 'S'), msg('user', 'Q1')];
    const plan = planContextDump(prior, second);
    expect(plan.mode).toBe('full');
    expect(plan.newMessages).toEqual(second);
  });

  it('首条内容变化（上下文被重构）→ 回退全量并携带完整消息', () => {
    const first = [msg('system', 'S'), msg('user', 'Q1')];
    const prior = contextStateFromMessages(first)!;
    const second = [msg('system', '重写后的系统提示'), msg('user', 'Q1'), msg('assistant', 'A1')];
    const plan = planContextDump(prior, second);
    expect(plan.mode).toBe('full');
    expect(plan.newMessages).toEqual(second);
  });

  it('上次末条位置的内容变化（历史被截断重排）→ 回退全量', () => {
    const first = [msg('system', 'S'), msg('user', 'Q1'), msg('assistant', 'A1')];
    const prior = contextStateFromMessages(first)!;
    // 长度够、首条一致，但第 prior.count-1 位（index 2）内容不同 → 前缀不成立
    const second = [msg('system', 'S'), msg('user', 'Q1'), msg('assistant', '换了一个回答'), msg('user', 'Q2')];
    const plan = planContextDump(prior, second);
    expect(plan.mode).toBe('full');
  });

  it('只比较内容前 100 字：超长但前 100 字一致仍判定前缀成立', () => {
    const longA = 'x'.repeat(150);
    const longB = `${longA}TAIL-DIFFERENT`;
    const first = [msg('system', longA), msg('user', 'Q1')];
    const prior = contextStateFromMessages(first)!;
    const second = [msg('system', longB), msg('user', 'Q1'), msg('assistant', 'A1')];
    const plan = planContextDump(prior, second);
    expect(plan.mode).toBe('incremental');
  });

  it('跨流互不干扰：两个流各自维护指纹，互不影响对方的增量判定', () => {
    const streamA1 = [msg('system', 'SA'), msg('user', 'QA1')];
    const streamB1 = [msg('system', 'SB'), msg('user', 'QB1')];
    const priorA = contextStateFromMessages(streamA1)!;
    const priorB = contextStateFromMessages(streamB1)!;

    const streamA2 = [...streamA1, msg('assistant', 'AA1')];
    const streamB2 = [...streamB1, msg('assistant', 'AB1'), msg('user', 'QB2')];

    const planA = planContextDump(priorA, streamA2);
    const planB = planContextDump(priorB, streamB2);

    expect(planA.mode).toBe('incremental');
    expect(planB.mode).toBe('incremental');
    if (planA.mode === 'incremental') expect(planA.newMessages).toEqual([msg('assistant', 'AA1')]);
    if (planB.mode === 'incremental') expect(planB.newMessages).toEqual([msg('assistant', 'AB1'), msg('user', 'QB2')]);

    // 流 B 的前缀被破坏不影响流 A 已经算出的结果（各自 prior 独立传入，互不写读对方状态）
    const streamBBroken = [msg('system', '完全变了'), msg('user', 'QB1')];
    const planBBroken = planContextDump(priorB, streamBBroken);
    expect(planBBroken.mode).toBe('full');
    expect(planA.mode).toBe('incremental');
  });
});

describe('contextStateFromMessages', () => {
  it('空数组无指纹', () => {
    expect(contextStateFromMessages([])).toBeUndefined();
  });

  it('单条消息：首尾即同一条', () => {
    const state: ContextStreamState = contextStateFromMessages([msg('user', 'hi')])!;
    expect(state).toEqual({
      count: 1,
      firstRole: 'user',
      firstContentPrefix: 'hi',
      lastRole: 'user',
      lastContentPrefix: 'hi',
    });
  });
});
