/**
 * answerRenderAndFallback.test.ts — finalize 渲染（BEV-364 P4）
 *
 * 覆盖：书/网页引用渲染、别名→编号引用（[C n] 角标 + 结构化 evidence，BEV-366）、
 * finalize 不再追加"证据边界"区块（无论 partial 还是 complete，见「研究环督导空转与
 * 证据边界直出」方案 D）。
 * v1 兜底摘要 buildFallbackSummary 的用例已随遗留恢复链在 P2-9 删除
 * （v2 兜底见 answer/__tests__/fallbackSummaryV2.test.ts）。
 */
import { describe, expect, it } from 'vitest';
import { renderFinalAnswer } from '../answer/renderAnswer';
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
  it('把引用标记换成按首次出现顺序编号的 [C n] 角标，证据结构化进 evidence（BEV-366）', () => {
    const book = bookEvidence('ev-book');
    const web = webEvidence('ev-web');
    const output = baseOutput({ evidenceLedger: [book, web] });
    const result = renderFinalAnswer(output, draft('结论一 [[cite:ev_2]]，结论二 [[cite:ev_1]]。'));

    expect(result.body).toContain('结论一 [C1]，结论二 [C2]。');
    // 引用列表不再拼进正文——UI 用 evidence 结构化渲染（角标 + CitationList + 跳转）
    expect(result.body).not.toContain('**引用来源**');
    expect(result.evidence).toEqual([web, book]);
    expect(result.evidenceIds).toEqual([web.id, book.id]);
    expect(result.coverage).toBe('complete');
  });

  it('coverage=complete 时 body 就是正文，没有任何区块', () => {
    const output = baseOutput({
      coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: ['一个空白'], conflicts: [], limitations: [] },
    });
    const result = renderFinalAnswer(output, draft('正文，无引用。'));
    expect(result.body).not.toContain('**证据边界**');
  });

  it('coverage=partial 时 body 不再追加"证据边界"区块——finalize 不下机械拼接，覆盖范围的取舍交 composer 在正文里消化（方案 D）', () => {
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
    const result = renderFinalAnswer(output, draft('正文，已在结尾说明范围有限。'));
    expect(result.body).toBe('正文，已在结尾说明范围有限。');
    expect(result.body).not.toContain('**证据边界**');
    expect(result.body).not.toContain('未解决的问题？');
    expect(result.coverage).toBe('partial');
  });

  it('没有任何引用标记时不带 evidence', () => {
    const output = baseOutput({ evidenceLedger: [bookEvidence('ev-book')] });
    const result = renderFinalAnswer(output, draft('纯文本回答，没有引用任何证据。'));
    expect(result.evidence).toBeUndefined();
    expect(result.evidenceIds).toEqual([]);
  });

  it('单个标记内重复别名去重，不渲染重复角标', () => {
    const book = bookEvidence('ev-book');
    const output = baseOutput({ evidenceLedger: [book] });
    const result = renderFinalAnswer(output, draft('结论 [[cite:ev_1,ev_1]]。'));
    expect(result.body).toContain('结论 [C1]。');
    expect(result.body).not.toContain('[C1][C1]');
    expect(result.evidenceIds).toEqual([book.id]);
  });
});

