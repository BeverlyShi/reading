import { fetchWithRetry, readChunkIdleGuarded as coreReadChunkIdleGuarded, type RetryOpts } from '@reading/core/gateway';
import { appFetch } from './httpClient';
import i18n from '@/i18n';
export { isAbortError } from './llm/types';

/**
 * AI 请求容错层（BEV-298 P1）：实现已搬进模型网关（@reading/core/gateway 的 http.ts），
 * 这里只把界面的 appFetch 和 i18n 报错文字接上，供仍按 URL 直接发请求的链路使用。
 */

export type AiFetchOpts = Omit<RetryOpts, 'messages'>;

const messages = {
  timeout: (seconds: number) => i18n.t('app:ai.requestTimeout', { seconds }),
  streamIdle: (seconds: number) => i18n.t('app:ai.streamIdle', { seconds }),
};

export function aiFetch(url: string, init: RequestInit, opts: AiFetchOpts = {}): Promise<Response> {
  return fetchWithRetry((u, i) => appFetch(u, i), url, init, { ...opts, messages });
}

/** 流式正文的空闲超时：单次 read 超过 idleMs 收不到任何数据即取消流并抛错 */
export function readChunkIdleGuarded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs = 60_000,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return coreReadChunkIdleGuarded(reader, idleMs, messages);
}
