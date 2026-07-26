/**
 * researchDecisionValidation.test.ts — Supervisor 决策真值校验（BEV-363 P0）
 */
import { describe, it, expect } from 'vitest';
import {
  validateSupervisorDecision,
  type SupervisorValidationContext,
} from '../research/decisionValidation';
import type { PlanValidationContext } from '../research/planValidation';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, bookRef, type ResearchPlanQuestion } from '../protocol';

const BOOK_A = bookRef('book-a');

const planCtx: PlanValidationContext = {
  researchSessionId: 'task-1:research:0',
  allowedRefs: new Set([BOOK_A]),
  scopeStatus: 'resolved',
  allowedSources: ['book', 'web'],
};

const questions: ResearchPlanQuestion[] = [
  { questionId: 'q1', question: '问题一', dependsOn: [], targetRefs: [BOOK_A], requiredSources: ['book'] },
  { questionId: 'q2', question: '问题二', dependsOn: ['q1'], targetRefs: [BOOK_A], requiredSources: ['book'] },
];

const ctx: SupervisorValidationContext = {
  plan: planCtx,
  questions,
  batchQuestionIds: ['q1'],
  resolvedQuestionIds: new Set(),
  blockedQuestionIds: new Set(),
  knownResultRefs: new Set(['r-1', 'r-2']),
  citableResultRefs: new Set(['r-1']),
};

function decision(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'continue',
    questionEvaluations: [{ questionId: 'q1', status: 'in_progress', outcome: 'useful' }],
    evidenceRegistrations: [],
    nextActions: [{ actionId: 'a1', questionId: 'q1', source: 'book', query: '再搜一次' }],
    ...over,
  };
}

function rejects(raw: unknown, detail: string, override: Partial<SupervisorValidationContext> = {}) {
  const merged = { ...ctx, ...override };
  expect(() => validateSupervisorDecision(raw, merged)).toThrow(ProtocolValidationError);
  expect(() => validateSupervisorDecision(raw, merged)).toThrow(detail);
}

describe('validateSupervisorDecision', () => {
  it('接受继续检索的决策', () => {
    const { decision: result, questions: after } = validateSupervisorDecision(decision(), ctx);
    expect(result.kind).toBe('continue');
    expect(result.nextActions).toHaveLength(1);
    expect(after).toBe(questions);
  });

  it('q1 收口后，依赖它的 q2 才进入 Ready Set', () => {
    rejects(
      decision({ nextActions: [{ actionId: 'a1', questionId: 'q2', source: 'book', query: '搜 q2' }] }),
      'dependencies are unmet',
    );
    const { decision: result } = validateSupervisorDecision(decision({
      questionEvaluations: [{ questionId: 'q1', status: 'resolved', outcome: 'useful', findingSummary: '有结论' }],
      nextActions: [{ actionId: 'a1', questionId: 'q2', source: 'book', query: '搜 q2' }],
    }), ctx);
    expect(result.nextActions[0].questionId).toBe('q2');
  });

  it('登记证据只能引用真实且可引用的结果', () => {
    const { decision: result } = validateSupervisorDecision(decision({
      evidenceRegistrations: [{ questionId: 'q1', resultRef: 'r-1', claim: '论断', relation: 'supports' }],
    }), ctx);
    expect(result.evidenceRegistrations[0].resultRef).toBe('r-1');

    rejects(
      decision({ evidenceRegistrations: [{ questionId: 'q1', resultRef: 'r-9', claim: '论断', relation: 'supports' }] }),
      'unknown resultRef r-9',
    );
    // r-2 是缺 CFI 的 chunk：可供判断，但登记成证据会在写库时才被协议层拦下
    rejects(
      decision({ evidenceRegistrations: [{ questionId: 'q1', resultRef: 'r-2', claim: '论断', relation: 'supports' }] }),
      'not citable',
    );
  });

  it('拒绝落在未知问题上的评估与证据', () => {
    rejects(decision({ questionEvaluations: [{ questionId: 'q9', status: 'resolved', outcome: 'useful' }] }), 'unknown question q9');
    rejects(
      decision({ evidenceRegistrations: [{ questionId: 'q9', resultRef: 'r-1', claim: 'c', relation: 'supports' }] }),
      'unknown question q9',
    );
  });

  it('拒绝漏评本批中的问题——漏评会让主循环替模型猜一个 outcome 写进历史', () => {
    rejects(
      decision({ questionEvaluations: [] }),
      'missing evaluation for questions in this batch: q1',
      { batchQuestionIds: ['q1'] },
    );
    rejects(
      decision({
        questionEvaluations: [{ questionId: 'q1', status: 'resolved', outcome: 'useful', findingSummary: 'x' }],
        nextActions: [{ actionId: 'a1', questionId: 'q2', source: 'book', query: '搜 q2' }],
      }),
      'missing evaluation for questions in this batch: q2',
      { batchQuestionIds: ['q1', 'q2'] },
    );
  });

  it('拒绝重复评估同一问题', () => {
    rejects(
      decision({
        questionEvaluations: [
          { questionId: 'q1', status: 'in_progress', outcome: 'useful' },
          { questionId: 'q1', status: 'resolved', outcome: 'empty' },
        ],
      }),
      'duplicate evaluation for question q1',
    );
  });

  it('接受追加问题的 planPatch，并把新问题纳入 Ready Set 判定', () => {
    const { decision: result, questions: after } = validateSupervisorDecision(decision({
      planPatch: {
        addQuestions: [{
          questionId: 'q3', question: '追加问题', dependsOn: [], targetRefs: [BOOK_A], requiredSources: ['book'],
        }],
      },
      nextActions: [{ actionId: 'a1', questionId: 'q3', source: 'book', query: '搜 q3' }],
    }), ctx);
    expect(result.planPatch?.addQuestions).toHaveLength(1);
    expect(after.map(q => q.questionId)).toEqual(['q1', 'q2', 'q3']);
  });

  it('continue 必须给出动作，其余出口不得再排动作', () => {
    rejects(decision({ nextActions: [] }), 'continue requires at least one next action');
    rejects(decision({ kind: 'complete' }), 'complete must not schedule further actions');
  });

  it('blocked 必须给出模型能判断的原因码与说明', () => {
    rejects(decision({ kind: 'blocked', nextActions: [] }), 'blocked requires blockedReason');
    // budget_exhausted 由代码判定，不接受模型自述
    rejects(
      decision({ kind: 'blocked', nextActions: [], blockedReason: 'budget_exhausted', message: '没预算了' }),
      'blocked requires blockedReason',
    );
    const { decision: result } = validateSupervisorDecision(decision({
      kind: 'blocked', nextActions: [], blockedReason: 'required_material_missing', message: '书里没有相关章节',
    }), ctx);
    expect(result.blockedReason).toBe('required_material_missing');
  });

  it('needs_clarification 必须带上要问用户的问题', () => {
    rejects(decision({ kind: 'needs_clarification', nextActions: [] }), 'requires the question to ask the user');
    const { decision: result } = validateSupervisorDecision(decision({
      kind: 'needs_clarification', nextActions: [], message: '你指的是第几版？',
    }), ctx);
    expect(result.message).toBe('你指的是第几版？');
  });

  it('拒绝非法 kind；schemaVersion 由代码持有，模型输出的版本不采信', () => {
    rejects(decision({ kind: 'retry' }), 'invalid kind');
    expect(validateSupervisorDecision(decision({ schemaVersion: 999 }), ctx).decision.schemaVersion)
      .toBe(AGENT_V2_SCHEMA_VERSION);
  });
});
