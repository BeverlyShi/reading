/**
 * research/scheduler.ts — 检索批次执行（BEV-363）
 *
 * 纯代码，零模型。批次内容由 Planner/Supervisor 给出、planValidation 已确认动作
 * 只落在 Ready Set 上，本模块只负责「把这一批打出去」：并发上限、单条超时、
 * 单点失败不杀整批。
 *
 * 刻意不在这里判断结果有没有用：'useful' / 'irrelevant' 是 Supervisor 的判断，
 * 执行层只知道「失败 / 空 / 有命中」三态。混在一起会让代码替模型下结论。
 */

import type { NormalizedSearchResult, SearchAction, SearchActionOutcome } from '../protocol';
import { ACTION_TIMEOUT_MS, MAX_BATCH_CONCURRENCY } from './limits';

export type RunAction = (
  action: SearchAction,
  signal: AbortSignal,
) => Promise<NormalizedSearchResult[]>;

export interface BatchOptions {
  concurrency?: number;
  timeoutMs?: number;
  /** 整轮研究的取消信号 */
  signal?: AbortSignal;
}

class ActionTimeoutError extends Error {
  constructor(ms: number) {
    super(`检索超时（${ms}ms）`);
    this.name = 'ActionTimeoutError';
  }
}

export class BatchCancelledError extends Error {
  constructor() {
    super('检索批次已取消');
    this.name = 'BatchCancelledError';
  }
}

/**
 * 超时与取消都必须让 race 落地，而不只是 abort 一个没人听的信号。
 *
 * 注意能力边界：底层的 searchSimilarChunks / webSearch 都不接收 AbortSignal，
 * 所以这里只能停止「等待」，停不掉已经发出去的请求——那一条请求仍会跑完并计费。
 * 要真正掐断，得让 V1 的检索服务先支持 signal，超出本期范围（见 BEV-366）。
 */
async function runWithTimeout(
  action: SearchAction,
  run: RunAction,
  timeoutMs: number,
  outer?: AbortSignal,
): Promise<NormalizedSearchResult[]> {
  if (outer?.aborted) throw new BatchCancelledError();
  const controller = new AbortController();
  let onAbort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(action, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ActionTimeoutError(timeoutMs));
        }, timeoutMs);
        onAbort = () => {
          controller.abort();
          reject(new BatchCancelledError());
        };
        outer?.addEventListener('abort', onAbort);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) outer?.removeEventListener('abort', onAbort);
  }
}

/**
 * 按并发上限执行一批检索。返回顺序与入参一致——attemptHistory 的可读性依赖它，
 * 而 Promise.allSettled 之外自己排队正是为了同时拿到「限流」与「保序」。
 */
export async function executeSearchBatch(
  actions: SearchAction[],
  run: RunAction,
  opts: BatchOptions = {},
): Promise<SearchActionOutcome[]> {
  const concurrency = Math.max(1, opts.concurrency ?? MAX_BATCH_CONCURRENCY);
  const timeoutMs = opts.timeoutMs ?? ACTION_TIMEOUT_MS;
  const executions = new Array<SearchActionOutcome>(actions.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= actions.length) return;
      const action = actions[index];
      // 已取消就不再派发新动作。少了这一步，用户取消后剩下的每一条检索仍会照常
      // 发出去并计费，取消要等整批各自超时才真正生效。
      if (opts.signal?.aborted) {
        executions[index] = { action, results: [], status: 'failed', error: '检索批次已取消' };
        continue;
      }
      try {
        const results = await runWithTimeout(action, run, timeoutMs, opts.signal);
        executions[index] = {
          action,
          results,
          status: results.length > 0 ? 'ok' : 'empty',
        };
      } catch (error) {
        // 单条失败退化成一次 failed 尝试：一次检索打不出去不该让整轮研究崩掉，
        // 但也不能假装它成功——Supervisor 要看见这条方向试过且失败了。
        executions[index] = {
          action,
          results: [],
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, actions.length) }, () => worker()),
  );
  return executions;
}
