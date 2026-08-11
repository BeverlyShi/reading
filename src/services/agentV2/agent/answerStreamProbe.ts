/**
 * agent/answerStreamProbe.ts — 终局轮探测缓冲（硬切阶段 3，方案 §2.7）
 *
 * agent 循环无法预知哪一轮是终局轮（模型不再发 tool_call、直接写答案的那轮），所以每轮都发
 * 流式请求。麻烦在于模型可能**先吐一段文本再发 tool_call**（"让我先搜一下……"），这段文本
 * 不是答案，直接上屏就是把过程当结论给用户。
 *
 * 策略：文本增量先进缓冲区，攒到阈值或遇到首个换行才开始外流；在那之前若出现 tool_call 分片，
 * 整段缓冲作废（转为过程展示，不进答案）。工具轮的前置文本通常很短，这个缓冲几乎不伤害真
 * 终局轮的首字延迟。
 *
 * 纯逻辑，无 IO：装配层（agentDriver 的 chatStream 实现）把它接到 StreamHandlers 上。
 */

import { ANSWER_BUFFER_CHARS } from './limits';

export interface AnswerStreamProbeOptions {
  /** 缓冲阈值（字符），缺省 ANSWER_BUFFER_CHARS */
  bufferChars?: number;
  /** 判定为答案后逐段外流；缓冲期内不调用 */
  onAnswerDelta: (text: string) => void;
  /** 首次探测到 tool_call 分片时调一次（供 UI 切到「检索中」形态） */
  onToolCallStart?: () => void;
}

export interface AnswerStreamProbe {
  /** 喂一段文本增量 */
  pushText: (delta: string) => void;
  /** 喂一次 tool_call 分片信号 */
  noteToolCall: () => void;
  /** 流结束时调用：仍在缓冲区里的文本若不是工具轮则补流出去 */
  finish: () => void;
  /** 本轮是否已判定为工具轮 */
  isToolRound: () => boolean;
  /** 本轮真正外流过的答案文本（供断言与 UI 对账） */
  emittedText: () => string;
}

export function createAnswerStreamProbe(opts: AnswerStreamProbeOptions): AnswerStreamProbe {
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
    if (!delta) return;
    // 已判定工具轮：后续文本一律当过程，不再外流
    if (toolRound) return;
    if (streaming) {
      emit(delta);
      return;
    }
    buffer += delta;
    // 换行是模型分段的自然信号：终局轮几乎必定分段，用它把首字延迟压回来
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
    // 缓冲区里的前置文本作废：它是模型的旁白，不是答案。
    // 已经外流出去的部分收不回来（缓冲阈值就是为了让这种情况罕见），此时驱动器仍按工具轮处理。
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
