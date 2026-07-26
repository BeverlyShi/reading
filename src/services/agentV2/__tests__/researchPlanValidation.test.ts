/**
 * researchPlanValidation.test.ts — 研究计划真值校验（BEV-363 P0）
 *
 * 每条规则一正一反：合法计划直通，越界计划必须抛 ProtocolValidationError
 * （由 PlannerService 兜成一次修复重试，绝不静默裁剪）。
 */
import { describe, it, expect } from 'vitest';
import {
  readyQuestionIds,
  validateResearchPlan,
  validateResearchPlanPatch,
  type PlanValidationContext,
} from '../research/planValidation';
import { MAX_RESEARCH_QUESTIONS } from '../research/limits';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, bookRef } from '../protocol';

const BOOK_A = bookRef('book-a');
const BOOK_B = bookRef('book-b');

const ctx: PlanValidationContext = {
  researchSessionId: 'task-1:research:0',
  allowedRefs: new Set([BOOK_A, BOOK_B]),
  scopeStatus: 'resolved',
  allowedSources: ['book', 'web'],
};

function question(id: string, over: Record<string, unknown> = {}) {
  return {
    questionId: id,
    question: `问题 ${id}`,
    dependsOn: [],
    targetRefs: [BOOK_A],
    requiredSources: ['book'],
    ...over,
  };
}

function action(id: string, questionId: string, over: Record<string, unknown> = {}) {
  return { actionId: id, questionId, source: 'book', query: `查询 ${id}`, ...over };
}

function plan(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: 'whatever-the-model-says',
    planType: 'single',
    reasonCodes: ['scope_is_single_book'],
    questions: [question('q1')],
    initialActions: [action('a1', 'q1')],
    ...over,
  };
}

function rejects(raw: unknown, detail: string) {
  expect(() => validateResearchPlan(raw, ctx)).toThrow(ProtocolValidationError);
  expect(() => validateResearchPlan(raw, ctx)).toThrow(detail);
}

describe('validateResearchPlan', () => {
  it('接受合法的 single 计划，并用代码持有的 researchSessionId 覆盖模型输出', () => {
    const result = validateResearchPlan(plan(), ctx);
    expect(result.researchSessionId).toBe('task-1:research:0');
    expect(result.questions).toHaveLength(1);
    expect(result.initialActions[0].query).toBe('查询 a1');
  });

  it('接受合法的 decomposed 计划：dependsOn 向前指，首批动作只打 Ready Set', () => {
    const result = validateResearchPlan(plan({
      planType: 'decomposed',
      questions: [question('q1'), question('q2', { dependsOn: ['q1'] })],
      initialActions: [action('a1', 'q1')],
    }), ctx);
    expect(result.questions.map(q => q.questionId)).toEqual(['q1', 'q2']);
    expect([...readyQuestionIds(result.questions)]).toEqual(['q1']);
  });

  it('拒绝超过上限的问题数', () => {
    const questions = Array.from({ length: MAX_RESEARCH_QUESTIONS + 1 }, (_, i) => question(`q${i}`));
    rejects(plan({ planType: 'decomposed', questions, initialActions: [action('a1', 'q0')] }), 'too many questions');
  });

  it('拒绝与 planType 不自洽的问题数', () => {
    rejects(
      plan({ questions: [question('q1'), question('q2')], initialActions: [action('a1', 'q1')] }),
      'exactly one question',
    );
    rejects(plan({ planType: 'decomposed' }), 'at least two questions');
  });

  it('拒绝重复的 questionId', () => {
    rejects(
      plan({ planType: 'decomposed', questions: [question('q1'), question('q1')] }),
      'duplicate questionId q1',
    );
  });

  it('拒绝指向后序问题的 dependsOn（据此天然排除环）', () => {
    rejects(
      plan({
        planType: 'decomposed',
        questions: [question('q1', { dependsOn: ['q2'] }), question('q2')],
        initialActions: [action('a1', 'q2')],
      }),
      'depends on unknown or later questions',
    );
  });

  it('拒绝范围外的 targetRefs', () => {
    rejects(plan({ questions: [question('q1', { targetRefs: [bookRef('book-x')] })] }), 'outside the resolved scope');
  });

  it('未限定范围时不允许出现 targetRefs', () => {
    const noScope: PlanValidationContext = { ...ctx, scopeStatus: 'none', allowedRefs: new Set() };
    expect(() => validateResearchPlan(plan(), noScope)).toThrow('not allowed when scope is unrestricted');
    expect(validateResearchPlan(
      plan({ questions: [question('q1', { targetRefs: [] })] }),
      noScope,
    ).questions[0].targetRefs).toEqual([]);
  });

  it('拒绝不可用的来源', () => {
    const bookOnly: PlanValidationContext = { ...ctx, allowedSources: ['book'] };
    expect(() => validateResearchPlan(
      plan({ questions: [question('q1', { requiredSources: ['web'] })] }),
      bookOnly,
    )).toThrow('requires unavailable sources: web');
  });

  it('拒绝打在依赖未满足问题上的首批动作', () => {
    rejects(
      plan({
        planType: 'decomposed',
        questions: [question('q1'), question('q2', { dependsOn: ['q1'] })],
        initialActions: [action('a1', 'q2')],
      }),
      'dependencies are unmet',
    );
  });

  it('拒绝与问题 requiredSources 不符的动作来源', () => {
    rejects(plan({ initialActions: [action('a1', 'q1', { source: 'web' })] }), 'did not require');
  });

  it('拒绝同一问题下的重复 query（大小写与空白折叠后比较）', () => {
    rejects(
      plan({ initialActions: [action('a1', 'q1', { query: '规模 效应' }), action('a2', 'q1', { query: '规模  效应' })] }),
      'duplicate query',
    );
  });

  it('拒绝空 query 与空 initialActions', () => {
    rejects(plan({ initialActions: [action('a1', 'q1', { query: '   ' })] }), 'query must be a non-empty string');
    rejects(plan({ initialActions: [] }), 'initialActions must not be empty');
  });

  it('schemaVersion 由代码持有，模型输出的版本一律不采信', () => {
    expect(validateResearchPlan(plan({ schemaVersion: 999 }), ctx).schemaVersion)
      .toBe(AGENT_V2_SCHEMA_VERSION);
  });
});

describe('validateResearchPlanPatch', () => {
  const existing = validateResearchPlan(plan(), ctx).questions;

  it('接受依赖既有问题的新增问题', () => {
    const patch = validateResearchPlanPatch({ addQuestions: [question('q2', { dependsOn: ['q1'] })] }, ctx, existing);
    expect(patch.addQuestions[0].dependsOn).toEqual(['q1']);
  });

  it('拒绝与既有问题冲突的 questionId', () => {
    expect(() => validateResearchPlanPatch({ addQuestions: [question('q1')] }, ctx, existing))
      .toThrow('duplicate questionId q1');
  });

  it('拒绝把总问题数推过上限的增量', () => {
    const addQuestions = Array.from({ length: MAX_RESEARCH_QUESTIONS }, (_, i) => question(`n${i}`));
    expect(() => validateResearchPlanPatch({ addQuestions }, ctx, existing))
      .toThrow(`exceed ${MAX_RESEARCH_QUESTIONS} questions`);
  });
});
