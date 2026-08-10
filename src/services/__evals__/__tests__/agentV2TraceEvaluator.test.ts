import { describe, expect, it } from 'vitest';
import type { TraceRecord } from '../../aiChatTraceSink';
import {
  evaluateAgentV2TraceRecords,
  evaluateFinalAnswer,
  evaluateResearchTerminal,
  summarizeResearchMetricsByVersion,
} from '../agentV2TraceEvaluator';

const IDS = { conversationId: 'conv-1', taskId: 'task-1', runId: 'run-1' };
let ordinal = 0;

function trace(kind: TraceRecord['kind'], fields: Partial<TraceRecord> = {}): TraceRecord {
  ordinal += 1;
  return {
    ts: `2026-08-09T00:00:${String(ordinal).padStart(2, '0')}.000Z`,
    turn: 1,
    phase: null,
    kind,
    ...IDS,
    ...fields,
  };
}

function runtime(type: string, fields: Record<string, unknown> = {}): TraceRecord {
  return trace('agent_runtime', {
    runtimeEvent: {
      schemaVersion: 1,
      type,
      ...IDS,
      timestamp: '2026-08-09T00:00:00.000Z',
      ...fields,
    } as TraceRecord['runtimeEvent'],
  });
}

function assessment(statuses: Array<'supported' | 'missing'>, verdict: string) {
  return {
    answerDimensions: statuses.map((status, index) => ({
      id: `d${index + 1}`,
      label: `维度 ${index + 1}`,
      necessity: 'required',
      status,
      supportingAliases: status === 'supported' ? [`src_${index + 1}`] : [],
    })),
    verdict,
  };
}

function submitTranscript(value: ReturnType<typeof assessment>): TraceRecord {
  return trace('research_transcript', {
    phase: 'research',
    transcriptTurnIndex: 1,
    transcriptOrdinal: 0,
    transcriptEntry: {
      kind: 'assistant',
      turnIndex: 1,
      ordinal: 0,
      toolCalls: [{
        toolUseId: 'submit-1',
        tool: 'submit_answer',
        input: { assessment: value },
      }],
    },
  });
}

function reviewed(checks: unknown[]): TraceRecord {
  return trace('answer_review_io', {
    phase: 'review',
    answerReviewResult: { schemaVersion: 1, checks },
  });
}

function gate(issues: Array<{ code: string }> = [], autoFixes?: string[]): TraceRecord {
  return trace('answer_gate_io', {
    phase: 'answer',
    answerGateOutcome: issues.length > 0
      ? { verdict: 'mechanical_fail', issues }
      : {
        verdict: 'pass',
        promotion: { ok: true, citations: [], issues: [] },
        ...(autoFixes ? { autoFixes } : {}),
      },
  });
}

function finalized(destination: string, coverage?: string): TraceRecord {
  return trace('answer_finalize', {
    phase: 'answer',
    answerFinalizeInfo: { destination, ...(coverage ? { coverage } : {}) },
  });
}

describe('agentV2TraceEvaluator — ResearchTerminalEvaluation', () => {
  it('完整模型提交：归约轮次/检索/required coverage，process verdict=pass', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: 'scope' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      runtime('research_tool_started', { tool: 'search_books', summary: 'q1' }),
      runtime('research_turn_started', { turnIndex: 1 }),
      runtime('research_tool_started', { tool: 'search_web', summary: 'q2' }),
      submitTranscript(assessment(['supported', 'supported'], 'sufficient_complete')),
      runtime('research_answer_pending', { coverage: 'complete' }),
    ];
    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'model_submit',
      closureReason: 'semantic_sufficient',
      coverage: 'complete',
      turnCount: 2,
      searchCount: 2,
      requiredDimensionCoverage: { supported: 2, missing: 0, total: 2, ratio: 1 },
      processVerdict: 'pass',
    });
  });

  it('部分模型提交：研究结论保持 partial', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: 'scope' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      submitTranscript(assessment(['supported', 'missing'], 'sufficient_partial')),
      runtime('research_answer_pending', { coverage: 'partial' }),
    ];
    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'model_submit',
      closureReason: 'semantic_sufficient',
      coverage: 'partial',
      requiredDimensionCoverage: { supported: 1, missing: 1, total: 2, ratio: 0.5 },
      processVerdict: 'partial',
    });
  });

  it('forced：机械 reason 映射为持久化 closureReason，不凭空补 required coverage', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: 'scope' }),
      runtime('research_forced_closure', { reason: 'max_turns', turnIndex: 2 }),
      runtime('research_turn_started', { turnIndex: 2 }),
      runtime('research_answer_pending', { coverage: 'partial' }),
    ];
    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'forced',
      closureReason: 'turn_limit',
      coverage: 'partial',
      requiredDimensionCoverage: 'unknown',
      processVerdict: 'partial',
    });
  });

  it('研究阶段 blocked：没有 answer_pending 时才判 research fail', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: 'scope' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      runtime('task_blocked', {
        terminalKind: 'blocked',
        blocked: { schemaVersion: 1, code: 'research_blocked', message: 'blocked' },
      }),
    ];
    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'blocked',
      processVerdict: 'fail',
      closureReason: 'unknown',
      coverage: 'unknown',
    });
  });
});

describe('agentV2TraceEvaluator — FinalAnswerEvaluation', () => {
  it('complete finalize：review/gate 均无问题时各类计数为 0', () => {
    const result = evaluateFinalAnswer([
      gate(),
      reviewed([]),
      finalized('finalize', 'complete'),
    ]);
    expect(result).toMatchObject({
      destination: 'finalize',
      coverage: 'complete',
      answerVerdict: 'pass',
      reviewAttemptCount: 1,
      reviewIssueCount: 0,
      citationIssueCount: 0,
      fabricationIssueCount: 0,
      unsupportedSynthesisIssueCount: 0,
      absenceHandlingIssueCount: 0,
      repairAttemptCount: 0,
      repairOutcome: 'not_run',
    });
  });

  it('absence：只按结构化 review code 计数，不扫描答案文本', () => {
    const result = evaluateFinalAnswer([
      gate(),
      reviewed([{
        code: 'absence_handling',
        severity: 'material',
        analysis: '局部缺席被扩大',
      }]),
      finalized('fallback', 'partial'),
    ]);
    expect(result).toMatchObject({
      destination: 'fallback',
      coverage: 'partial',
      answerVerdict: 'partial',
      reviewIssueCategories: { absence_handling: 1 },
      blockingReviewIssueCount: 1,
      absenceHandlingIssueCount: 1,
      unsupportedSynthesisIssueCount: 0,
    });
  });

  it('repair failure：有 repair 触发但最终 salvage/fallback 时独立标记 failed', () => {
    const result = evaluateFinalAnswer([
      gate(),
      reviewed([{ code: 'fabricated_fact', severity: 'material', analysis: '无依据' }]),
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'review_blocking', repairCount: 0, issueCount: 1 },
      }),
      finalized('salvage', 'partial'),
    ]);
    expect(result).toMatchObject({
      destination: 'salvage',
      answerVerdict: 'partial',
      repairAttemptCount: 1,
      repairOutcome: 'failed',
      fabricationIssueCount: 1,
    });
  });
});

describe('agentV2TraceEvaluator — P0-1 语义 Review 链删除后的新口径', () => {
  it('新链路 finalize：没有 answer_review_io 记录时 review 系字段恒 unknown，citationIssueCount 只读 Gate', () => {
    const result = evaluateFinalAnswer([
      gate([], ['quote_orphan_filtered']),
      finalized('finalize', 'complete'),
    ]);
    expect(result).toMatchObject({
      destination: 'finalize',
      answerVerdict: 'pass',
      reviewAttemptCount: 'unknown',
      reviewIssueCount: 'unknown',
      blockingReviewIssueCount: 'unknown',
      advisoryReviewIssueCount: 'unknown',
      reviewIssueCategories: 'unknown',
      reviewDegraded: 'unknown',
      fabricationIssueCount: 'unknown',
      unsupportedSynthesisIssueCount: 'unknown',
      absenceHandlingIssueCount: 'unknown',
      citationIssueCount: 0,
      autoFixCounts: { quote_orphan_filtered: 1 },
      degradedPublishCount: 0,
    });
  });

  it('mechanical_fail 的 Gate issue 直接计入 citationIssueCount，不再依赖 review 是否存在', () => {
    const result = evaluateFinalAnswer([
      gate([{ code: 'quote_unverified' }, { code: 'no_citations' }]),
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'gate_mechanical_fail', repairCount: 0, issueCount: 2 },
      }),
      gate([], ['degraded_publish']),
      finalized('finalize', 'partial'),
    ]);
    expect(result).toMatchObject({
      destination: 'finalize',
      repairAttemptCount: 1,
      repairOutcome: 'degraded',
      citationIssueCount: 2, // quote_unverified、no_citations 均在 CITATION_ISSUE_CODES 内
      autoFixCounts: { degraded_publish: 1 },
      degradedPublishCount: 1,
    });
  });

  it('repair 成功修好（未走代码降级）：destination=finalize 且无 degraded_publish 时判 succeeded', () => {
    const result = evaluateFinalAnswer([
      gate([{ code: 'quote_missing' }]),
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'gate_mechanical_fail', repairCount: 0, issueCount: 1 },
      }),
      gate(),
      finalized('finalize', 'complete'),
    ]);
    expect(result).toMatchObject({
      repairAttemptCount: 1,
      repairOutcome: 'succeeded',
      degradedPublishCount: 0,
    });
  });

  it('destination=fallback，reason 前缀 degrade_no_citation_left：repairOutcome 仍判 failed（降级也没救回来）', () => {
    const result = evaluateFinalAnswer([
      gate([{ code: 'quote_unverified' }]),
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'gate_mechanical_fail', repairCount: 0, issueCount: 1 },
      }),
      finalized('fallback', 'partial'),
    ]);
    expect(result).toMatchObject({
      destination: 'fallback',
      repairAttemptCount: 1,
      repairOutcome: 'failed',
    });
  });

  it('没有 answer_gate_io 记录：citationIssueCount / autoFixCounts / degradedPublishCount 均 unknown（不当 0 计）', () => {
    const result = evaluateFinalAnswer([
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'gate_mechanical_fail', repairCount: 0, issueCount: 1 },
      }),
      finalized('no_evidence_blocked'),
    ]);
    expect(result).toMatchObject({
      citationIssueCount: 'unknown',
      autoFixCounts: 'unknown',
      degradedPublishCount: 'unknown',
    });
  });

  it('旧 trace 回放（含 answer_review_io / salvage）：优雅按历史口径计算，不因新字段崩溃', () => {
    const result = evaluateFinalAnswer([
      gate([{ code: 'citation_mismatch' }]),
      reviewed([{ code: 'citation_mismatch', severity: 'material', analysis: '引用错配' }]),
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'review_blocking', repairCount: 0, issueCount: 1 },
      }),
      finalized('salvage', 'partial'),
    ]);
    expect(result).toMatchObject({
      destination: 'salvage',
      reviewAttemptCount: 1,
      reviewIssueCategories: { citation_mismatch: 1 },
      // P0-1：citationIssueCount 现在只读 Gate 口径——citation_mismatch 是历史专属 review 码，
      // Gate 从不产出，故 Gate issues 里那条 citation_mismatch（历史脏数据形状）仍会被计入。
      citationIssueCount: 1,
      repairAttemptCount: 1,
      repairOutcome: 'failed',
    });
  });
});

describe('agentV2TraceEvaluator — 两份结论独立与旧 trace 降级', () => {
  it('research pass + answer fail：答案失败不覆盖 research terminal 结论', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: 'scope' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      submitTranscript(assessment(['supported'], 'sufficient_complete')),
      runtime('research_answer_pending', { coverage: 'complete' }),
      gate(),
      reviewed([{
        code: 'unsupported_synthesis',
        severity: 'material',
        analysis: '组合结论无支持',
      }]),
      trace('answer_repair_io', {
        answerRepairInfo: { trigger: 'review_blocking', repairCount: 0, issueCount: 1 },
      }),
      runtime('task_failed', {
        failure: { schemaVersion: 1, code: 'validation_failed', message: 'repair failed', retryable: true },
      }),
    ];
    const [result] = evaluateAgentV2TraceRecords(records);
    expect(result.research).toMatchObject({ terminal: 'model_submit', processVerdict: 'pass' });
    expect(result.finalAnswer).toMatchObject({
      destination: 'failed',
      answerVerdict: 'fail',
      repairOutcome: 'failed',
      unsupportedSynthesisIssueCount: 1,
    });
  });

  it('旧 trace 缺少结构化字段：安全输出 unknown，不把 final 正文当评测依据', () => {
    const old = trace('final', { content: '旧版最终文本', conversationId: undefined, taskId: undefined, runId: undefined });
    const [result] = evaluateAgentV2TraceRecords([old]);
    expect(result.identity).toEqual({ conversationId: 'unknown', taskId: 'unknown', runId: 'unknown' });
    expect(result.research).toMatchObject({
      terminal: 'unknown',
      closureReason: 'unknown',
      turnCount: 'unknown',
      searchCount: 'unknown',
      requiredDimensionCoverage: 'unknown',
      processVerdict: 'unknown',
    });
    expect(result.finalAnswer).toMatchObject({
      destination: 'unknown',
      coverage: 'unknown',
      reviewIssueCount: 'unknown',
      citationIssueCount: 'unknown',
      fabricationIssueCount: 'unknown',
    });
  });

  it('按 conversation/task/run 精确分组，不串联不同 run 的结果', () => {
    const first = finalized('finalize', 'complete');
    const second = {
      ...finalized('fallback', 'partial'),
      runId: 'run-2',
    };
    const results = evaluateAgentV2TraceRecords([first, second]);
    expect(results).toHaveLength(2);
    expect(results.map(result => [result.identity.runId, result.finalAnswer.destination])).toEqual([
      ['run-1', 'finalize'],
      ['run-2', 'fallback'],
    ]);
  });
});

// ── Trace v2 与 metricVersion（方案 §3.10）────────────────────────────────────

function phaseStarted(phase: string, fields: Record<string, unknown> = {}): TraceRecord {
  return runtime('research_agent_phase_started', { traceSchemaVersion: 2, phase, ...fields });
}

describe('agentV2TraceEvaluator — metricVersion 分版本归约', () => {
  const v1Records = [
    runtime('research_loop_started', { scopeSummary: 'scope' }),
    runtime('research_turn_started', { turnIndex: 0 }),
    runtime('research_turn_started', { turnIndex: 1 }),
    submitTranscript(assessment(['supported'], 'sufficient_complete')),
    runtime('research_answer_pending', { coverage: 'complete' }),
  ];

  const v2Records = [
    runtime('research_loop_started', { scopeSummary: 'scope' }),
    phaseStarted('precheck'),
    phaseStarted('acquiring', { acquisitionIndex: 0 }),
    runtime('research_turn_started', { turnIndex: 0 }),
    phaseStarted('precheck', { evidenceRevisionId: 'rev_a' }),
    phaseStarted('assessing', { evidenceRevisionId: 'rev_a' }),
    trace('sufficiency_gate_io', { phase: 'research', sufficiencyGateRevisionId: 'rev_a' }),
    phaseStarted('acquiring', { acquisitionIndex: 1, evidenceRevisionId: 'rev_a' }),
    runtime('research_turn_started', { turnIndex: 1 }),
    phaseStarted('packaging', { evidenceRevisionId: 'rev_b' }),
    submitTranscript(assessment(['supported'], 'sufficient_complete')),
    runtime('research_answer_pending', { coverage: 'complete' }),
  ];

  it('无相位事件的历史 trace 判 v1：取证/revision 口径 unknown，turn 口径不受影响', () => {
    expect(evaluateResearchTerminal(v1Records)).toMatchObject({
      metricVersion: 'v1',
      turnCount: 2,
      acquisitionCount: 'unknown',
      assessmentCount: 0,
      revisionCount: 'unknown',
    });
  });

  it('相位事件判 v2：四个口径分开统计，acquisition 不等于 turn', () => {
    expect(evaluateResearchTerminal(v2Records)).toMatchObject({
      metricVersion: 'v2',
      turnCount: 2,
      acquisitionCount: 2,
      assessmentCount: 1,
      revisionCount: 2,
    });
  });

  it('traceSchemaVersion 缺失的相位事件不算 v2（不猜历史事件的语义）', () => {
    const records = [
      ...v1Records,
      runtime('research_agent_phase_started', { phase: 'precheck' }),
    ];
    expect(evaluateResearchTerminal(records)).toMatchObject({
      metricVersion: 'v1',
      acquisitionCount: 'unknown',
    });
  });

  it('summarizeResearchMetricsByVersion 按版本分组，不把两版指标拼成一条趋势', () => {
    const v2Run = v2Records.map(record => ({ ...record, runId: 'run-2' }));
    const summaries = summarizeResearchMetricsByVersion(
      evaluateAgentV2TraceRecords([...v1Records, ...v2Run]),
    );
    expect(summaries.map(summary => summary.metricVersion)).toEqual(['v1', 'v2']);
    expect(summaries[0]).toMatchObject({
      runCount: 1,
      turn: { total: 2, samples: 1 },
      // v1 拿不到取证口径：既不进 total 也不进 samples，不被当成 0 拉低均值
      acquisition: { total: 0, samples: 0 },
      revision: { total: 0, samples: 0 },
    });
    expect(summaries[1]).toMatchObject({
      runCount: 1,
      turn: { total: 2, samples: 1 },
      acquisition: { total: 2, samples: 1 },
      assessment: { total: 1, samples: 1 },
      revision: { total: 2, samples: 1 },
    });
  });

  it('历史 research_turn_started 的 turn 口径零变化：v2 记录里同样只按它算轮次', () => {
    const withoutPhases = v2Records.filter(record =>
      (record.runtimeEvent as { type?: string } | undefined)?.type !== 'research_agent_phase_started');
    expect(evaluateResearchTerminal(withoutPhases).turnCount)
      .toBe(evaluateResearchTerminal(v2Records).turnCount);
  });
});
