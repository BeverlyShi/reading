/**
 * 模型用量落盘（架构 v2 任务 B6）：每次模型调用按「本地日期 × 任务 × 服务商 × 模型」累加进 model_usage_daily（schema v115），
 * models.usage 的总计 / 按任务 / 按模型都从这张表算，重启不清零。最近的明细仍只在内存（计量器的 recent）。
 *
 * 只有计数，不记正文。浏览器安全（只用 SqlExecutor）。
 */
import type { SqlExecutor } from '../db/types.js';
import type { UsageRecord, UsageSnapshot, UsageTotals } from '../gateway/usage.js';

export interface UsageDay extends UsageTotals {
  /** 本地日期 YYYY-MM-DD */
  day: string;
}

export interface UsageStore {
  /** 累加一条（排进库的队列；失败由调用方记） */
  add(r: UsageRecord): Promise<void>;
  /** 全部历史的总计、按任务、按模型 */
  snapshot(): Promise<UsageSnapshot>;
  /** 最近 days 天（含今天）每天的总计，旧的在前；没有调用的日子不出现 */
  byDay(days: number, now?: Date): Promise<UsageDay[]>;
}

/** 本地日期 YYYY-MM-DD（用户说「昨天用了多少」按本地日期算） */
export function usageDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

interface Row {
  task: string;
  provider: string;
  model: string;
  calls: number;
  failures: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
}

const empty = (): UsageTotals => ({ calls: 0, failures: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 });

function addRow(t: UsageTotals, r: Omit<Row, 'task' | 'provider' | 'model'>): void {
  t.calls += Number(r.calls) || 0;
  t.failures += Number(r.failures) || 0;
  t.promptTokens += Number(r.prompt_tokens) || 0;
  t.completionTokens += Number(r.completion_tokens) || 0;
  t.totalTokens += Number(r.total_tokens) || 0;
  t.costUsd += Number(r.cost_usd) || 0;
}

const SUMS = `SUM(calls) AS calls, SUM(failures) AS failures, SUM(prompt_tokens) AS prompt_tokens,
  SUM(completion_tokens) AS completion_tokens, SUM(total_tokens) AS total_tokens, SUM(cost_usd) AS cost_usd`;

export function createUsageStore(db: SqlExecutor): UsageStore {
  return {
    async add(r) {
      await db.execute(
        `INSERT INTO model_usage_daily (day, task, provider, model, calls, failures, prompt_tokens, completion_tokens, total_tokens, cost_usd)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
         ON CONFLICT (day, task, provider, model) DO UPDATE SET
           calls = calls + 1,
           failures = failures + excluded.failures,
           prompt_tokens = prompt_tokens + excluded.prompt_tokens,
           completion_tokens = completion_tokens + excluded.completion_tokens,
           total_tokens = total_tokens + excluded.total_tokens,
           cost_usd = cost_usd + excluded.cost_usd`,
        [
          usageDay(new Date(r.at)),
          r.task,
          r.provider,
          r.model,
          r.ok ? 0 : 1,
          r.promptTokens,
          r.completionTokens,
          r.totalTokens,
          r.costUsd ?? 0,
        ],
      );
    },

    async snapshot() {
      const rows = await db.select<Row[]>(`SELECT task, provider, model, ${SUMS} FROM model_usage_daily GROUP BY task, provider, model`);
      const all = empty();
      const byTask: Record<string, UsageTotals> = {};
      const byModel: Record<string, UsageTotals> = {};
      for (const r of rows) {
        addRow(all, r);
        addRow((byTask[r.task] ??= empty()), r);
        addRow((byModel[`${r.provider}/${r.model}`] ??= empty()), r);
      }
      return { all, byTask, byModel };
    },

    async byDay(days, now = new Date()) {
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, days - 1));
      const rows = await db.select<Array<Omit<Row, 'task' | 'provider' | 'model'> & { day: string }>>(
        `SELECT day, ${SUMS} FROM model_usage_daily WHERE day >= ? GROUP BY day ORDER BY day`,
        [usageDay(from)],
      );
      return rows.map((r) => {
        const t = empty();
        addRow(t, r);
        return { day: r.day, ...t };
      });
    },
  };
}
