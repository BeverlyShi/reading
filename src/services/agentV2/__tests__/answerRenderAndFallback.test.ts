/**
 * answerRenderAndFallback.test.ts — finalize 渲染与兜底摘要（BEV-364 P4）
 *
 * 覆盖：书/网页引用渲染、别名→编号引用、partial 追加证据边界区块、complete 不追加、
 * fallback 有/无可展示 finding 两态、fallback 恒 coverage='partial'。
 */
import { describe, expect, it } from 'vitest';
import { renderFinalAnswer } from '../answer/renderAnswer';
import { buildFallbackSummary } from '../answer/fallbackSummary';
import { FALLBACK_SUMMARY_MAX_FINDINGS } from '../answer/limits';
import { AGENT_V2_SCHEMA_VERSION, type AnswerDraft, type Evidence, type ResearchOutput } from '../protocol';

function bookEvidence(id: string, questionId = 'q1'): Evidence {
  return {
    id,
    questionId,
    sourceType: 'book',
    claim: 'claim',
    relation: 'supports',
    bookRef: 'book:b-1',
    bookTitle: '活着',
    chapterTitle: '第一章',
    quote: '原文引用内容',
    locator: { cfiStart: 'epubcfi(/6/4!/4/2)', cfiEnd: 'epubcfi(/6/4!/4/4)' },
  };
}

function webEvidence(id: string, questionId = 'q2'): Evidence {
  return {
    id,
    questionId,
    sourceType: 'web',
    claim: 'claim',
    relation: 'supports',
    url: 'https://example.com/a',
    title: '网页标题',
    publisher: '示例出版社',
    accessedAt: '2026-07-24T00:00:00.000Z',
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

describe('renderFinalAnswer', () => {
  it('把引用标记换成按首次出现顺序编号的角标，并渲染书/网页来源区块', () => {
    const book = bookEvidence('ev-book');
    const web = webEvidence('ev-web');
    const output = baseOutput({ evidenceLedger: [book, web] });
    const result = renderFinalAnswer(output, draft('结论一 [[cite:ev_2]]，结论二 [[cite:ev_1]]。'));

    expect(result.body).toContain('结论一 [1]，结论二 [2]。');
    expect(result.body).toContain('**引用来源**');
    expect(result.body).toContain('1. [网页标题](https://example.com/a) · 示例出版社');
    expect(result.body).toContain('2. 《活着》 · 第一章 — "原文引用内容"（定位：epubcfi(/6/4!/4/2) – epubcfi(/6/4!/4/4)）');
    expect(result.evidenceIds).toEqual([web.id, book.id]);
    expect(result.coverage).toBe('complete');
  });

  it('coverage=complete 时不追加证据边界区块', () => {
    const output = baseOutput({
      coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: ['一个空白'], conflicts: [], limitations: [] },
    });
    const result = renderFinalAnswer(output, draft('正文，无引用。'));
    expect(result.body).not.toContain('**证据边界**');
  });

  it('coverage=partial 时追加证据边界区块（未解决问题/空白/局限性）', () => {
    const output = baseOutput({
      findings: [{ questionId: 'q1', researchQuestion: '未解决的问题？', status: 'inconclusive', conclusion: '', evidenceIds: [] }],
      coverage: {
        status: 'partial',
        unresolvedQuestionIds: ['q1'],
        gaps: ['缺少某方面资料'],
        conflicts: [],
        limitations: ['样本有限'],
      },
    });
    const result = renderFinalAnswer(output, draft('正文，无引用。'));
    expect(result.body).toContain('**证据边界**');
    expect(result.body).toContain('未解决的问题？');
    expect(result.body).toContain('缺少某方面资料');
    expect(result.body).toContain('样本有限');
    expect(result.coverage).toBe('partial');
  });

  it('没有任何引用标记时不渲染引用来源区块', () => {
    const output = baseOutput({ evidenceLedger: [bookEvidence('ev-book')] });
    const result = renderFinalAnswer(output, draft('纯文本回答，没有引用任何证据。'));
    expect(result.body).not.toContain('**引用来源**');
    expect(result.evidenceIds).toEqual([]);
  });

  it('单个标记内重复别名去重，不渲染重复角标', () => {
    const book = bookEvidence('ev-book');
    const output = baseOutput({ evidenceLedger: [book] });
    const result = renderFinalAnswer(output, draft('结论 [[cite:ev_1,ev_1]]。'));
    expect(result.body).toContain('结论 [1]。');
    expect(result.body).not.toContain('[1][1]');
    expect(result.evidenceIds).toEqual([book.id]);
  });
});

describe('buildFallbackSummary', () => {
  it('取 supported/contradicted 的 finding 渲染确定性摘要，恒 coverage=partial', () => {
    const book = bookEvidence('ev-1');
    const output = baseOutput({
      evidenceLedger: [book],
      findings: [
        { questionId: 'q1', researchQuestion: '问题一？', status: 'supported', conclusion: '结论一', evidenceIds: [book.id] },
        { questionId: 'q2', researchQuestion: '问题二？', status: 'inconclusive', conclusion: '', evidenceIds: [] },
      ],
      coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
    });
    const summary = buildFallbackSummary(output);
    expect(summary).not.toBeNull();
    expect(summary!.coverage).toBe('partial');
    expect(summary!.body).toContain('问题一？');
    expect(summary!.body).toContain('结论一');
    expect(summary!.body).not.toContain('问题二？');
    expect(summary!.evidenceIds).toEqual([book.id]);
  });

  it('没有 supported/contradicted 的 finding 时返回 null', () => {
    const output = baseOutput({
      findings: [{ questionId: 'q1', researchQuestion: '问题？', status: 'inconclusive', conclusion: '', evidenceIds: [] }],
    });
    expect(buildFallbackSummary(output)).toBeNull();
  });

  it('没有 findings 时返回 null', () => {
    expect(buildFallbackSummary(baseOutput())).toBeNull();
  });

  it('超过 FALLBACK_SUMMARY_MAX_FINDINGS 条时截断，并提示未展示条数', () => {
    const total = FALLBACK_SUMMARY_MAX_FINDINGS + 2;
    const findings = Array.from({ length: total }, (_, i) => ({
      questionId: `q${i}`,
      researchQuestion: `问题${i}？`,
      status: 'supported' as const,
      conclusion: `结论${i}`,
      evidenceIds: [],
    }));
    const output = baseOutput({ findings });
    const summary = buildFallbackSummary(output);
    expect(summary).not.toBeNull();
    for (let i = 0; i < FALLBACK_SUMMARY_MAX_FINDINGS; i += 1) {
      expect(summary!.body).toContain(`问题${i}？`);
    }
    for (let i = FALLBACK_SUMMARY_MAX_FINDINGS; i < total; i += 1) {
      expect(summary!.body).not.toContain(`问题${i}？`);
    }
    expect(summary!.body).toContain('（还有 2 条已查证结论因篇幅未展示）');
  });
});
