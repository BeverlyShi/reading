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
}

export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
  opts: ReadSseOpts = {},
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await readChunkIdleGuarded(reader, opts.idleMs);
    if (done) return;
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
}
