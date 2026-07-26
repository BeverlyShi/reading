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

import type { NormalizedSearchResult, SearchAction } from '../protocol';
import { ACTION_TIMEOUT_MS, MAX_BATCH_CONCURRENCY } from './limits';

export type ActionStatus = 'ok' | 'empty' | 'failed';

export interface ActionExecution {
  action: SearchAction;
  results: NormalizedSearchResult[];
  status: ActionStatus;
  /** status='failed' 时的原因，进 attemptHistory 供追溯 */
  error?: string;
}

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

async function runWithTimeout(
  action: SearchAction,
  run: RunAction,
  timeoutMs: number,
  outer?: AbortSignal,
): Promise<NormalizedSearchResult[]> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  outer?.addEventListener('abort', onAbort);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(action, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ActionTimeoutError(timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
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
): Promise<ActionExecution[]> {
  const concurrency = Math.max(1, opts.concurrency ?? MAX_BATCH_CONCURRENCY);
  const timeoutMs = opts.timeoutMs ?? ACTION_TIMEOUT_MS;
  const executions = new Array<ActionExecution>(actions.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= actions.length) return;
      const action = actions[index];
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
