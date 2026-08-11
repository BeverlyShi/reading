/**
 * agentV2TraceEvaluator.test.ts — 硬切阶段 4 随评测器一起重写。
 *
 * 旧版断言的口径（assessmentCount / acquisitionCount / revisionCount / review 系 /
 * repairOutcome / autoFixCounts）全部建立在 Gate/Compose 管线的专属 trace 上，那些 kind
 * 已随管线拆除。本版只断言 agent 循环真实产出的事实：轮数、检索次数、收口方式、交付结论。
 */
import { describe, expect, it } from 'vitest';
import type { TraceRecord } from '../../aiChatTraceSink';
import {
  evaluateAgentV2TraceRecords,
  evaluateFinalAnswer,
  evaluateResearchTerminal,
  summarizeResearchMetrics,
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

function finalized(destination: string, coverage?: string): TraceRecord {
  return trace('answer_finalize', {
    phase: 'answer',
    answerFinalizeInfo: { destination, ...(coverage ? { coverage } : {}) },
  });
}

/** 一轮 agent 循环的 assistant 记录（沿用 research_transcript 的壳） */
function agentTurn(turnIndex: number, tools: string[]): TraceRecord {
  return trace('research_transcript', {
    phase: 'research',
    transcriptTurnIndex: turnIndex,
    transcriptOrdinal: 0,
    transcriptEntry: {
      kind: 'assistant',
      turnIndex,
      ordinal: 0,
      toolCalls: tools.map((tool, index) => ({
        toolUseId: `agent_${turnIndex}_${index}`,
        tool,
        input: {},
      })),
    },
  });
}

describe('agentV2TraceEvaluator — ResearchTerminalEvaluation', () => {
  it('模型自主收口：轮数取 research_turn_started 最大值 +1，检索次数取工具事件', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: '《活着》' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      runtime('research_tool_started', { tool: 'search_book', summary: 'q1' }),
      runtime('research_turn_started', { turnIndex: 1 }),
      runtime('research_tool_started', { tool: 'search_web', summary: 'q2' }),
      runtime('research_tool_started', { tool: 'fetch_url', summary: 'https://example.com' }),
      finalized('finalize', 'complete'),
      runtime('task_completed', { terminalKind: 'completed' }),
    ];

    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'model_submit',
      closureReason: 'unknown',
      turnCount: 2,
      // fetch_url 不算检索
      searchCount: 2,
      processVerdict: 'pass',
    });
  });

  it('护栏收口：terminal=forced，closureReason 由护栏 kind 归一', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: '《活着》' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      runtime('research_forced_closure', { reason: 'budget_exhausted', turnIndex: 0 }),
      finalized('finalize', 'partial'),
    ];

    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'forced',
      closureReason: 'search_budget',
      processVerdict: 'partial',
    });
  });

  it('受阻：有研究痕迹的 task_blocked 记在研究头上', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: '《活着》' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      runtime('task_blocked', { terminalKind: 'blocked', blocked: { reasonCode: 'research_failed' } }),
    ];

    expect(evaluateResearchTerminal(records)).toMatchObject({
      terminal: 'blocked',
      processVerdict: 'fail',
    });
  });

  it('没有任何研究痕迹时不猜：全部 unknown', () => {
    expect(evaluateResearchTerminal([runtime('task_blocked', { terminalKind: 'blocked' })]))
      .toMatchObject({ terminal: 'unknown', turnCount: 'unknown', searchCount: 'unknown' });
  });

  it('只有 research_transcript（无 runtime 事件）时按 transcript 口径回落', () => {
    const records = [agentTurn(0, ['search_book']), agentTurn(1, ['search_web', 'fetch_url']), finalized('finalize', 'complete')];

    expect(evaluateResearchTerminal(records)).toMatchObject({
      turnCount: 2,
      searchCount: 2,
    });
  });
});

describe('agentV2TraceEvaluator — FinalAnswerEvaluation', () => {
  it('finalize + complete → pass', () => {
    expect(evaluateFinalAnswer([finalized('finalize', 'complete')]))
      .toMatchObject({ destination: 'finalize', coverage: 'complete', answerVerdict: 'pass' });
  });

  it('finalize + partial → partial', () => {
    expect(evaluateFinalAnswer([finalized('finalize', 'partial')]))
      .toMatchObject({ destination: 'finalize', coverage: 'partial', answerVerdict: 'partial' });
  });

  it('历史 trace 的 fallback 归宿仍可解析', () => {
    expect(evaluateFinalAnswer([finalized('fallback', 'partial')]))
      .toMatchObject({ destination: 'fallback', answerVerdict: 'partial' });
  });

  it('研究已开始但 task_failed 且无 answer_finalize → failed', () => {
    const records = [
      runtime('research_loop_started', { scopeSummary: '《活着》' }),
      runtime('task_failed', { failure: { code: 'phase_failed', message: 'boom' } }),
    ];

    expect(evaluateFinalAnswer(records)).toMatchObject({ destination: 'failed', answerVerdict: 'fail' });
  });

  it('什么都没有时不猜：unknown', () => {
    expect(evaluateFinalAnswer([])).toMatchObject({ destination: 'unknown', answerVerdict: 'unknown' });
  });
});

describe('agentV2TraceEvaluator — 分组与归约', () => {
  it('按 conversation/task/run 分组，unknown 不进 samples', () => {
    const groupA = [
      runtime('research_loop_started', { scopeSummary: 's' }),
      runtime('research_turn_started', { turnIndex: 0 }),
      runtime('research_tool_started', { tool: 'search_book', summary: 'q' }),
      finalized('finalize', 'complete'),
    ];
    const groupB: TraceRecord[] = [
      { ...finalized('finalize', 'partial'), taskId: 'task-2', runId: 'run-2' },
    ];

    const evaluations = evaluateAgentV2TraceRecords([...groupA, ...groupB]);
    expect(evaluations).toHaveLength(2);

    const summary = summarizeResearchMetrics(evaluations);
    expect(summary.runCount).toBe(2);
    expect(summary.turn).toEqual({ total: 1, samples: 1 });
    expect(summary.search).toEqual({ total: 1, samples: 1 });
  });
});
