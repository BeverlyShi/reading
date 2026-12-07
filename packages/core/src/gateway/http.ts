/**
 * gateway/http.ts — 模型请求的传输层：超时 + 重试（原界面 aiHttp，BEV-298 P1）与 SSE 读取（原 llm/sse）。
 *
 * 与进程无关：fetch 由宿主注入（界面走桌面壳的 appFetch，Node 侧用全局 fetch）。
 *
 * - 网络错 / 429 / 5xx：指数退避重试（500ms → 1s → 2s）；4xx 等不可重试错误原样
 *   返回响应，由调用方按 res.ok 处理。
 * - 每次尝试带 AbortController 超时。非流式响应的头部在服务端生成完毕后才到达，超时须覆盖整段
 *   生成时间；流式响应头部先到，正文挂起由 readChunkIdleGuarded 的空闲超时兜底。
 */

import { DEFAULT_MESSAGES, type GatewayMessages } from './errors.js';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_RETRIES = 2;
const backoffMs = (attempt: number) => 500 * 2 ** attempt;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export interface RetryOpts {
  /** 单次尝试从发起到收到响应头的超时（非流式即覆盖整段生成），默认 60s */
  timeoutMs?: number;
  /** 网络错 / 429 / 5xx / 超时的最大重试次数，默认 2 */
  retries?: number;
  /** 外部中止信号：abort 时立即停止并抛出 AbortError，不重试 */
  signal?: AbortSignal;
  /**
   * 超时是否计入重试，默认 true。false = 超时即放弃，429/5xx/网络错仍照常重试——供「请求本身就重、
   * 重发一次大概率还是超时」的批量后台链路使用（见 contextAnnotationService）。
   */
  retryOnTimeout?: boolean;
  /** 超时报错文字，默认中文 */
  messages?: Pick<GatewayMessages, 'timeout'>;
}

export async function fetchWithRetry(
  fetcher: FetchLike,
  url: string,
  init: RequestInit,
  opts: RetryOpts = {},
): Promise<Response> {
  const {
    timeoutMs = 60_000, retries = DEFAULT_RETRIES, signal: externalSignal, retryOnTimeout = true,
    messages = DEFAULT_MESSAGES,
  } = opts;
  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);

    // 联动外部 signal：abort 时立即 abort 内部 controller（不重试）
    let externalAbortListener: (() => void) | undefined;
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new DOMException('Aborted', 'AbortError');
      }
      externalAbortListener = () => ac.abort();
      externalSignal.addEventListener('abort', externalAbortListener);
    }

    try {
      const res = await fetcher(url, { ...init, signal: ac.signal });
      if (!res.ok && (res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(backoffMs(attempt));
        continue;
      }
      return res;
    } catch (e) {
      if (externalSignal?.aborted) throw e;
      // 超时且调用方声明「超时不重试」→ 直接放弃：同一个大 prompt 重发一次大概率还是超时
      if (attempt < retries && !(timedOut && !retryOnTimeout)) {
        await sleep(backoffMs(attempt));
        continue;
      }
      if (timedOut) throw new Error(messages.timeout(Math.round(timeoutMs / 1000)));
      throw e;
    } finally {
      clearTimeout(timer);
      if (externalSignal && externalAbortListener) {
        externalSignal.removeEventListener('abort', externalAbortListener);
      }
    }
  }
}

/**
 * 流式正文的空闲超时：单次 read 超过 idleMs 收不到任何数据即取消流并抛错。
 * 治「服务器不回 [DONE] / 连接半死」时死等的问题；正常流每个 token 间隔远小于 idleMs。
 */
export async function readChunkIdleGuarded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs = 60_000,
  messages: Pick<GatewayMessages, 'streamIdle'> = DEFAULT_MESSAGES,
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error(messages.streamIdle(Math.round(idleMs / 1000))));
        }, idleMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ReadSseOpts {
  /** 流式正文空闲超时（默认 60s） */
  idleMs?: number;
  /** 每处理完一个网络批次调一次（供调用方对累积正文做增量扫描） */
  onBatchEnd?: () => void;
  /** 外部中止信号：abort 时通过 reader.cancel() 中断流读取（BEV-343）*/
  signal?: AbortSignal;
  messages?: Pick<GatewayMessages, 'streamIdle'>;
}

/**
 * 通用 SSE 流读取：逐行拆 `data: ` 前缀、[DONE] 终止、空闲超时兜底。
 * 每行 data 载荷如何解析由服务商适配器决定，这里不感知服务商格式。
 */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
  opts: ReadSseOpts = {},
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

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
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { done, value } = await readChunkIdleGuarded(reader, opts.idleMs, opts.messages);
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
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  } finally {
    if (opts.signal && abortListener) opts.signal.removeEventListener('abort', abortListener);
  }
}
