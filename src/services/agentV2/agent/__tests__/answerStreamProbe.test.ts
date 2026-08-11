/**
 * answerStreamProbe.test.ts — 终局探测缓冲：先文本后 tool_call 的脏情况 / 真终局正常外流
 */
import { describe, it, expect, vi } from 'vitest';

import { createAnswerStreamProbe } from '../answerStreamProbe';

function harness(bufferChars = 80) {
  const deltas: string[] = [];
  const onToolCallStart = vi.fn();
  const probe = createAnswerStreamProbe({
    bufferChars,
    onAnswerDelta: text => deltas.push(text),
    onToolCallStart,
  });
  return { probe, deltas, onToolCallStart };
}

describe('createAnswerStreamProbe', () => {
  it('缓冲阈值内出现 tool_call：整段缓冲不作为答案外流', () => {
    const { probe, deltas, onToolCallStart } = harness();
    probe.pushText('让我先查一下这本书。');
    probe.noteToolCall();
    probe.pushText('（后续旁白）');
    probe.finish();
    expect(deltas).toEqual([]);
    expect(probe.emittedText()).toBe('');
    expect(probe.isToolRound()).toBe(true);
    expect(onToolCallStart).toHaveBeenCalledTimes(1);
  });

  it('攒够阈值即开始外流，后续增量逐段直通', () => {
    const { probe, deltas } = harness(10);
    probe.pushText('12345');
    expect(deltas).toEqual([]);
    probe.pushText('67890');
    expect(deltas).toEqual(['1234567890']);
    probe.pushText('后续');
    expect(deltas).toEqual(['1234567890', '后续']);
  });

  it('遇到换行提前外流（不必等攒满阈值）', () => {
    const { probe, deltas } = harness(80);
    probe.pushText('结论：\n');
    expect(deltas).toEqual(['结论：\n']);
  });

  it('阈值内的短终局答案在流末补吐', () => {
    const { probe, deltas } = harness(80);
    probe.pushText('书里没有提到这一点。');
    expect(deltas).toEqual([]);
    probe.finish();
    expect(deltas).toEqual(['书里没有提到这一点。']);
    expect(probe.isToolRound()).toBe(false);
  });

  it('工具轮的 finish 不补吐，onToolCallStart 只报一次', () => {
    const { probe, deltas, onToolCallStart } = harness();
    probe.pushText('先搜一下');
    probe.noteToolCall();
    probe.noteToolCall();
    probe.finish();
    expect(deltas).toEqual([]);
    expect(onToolCallStart).toHaveBeenCalledTimes(1);
  });
});
