import { appFetch } from './httpClient';
import i18n from '@/i18n';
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
  /**
   * 超时是否计入重试，默认 true（保持原行为）。
   * false = 超时即放弃，429/5xx/网络错仍照常重试——供「请求本身就重、重发一次大概率
   * 还是超时」的批量后台链路使用（见 contextAnnotationService）。
   */
  retryOnTimeout?: boolean;
}

export async function aiFetch(url: string, init: RequestInit, opts: AiFetchOpts = {}): Promise<Response> {
  const {
    timeoutMs = 60_000, retries = DEFAULT_RETRIES, signal: externalSignal, retryOnTimeout = true,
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
      // 超时且调用方声明「超时不重试」→ 直接放弃：同一个大 prompt 重发一次大概率还是
      // 超时，只会把单条耗时翻成 N 倍、prompt token 白烧 N 遍。429/5xx/网络错不受影响。
      if (attempt < retries && !(timedOut && !retryOnTimeout)) {
        await sleep(backoffMs(attempt));
        continue;
      }
      if (timedOut) {
        throw new Error(i18n.t('app:ai.requestTimeout', { seconds: Math.round(timeoutMs / 1000) }));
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
          reject(new Error(i18n.t('app:ai.streamIdle', { seconds: Math.round(idleMs / 1000) })));
        }, idleMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
