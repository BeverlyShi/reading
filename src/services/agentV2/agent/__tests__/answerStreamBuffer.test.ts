/**
 * answerStreamBuffer.test.ts — 终局流缓冲：过程文本丢弃，真终局正常外流。
 */
import { describe, it, expect, vi } from 'vitest';

import { createAnswerStreamBuffer } from '../answerStreamBuffer';

function harness(bufferChars = 80) {
  const deltas: string[] = [];
  const onToolCallStart = vi.fn();
  const buffer = createAnswerStreamBuffer({
    bufferChars,
    onAnswerDelta: text => deltas.push(text),
    onToolCallStart,
  });
  return { buffer, deltas, onToolCallStart };
}

describe('createAnswerStreamBuffer', () => {
  it('缓冲阈值内出现 tool_call：整段缓冲不作为答案外流', () => {
    const { buffer, deltas, onToolCallStart } = harness();
    buffer.pushText('让我先查一下这本书。');
    buffer.noteToolCall();
    buffer.pushText('（后续旁白）');
    buffer.finish();
    expect(deltas).toEqual([]);
    expect(buffer.emittedText()).toBe('');
    expect(buffer.isToolRound()).toBe(true);
    expect(onToolCallStart).toHaveBeenCalledTimes(1);
  });

  it('攒够阈值即开始外流，后续增量逐段直通', () => {
    const { buffer, deltas } = harness(10);
    buffer.pushText('12345');
    expect(deltas).toEqual([]);
    buffer.pushText('67890');
    expect(deltas).toEqual(['1234567890']);
    buffer.pushText('后续');
    expect(deltas).toEqual(['1234567890', '后续']);
  });

  it('遇到换行提前外流（不必等攒满阈值）', () => {
    const { buffer, deltas } = harness(80);
    buffer.pushText('结论：\n');
    expect(deltas).toEqual(['结论：\n']);
  });

  it('阈值内的短终局答案在流末补吐', () => {
    const { buffer, deltas } = harness(80);
    buffer.pushText('书里没有提到这一点。');
    expect(deltas).toEqual([]);
    buffer.finish();
    expect(deltas).toEqual(['书里没有提到这一点。']);
    expect(buffer.isToolRound()).toBe(false);
  });

  it('工具轮的 finish 不补吐，onToolCallStart 只报一次', () => {
    const { buffer, deltas, onToolCallStart } = harness();
    buffer.pushText('先搜一下');
    buffer.noteToolCall();
    buffer.noteToolCall();
    buffer.finish();
    expect(deltas).toEqual([]);
    expect(onToolCallStart).toHaveBeenCalledTimes(1);
  });
});

