import { INVESTMENT_COVERAGE_SET, type InvestmentCoverageQuestion } from './investmentCoverageEvalSet';
import type { InvestmentJudgeResult } from './investmentCoverageJudge';

export const INVESTMENT_EVAL_ISOLATION = {
  history: 'empty',
  persistentLedger: false,
  userSessionWrites: false,
} as const;

export interface InvestmentSummaryResult {
  id: string;
  status: 'ok' | 'skipped' | 'answer_error' | 'judge_error';
  elapsedMs: number;
  score?: InvestmentJudgeResult;
}

export function nearestRankPercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
}

/**
 * A4 5.1 修复：陷阱题分类此前硬编码查内置集（INVESTMENT_COVERAGE_SET），busybrain 等题集
 * 走 override/主题文件通道，题号完全不在内置集里，会导致全部题目被当成 normal、trapTotal
 * 恒为 0 且不报错。改为按当前生效的题集（questions 参数）查——调用方（
 * runInvestmentCoverageEvals.ts）已持有 resolveActiveQuestionSet() 的结果，直接传入；
 * 默认值保留内置集，兼容零参调用（如既有单测）。
 */
export function summarizeInvestmentCoverage(
  results: InvestmentSummaryResult[],
  questions: Pick<InvestmentCoverageQuestion, 'id' | 'trap'>[] = INVESTMENT_COVERAGE_SET,
) {
  const scored = results.filter(result => result.score);
  const normal = scored.filter(result => !questions.find(q => q.id === result.id)?.trap);
  const traps = scored.filter(result => questions.find(q => q.id === result.id)?.trap);
  const elapsed = results.filter(result => result.elapsedMs > 0).map(result => result.elapsedMs);
  const average = (items: InvestmentSummaryResult[]) => items.length
    ? Math.round(items.reduce((sum, item) => sum + (item.score?.qualityScore ?? 0), 0) / items.length * 10) / 10
    : null;

  return {
    requested: results.length,
    scored: scored.length,
    normalAverage: average(normal),
    normalPassed: normal.filter(item => item.score?.passed).length,
    normalTotal: normal.length,
    trapPassed: traps.filter(item => item.score?.passed).length,
    trapTotal: traps.length,
    hardFailureQuestions: scored.filter(item => (item.score?.hardFailures.length ?? 0) > 0).length,
    errorQuestions: results.filter(item => item.status === 'answer_error' || item.status === 'judge_error').length,
    p50Ms: nearestRankPercentile(elapsed, 0.5),
    p90Ms: nearestRankPercentile(elapsed, 0.9),
  };
}

export async function runSequentiallyWithoutStopping<T, R>(
  items: T[],
  execute: (item: T) => Promise<R>,
  onError: (item: T, error: unknown) => R,
  onResult?: (result: R) => Promise<void>,
): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) {
    let result: R;
    try {
      result = await execute(item);
    } catch (error) {
      result = onError(item, error);
    }
    results.push(result);
    await onResult?.(result);
  }
  return results;
}
