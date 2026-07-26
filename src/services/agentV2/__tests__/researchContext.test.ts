/**
 * researchContext.test.ts — 研究上下文纯函数组装（BEV-362 §5）
 */
import { describe, it, expect } from 'vitest';
import {
  buildResearchBaseContext,
  buildPlannerContext,
  buildSupervisorContext,
} from '../context';
import { frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  type ProbeDecision,
  type ResearchPlan,
  type ResearchState,
} from '../protocol';

const investigate: Extract<ProbeDecision, { kind: 'investigate' }> = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  kind: 'investigate',
  resolvedQuestion: 'why X?',
  resolvedScope: {
    status: 'resolved',
    confidence: 'high',
    targets: [{ type: 'current_book', ref: 'book-1', label: '书1' }],
  },
  sourceConstraint: { mode: 'book_only' },
};

describe('buildResearchBaseContext', () => {
  it('任务边界来自 investigate 决策，answerRequirements 来自冻结任务', () => {
    const task = frozenTask();
    task.contract.answerRequirements = [{ type: 'depth', value: 'deep' }];
    const base = buildResearchBaseContext({ task, decision: investigate });
    expect(base.task.resolvedQuestion).toBe('why X?');
    expect(base.task.resolvedScope).toEqual([{ type: 'current_book', ref: 'book-1', label: '书1' }]);
    expect(base.task.sourceConstraint).toEqual({ mode: 'book_only' });
    expect(base.task.answerRequirements).toEqual([{ type: 'depth', value: 'deep' }]);
  });

  it('resources/tools/budget 默认空（真实值由 BEV-363 注入）', () => {
    const base = buildResearchBaseContext({ task: frozenTask(), decision: investigate });
    expect(base.resources).toEqual([]);
    expect(base.tools).toEqual([]);
    expect(base.budget).toEqual({ searchCalls: 0, readCalls: 0, timeMs: 0 });
  });

  it('scope 为 none 时 resolvedScope 为空数组，但 scopeStatus 保留语义', () => {
    const noneScope = { ...investigate, resolvedScope: { status: 'none' } as const };
    const base = buildResearchBaseContext({ task: frozenTask(), decision: noneScope });
    expect(base.task.resolvedScope).toEqual([]);
    expect(base.task.scopeStatus).toBe('none');
  });

  it('保留 scope 置信度：低置信推测不得被当成权威范围', () => {
    const lowConfidence = {
      ...investigate,
      resolvedScope: {
        status: 'resolved' as const, confidence: 'low' as const,
        targets: [{ type: 'current_book' as const, ref: 'book-1', label: '书1' }],
      },
    };
    const base = buildResearchBaseContext({ task: frozenTask(), decision: lowConfidence });
    expect(base.task.scopeConfidence).toBe('low');
    expect(base.task.scopeStatus).toBe('resolved');
  });

  it('「全域检索」与「已限定但范围为空」可区分', () => {
    const none = buildResearchBaseContext({
      task: frozenTask(), decision: { ...investigate, resolvedScope: { status: 'none' } as const },
    });
    const resolvedEmpty = buildResearchBaseContext({
      task: frozenTask(),
      decision: {
        ...investigate,
        resolvedScope: { status: 'resolved' as const, confidence: 'high' as const, targets: [] },
      },
    });
    expect(none.task.resolvedScope).toEqual(resolvedEmpty.task.resolvedScope); // 都是 []
    expect(none.task.scopeStatus).not.toBe(resolvedEmpty.task.scopeStatus);    // 但语义可分
  });

  it('buildPlannerContext === 共享基础', () => {
    const task = frozenTask();
    expect(buildPlannerContext({ task, decision: investigate }))
      .toEqual(buildResearchBaseContext({ task, decision: investigate }));
  });
});

describe('buildSupervisorContext', () => {
  const plan: ResearchPlan = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: 'rs-1',
    planType: 'single',
    reasonCodes: ['single_question'],
    questions: [{
      questionId: 'q1', question: 'q1?', dependsOn: [], targetRefs: [], requiredSources: ['book'],
    }],
    initialActions: [{ actionId: 'a1', questionId: 'q1', source: 'book', query: 'q1?' }],
  };
  const state: ResearchState = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: 'rs-1',
    status: 'active',
    questions: [
      { questionId: 'q1', status: 'in_progress', evidenceIds: ['e1'],
        attemptHistory: [{ direction: 'search A', outcome: 'empty' }] },
    ],
  };

  it('attemptHistory 取自本批问题的研究状态', () => {
    const base = buildResearchBaseContext({ task: frozenTask(), decision: investigate });
    const sup = buildSupervisorContext({
      base, plan, researchState: state, currentQuestionIds: ['q1'], batch: [],
      relevantEvidence: [], remainingBudget: { searchCalls: 3, readCalls: 3, timeMs: 1000 },
    });
    expect(sup.attemptHistory).toEqual([{ direction: 'search A', outcome: 'empty' }]);
    expect(sup.currentQuestionIds).toEqual(['q1']);
    expect(sup.base).toBe(base);
  });

  it('未知问题 → attemptHistory 空', () => {
    const base = buildResearchBaseContext({ task: frozenTask(), decision: investigate });
    const sup = buildSupervisorContext({
      base, plan, researchState: state, currentQuestionIds: ['nope'], batch: [],
      relevantEvidence: [], remainingBudget: { searchCalls: 0, readCalls: 0, timeMs: 0 },
    });
    expect(sup.attemptHistory).toEqual([]);
  });
});
