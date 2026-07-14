import { appFetch } from './httpClient';
export { isAbortError } from './llm/types';

/**
 * AI 请求容错层（BEV-298 P1）：把 embeddingService 里验证过的重试纪律抽为公共层，
 * 供对话 / 结论卡提取等用户强感知链路复用——此前这些链路无超时无重试，API 抖动
 * 一次即整体失败，流式挂起则前端永久等待。
 *
 * - 网络错 / 429 / 5xx：指数退避重试（500ms → 1s → 2s）；4xx 等不可重试错误原样
 *   返回响应，由调用方按 res.ok 处理（报错文案各链路自有口径）。
 * - 每次尝试带 AbortController 超时。注意语义：非流式响应的头部在服务端生成完毕后
 *   才到达，超时须覆盖整段生成时间；流式响应头部先到，正文挂起由 readChunkIdleGuarded
 *   的空闲超时兜底。
 */

const DEFAULT_RETRIES = 2;
const backoffMs = (attempt: number) => 500 * 2 ** attempt;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export interface AiFetchOpts {
  /** 单次尝试从发起到收到响应头的超时（非流式即覆盖整段生成），默认 60s */
  timeoutMs?: number;
  /** 网络错 / 429 / 5xx / 超时的最大重试次数，默认 2 */
  retries?: number;
  /** 外部中止信号：abort 时立即停止并抛出 AbortError，不重试 */
  signal?: AbortSignal;
}

export async function aiFetch(url: string, init: RequestInit, opts: AiFetchOpts = {}): Promise<Response> {
  const { timeoutMs = 60_000, retries = DEFAULT_RETRIES, signal: externalSignal } = opts;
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
      const res = await appFetch(url, { ...init, signal: ac.signal });
      if (!res.ok && (res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(backoffMs(attempt));
        continue;
      }
      return res;
    } catch (e) {
      // 外部 abort → 立即抛出，不重试
      if (externalSignal?.aborted) {
        throw e;
      }
      if (attempt < retries) {
        await sleep(backoffMs(attempt));
        continue;
      }
      if (timedOut) {
        throw new Error(`AI 请求超时（${Math.round(timeoutMs / 1000)} 秒无响应），请重试`);
      }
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
 * 治「服务器不回 [DONE] / 连接半死」时 while(true) 死等的问题；正常流每个
 * token 间隔远小于 idleMs，不会误伤。
 */
export async function readChunkIdleGuarded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs = 60_000,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error(`AI 响应中断（${Math.round(idleMs / 1000)} 秒未收到数据），请重试`));
        }, idleMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
