/**
 * agent/answerStreamBuffer.ts — 终局轮流式缓冲。
 *
 * agent 循环无法预知哪一轮是终局轮。模型可能先吐一小段旁白再发 tool_call，缓冲可以在
 * tool_call 出现时丢弃这段过程文本；真正的终局答案达到阈值、出现换行或流结束时再外流。
 */

import { ANSWER_BUFFER_CHARS } from './limits';

export interface AnswerStreamBufferOptions {
  bufferChars?: number;
  onAnswerDelta: (text: string) => void;
  onToolCallStart?: () => void;
}

export interface AnswerStreamBuffer {
  pushText: (delta: string) => void;
  noteToolCall: () => void;
  finish: () => void;
  isToolRound: () => boolean;
  emittedText: () => string;
}

export function createAnswerStreamBuffer(opts: AnswerStreamBufferOptions): AnswerStreamBuffer {
  const threshold = opts.bufferChars ?? ANSWER_BUFFER_CHARS;
  let buffer = '';
  let streaming = false;
  let toolRound = false;
  let emitted = '';

  function emit(text: string): void {
    if (!text) return;
    emitted += text;
    opts.onAnswerDelta(text);
  }

  function pushText(delta: string): void {
    if (!delta || toolRound) return;
    if (streaming) {
      emit(delta);
      return;
    }
    buffer += delta;
    if (buffer.length >= threshold || buffer.includes('\n')) {
      streaming = true;
      const pending = buffer;
      buffer = '';
      emit(pending);
    }
  }

  function noteToolCall(): void {
    if (toolRound) return;
    toolRound = true;
    buffer = '';
    opts.onToolCallStart?.();
  }

  function finish(): void {
    if (toolRound || !buffer) return;
    streaming = true;
    const pending = buffer;
    buffer = '';
    emit(pending);
  }

  return {
    pushText,
    noteToolCall,
    finish,
    isToolRound: () => toolRound,
    emittedText: () => emitted,
  };
}
