/**
 * answerCodeValidation.test.ts — 确定性代码校验（BEV-364 P0）
 *
 * 覆盖：干净草稿零 issue；sourceConstraint（no_retrieval / book_only）越界；
 * 未知别名；冲突证据只引用一侧。
 */
import { describe, expect, it } from 'vitest';
import { validateAnswerDraftAgainstCode } from '../answer/codeValidation';
import { AGENT_V2_SCHEMA_VERSION, type AnswerDraft, type Evidence, type ResearchOutput } from '../protocol';

function webEvidence(id: string): Evidence {
  return {
    id,
    questionId: 'q1',
    sourceType: 'web',
    claim: 'claim',
    relation: 'supports',
    url: `https://example.com/${id}`,
    title: 'title',
    accessedAt: '2026-07-24T00:00:00.000Z',
  };
}

function bookEvidence(id: string): Evidence {
  return {
    id,
    questionId: 'q1',
    sourceType: 'book',
    claim: 'claim',
    relation: 'supports',
    bookRef: 'book:b-1',
    bookTitle: '活着',
    quote: 'quote',
    locator: { cfiStart: 'epubcfi(/6/4!/4/2)' },
  };
}

function draft(body: string): AnswerDraft {
  return { schemaVersion: AGENT_V2_SCHEMA_VERSION, body };
}

function baseOutput(overrides: Partial<ResearchOutput> = {}): ResearchOutput {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    task: {
      resolvedQuestion: 'q',
      resolvedScope: [],
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
    },
    findings: [],
    evidenceLedger: [],
    coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
    ...overrides,
  };
}

describe('validateAnswerDraftAgainstCode', () => {
  it('干净草稿（引用存在的别名，无约束越界）零 issue', () => {
    const e1 = bookEvidence('ev:q1:res:book:c1');
    const output = baseOutput({ evidenceLedger: [e1] });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_1]]。'), output);
    expect(issues).toEqual([]);
  });

  it('引用了别名表之外的别名 → misused_evidence', () => {
    const output = baseOutput({ evidenceLedger: [bookEvidence('ev:q1:res:book:c1')] });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_99]]。'), output);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'misused_evidence', message: expect.stringContaining('ev_99') }),
    ]);
  });

  it('残缺标记（未闭合）→ misused_evidence', () => {
    const output = baseOutput({ evidenceLedger: [bookEvidence('ev:q1:res:book:c1')] });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_1 还没写完'), output);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'misused_evidence', message: expect.stringContaining('未正确闭合') }),
    ]);
  });

  it('空标记 [[cite:]] → misused_evidence', () => {
    const output = baseOutput({ evidenceLedger: [bookEvidence('ev:q1:res:book:c1')] });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:]]。'), output);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'misused_evidence', message: expect.stringContaining('空引用标记') }),
    ]);
  });

  it('sourceConstraint=no_retrieval 时引用任何证据都违规', () => {
    const e1 = bookEvidence('ev:q1:res:book:c1');
    const output = baseOutput({
      evidenceLedger: [e1],
      task: {
        resolvedQuestion: 'q',
        resolvedScope: [],
        sourceConstraint: { mode: 'no_retrieval' },
        answerRequirements: [],
      },
    });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_1]]。'), output);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'requirement_violation', evidenceIds: [e1.id] }),
    ]);
  });

  it('sourceConstraint=book_only 时引用网页证据违规，书籍证据不受影响', () => {
    const book = bookEvidence('ev:q1:res:book:c1');
    const web = webEvidence('ev:q1:res:web:x');
    const output = baseOutput({
      evidenceLedger: [book, web],
      task: {
        resolvedQuestion: 'q',
        resolvedScope: [],
        sourceConstraint: { mode: 'book_only' },
        answerRequirements: [],
      },
    });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_1,ev_2]]。'), output);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'requirement_violation', evidenceIds: [web.id] }),
    ]);
  });

  it('冲突双方证据只引用一侧 → overstated_coverage', () => {
    const support = bookEvidence('ev:q1:res:book:support');
    const contradict = bookEvidence('ev:q1:res:book:contradict');
    const output = baseOutput({
      evidenceLedger: [support, contradict],
      coverage: {
        status: 'partial',
        unresolvedQuestionIds: [],
        gaps: [],
        limitations: [],
        conflicts: [{ description: '证据互相矛盾', evidenceIds: [support.id, contradict.id] }],
      },
    });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_1]]。'), output);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'overstated_coverage', evidenceIds: [support.id] }),
    ]);
  });

  it('冲突双方证据都被引用时不触发 overstated_coverage', () => {
    const support = bookEvidence('ev:q1:res:book:support');
    const contradict = bookEvidence('ev:q1:res:book:contradict');
    const output = baseOutput({
      evidenceLedger: [support, contradict],
      coverage: {
        status: 'partial',
        unresolvedQuestionIds: [],
        gaps: [],
        limitations: [],
        conflicts: [{ description: '证据互相矛盾', evidenceIds: [support.id, contradict.id] }],
      },
    });
    const issues = validateAnswerDraftAgainstCode(draft('结论 [[cite:ev_1,ev_2]]，存在分歧。'), output);
    expect(issues).toEqual([]);
  });
});
