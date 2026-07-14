/**
 * llm/sse.ts — 通用 SSE 流读取（取代 aiChatService / canvasExtractService 的两份手写实现）
 *
 * 只负责传输层：逐行拆 `data: ` 前缀、[DONE] 终止、空闲超时兜底（readChunkIdleGuarded，
 * BEV-298 P1，治「服务器不回 [DONE]/连接半死」时死等）。每行 data 载荷如何解析由
 * Provider 适配器决定，本模块不感知服务商格式。
 */

import { readChunkIdleGuarded } from '../aiHttp';

export interface ReadSseOpts {
  /** 流式正文空闲超时，透传 readChunkIdleGuarded（默认 60s） */
  idleMs?: number;
  /** 每处理完一个网络批次调一次（供调用方对累积正文做增量扫描） */
  onBatchEnd?: () => void;
  /** 外部中止信号：abort 时通过 reader.cancel() 中断流读取（BEV-343）*/
  signal?: AbortSignal;
}

export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
  opts: ReadSseOpts = {},
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // BEV-343：外部 signal 联动——abort 时通过 reader.cancel() 掐断流
  let abortListener: (() => void) | undefined;
  if (opts.signal) {
    if (opts.signal.aborted) {
      reader.cancel().catch(() => {});
      throw new DOMException('Aborted', 'AbortError');
    }
    abortListener = () => {
      reader.cancel().catch(() => {});
    };
    opts.signal.addEventListener('abort', abortListener);
  }

  try {
    while (true) {
      // 每轮读前检查 abort
      if (opts.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const { done, value } = await readChunkIdleGuarded(reader, opts.idleMs);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]') return;
        onData(data);
      }
      opts.onBatchEnd?.();
    }

    // 完流后再检查一次 abort（防 reader.cancel 伪装成正常完流）
    if (opts.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
  } finally {
    if (opts.signal && abortListener) {
      opts.signal.removeEventListener('abort', abortListener);
    }
  }
}
