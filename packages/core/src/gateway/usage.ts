/**
 * gateway/usage.ts — 用量统计：每次模型调用记一条（任务、服务商、模型、token、耗时、成败）。
 *
 * 进程内的计量器，按任务 / 模型累计，留最近 200 条明细。宿主可以 subscribe 把记录转存
 * （服务进程托管网关后落诊断日志或库），界面和助手各自的计量器届时并到服务里。
 */

import type { LlmUsage } from './types.js';

export type UsageSource = 'task' | 'agent';

export interface UsageRecord {
  /** 毫秒时间戳 */
  at: number;
  source: UsageSource;
  /** 任务名（LlmTaskName）；助手对话是 'agent' */
  task: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** 服务商或 Pi 算好的花费（美元）；算不出就没有 */
  costUsd?: number;
  ok: boolean;
  /** 发起到结束的毫秒数 */
  ms: number;
  /** 失败时的报错前 200 字 */
  error?: string;
}

export interface UsageTotals {
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface UsageSnapshot {
  all: UsageTotals;
  byTask: Record<string, UsageTotals>;
  byModel: Record<string, UsageTotals>;
}

const RECENT_MAX = 200;

const emptyTotals = (): UsageTotals => ({
  calls: 0, failures: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0,
});

function add(t: UsageTotals, r: UsageRecord): void {
  t.calls += 1;
  if (!r.ok) t.failures += 1;
  t.promptTokens += r.promptTokens;
  t.completionTokens += r.completionTokens;
  t.totalTokens += r.totalTokens;
  t.costUsd += r.costUsd ?? 0;
}

export class UsageMeter {
  private readonly all = emptyTotals();
  private readonly byTask = new Map<string, UsageTotals>();
  private readonly byModel = new Map<string, UsageTotals>();
  private readonly recentList: UsageRecord[] = [];
  private readonly listeners = new Set<(r: UsageRecord) => void>();

  record(input: Omit<UsageRecord, 'promptTokens' | 'completionTokens' | 'totalTokens'> & { usage?: LlmUsage }): UsageRecord {
    const { usage, ...rest } = input;
    const r: UsageRecord = {
      ...rest,
      promptTokens: usage?.promptTokens ?? 0,
      completionTokens: usage?.completionTokens ?? 0,
      totalTokens: usage?.totalTokens ?? 0,
    };
    add(this.all, r);
    const bucket = (m: Map<string, UsageTotals>, key: string) => {
      let t = m.get(key);
      if (!t) m.set(key, (t = emptyTotals()));
      add(t, r);
    };
    bucket(this.byTask, r.task);
    bucket(this.byModel, `${r.provider}/${r.model}`);
    this.recentList.push(r);
    if (this.recentList.length > RECENT_MAX) this.recentList.shift();
    for (const fn of this.listeners) {
      try {
        fn(r);
      } catch {
        // 转存失败不影响调用本身
      }
    }
    return r;
  }

  snapshot(): UsageSnapshot {
    const obj = (m: Map<string, UsageTotals>) => Object.fromEntries([...m].map(([k, v]) => [k, { ...v }]));
    return { all: { ...this.all }, byTask: obj(this.byTask), byModel: obj(this.byModel) };
  }

  /** 最近的明细，旧的在前 */
  recent(limit = RECENT_MAX): UsageRecord[] {
    return this.recentList.slice(-limit);
  }

  subscribe(fn: (r: UsageRecord) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
