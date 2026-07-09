/**
 * summaryCalculator.ts — 汇总统计逻辑（从 runStructSpike 拆出）
 */

import type { RoundRecord, QuestionRecord } from './spikeUtils';

export interface ChannelSummaryMetrics {
  stateRounds: number;
  searchRounds: number;
  invalidRounds: number;
  parseSuccessRate: number;
  verbatimPassRate: number;
  dupIdCount: number;
  danglingRefCount: number;
  statusIllegalCount: number;
  finalDoneCount: number;
  abortCount: number;
  totalTokens: number;
}

/**
 * 计算单通道的汇总指标。
 */
export function calculateChannelMetrics(
  channelRounds: RoundRecord[],
  questionRecords: QuestionRecord[],
): ChannelSummaryMetrics {
  // 轮次分布
  const stateRounds = channelRounds.filter(r => r.roundType === 'state').length;
  const searchRounds = channelRounds.filter(r => r.roundType === 'search').length;
  const invalidRounds = channelRounds.filter(r => r.roundType === 'invalid').length;

  // parseSuccessRate 分母改为 state + invalid 轮（排除 search 轮）
  const stateInvalidTotal = stateRounds + invalidRounds;
  const parseOkCount = channelRounds.filter(r =>
    r.roundType === 'state' && r.metrics.parseOk && r.metrics.schemaOk
  ).length;
  const parseSuccessRate = stateInvalidTotal > 0 ? parseOkCount / stateInvalidTotal : 0;

  // 逐字校验通过率
  const totalVerbatim = channelRounds.reduce((a, r) => a + r.metrics.verbatimTotal, 0);
  const passVerbatim = channelRounds.reduce((a, r) => a + r.metrics.verbatimPass, 0);
  const verbatimPassRate = totalVerbatim > 0 ? passVerbatim / totalVerbatim : 0;

  // 错误指标
  const dupIdCount = channelRounds.reduce((a, r) => a + r.metrics.dupIds.length, 0);
  const danglingRefCount = channelRounds.reduce((a, r) => a + r.metrics.danglingRefs.length, 0);
  const statusIllegalCount = channelRounds.reduce((a, r) => a + r.metrics.statusIllegal.length, 0);

  // 完成指标
  const abortCount = questionRecords.filter(r => r.endReason === 'abort').length;
  const finalDoneCount = questionRecords.filter(r => r.finalStateDone).length;
  const totalTokens = channelRounds.reduce((a, r) => a + (r.usage?.totalTokens ?? 0), 0);

  return {
    stateRounds,
    searchRounds,
    invalidRounds,
    parseSuccessRate,
    verbatimPassRate,
    dupIdCount,
    danglingRefCount,
    statusIllegalCount,
    finalDoneCount,
    abortCount,
    totalTokens,
  };
}

/**
 * 打印汇总指标。
 */
export function printChannelMetrics(channel: string, metrics: ChannelSummaryMetrics, totalQuestions: number): void {
  // eslint-disable-next-line no-console
  console.log(`%c通道 ${channel}：
  轮次分布: state=${metrics.stateRounds} search=${metrics.searchRounds} invalid=${metrics.invalidRounds}
  解析成功率: ${(metrics.parseSuccessRate * 100).toFixed(1)}%（分母=${metrics.stateRounds + metrics.invalidRounds}）
  逐字校验通过率: ${(metrics.verbatimPassRate * 100).toFixed(1)}%
  完成题: ${metrics.finalDoneCount}/${totalQuestions}（done=true）
  重复编号: ${metrics.dupIdCount}
  悬空引用: ${metrics.danglingRefCount}
  状态非法: ${metrics.statusIllegalCount}
  中止数: ${metrics.abortCount}
  token: ${metrics.totalTokens}`,
    'color:#79818F');
}
