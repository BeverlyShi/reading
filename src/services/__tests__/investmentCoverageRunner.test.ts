import { describe, expect, it } from 'vitest';
import {
  INVESTMENT_EVAL_ISOLATION,
  nearestRankPercentile,
  runSequentiallyWithoutStopping,
  summarizeInvestmentCoverage,
  type InvestmentSummaryResult,
} from '../__evals__/investmentCoverageMetrics';
import { createInvestmentTraceCollector } from '../__evals__/investmentCoverageTrace';
import {
  sinkDecision,
  sinkEvidenceSummary,
  sinkResearchRound,
  sinkTiming,
  sinkUsage,
} from '../aiChatTraceSink';

describe('investment coverage runner infrastructure', () => {
  it('uses nearest-rank percentiles without mixing in missing timings', () => {
    const elapsed = Array.from({ length: 15 }, (_, index) => (index + 1) * 100);
    expect(nearestRankPercentile(elapsed, 0.5)).toBe(800);
    expect(nearestRankPercentile(elapsed, 0.9)).toBe(1400);
    expect(nearestRankPercentile([], 0.9)).toBe(0);
  });

  it('keeps evaluation state isolated from user persistence', () => {
    expect(INVESTMENT_EVAL_ISOLATION).toEqual({
      history: 'empty',
      persistentLedger: false,
      userSessionWrites: false,
    });
  });

  it('continues after an individual question throws', async () => {
    const completed: string[] = [];
    const results = await runSequentiallyWithoutStopping(
      ['Q01', 'Q02', 'Q03'],
      async id => {
        if (id === 'Q02') throw new Error('boom');
        return `${id}:ok`;
      },
      (id, error) => `${id}:${error instanceof Error ? error.message : 'error'}`,
      async result => { completed.push(result); },
    );

    expect(results).toEqual(['Q01:ok', 'Q02:boom', 'Q03:ok']);
    expect(completed).toEqual(results);
  });

  it('summarizes hard failures and answer-chain elapsedMs only', () => {
    const results = [
      {
        id: 'Q01',
        elapsedMs: 100,
        status: 'ok',
        score: { qualityScore: 100, passed: true, hardFailures: [] },
      },
      {
        id: 'Q04',
        elapsedMs: 300,
        status: 'ok',
        score: { qualityScore: 70, passed: false, hardFailures: ['central_conclusion_wrong'] },
      },
      { id: 'Q05', elapsedMs: 0, status: 'skipped' },
    ] as InvestmentSummaryResult[];

    expect(summarizeInvestmentCoverage(results)).toMatchObject({
      requested: 3,
      scored: 2,
      normalPassed: 1,
      trapPassed: 0,
      hardFailureQuestions: 1,
      p50Ms: 100,
      p90Ms: 300,
    });
  });

  it('aligns trace metrics by runId and questionId', async () => {
    const collector = createInvestmentTraceCollector('run-1', 'Q08', 'legacy');
    collector.start();
    await sinkTiming('probe', 'Probe', 10);
    await sinkTiming('research', 'Research', 20);
    await sinkTiming('review', 'Review', 5);
    await sinkDecision('research', 'tool_calls', ['search_books', 'read_section']);
    await sinkResearchRound(2);
    await sinkUsage('research', '研究第 2 圈', {
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
    });
    await sinkEvidenceSummary('软终止', 2, 120, 3, 'full');
    const metrics = collector.stop();

    expect(metrics).toMatchObject({
      phaseElapsedMs: { probe: 10, research: 20, answer: 0, review: 5 },
      researchRounds: 2,
      toolCalls: 2,
      tokenUsage: { prompt: 100, completion: 20, total: 120 },
      exitReason: '软终止',
      evidenceCount: 3,
    });
  });
});
