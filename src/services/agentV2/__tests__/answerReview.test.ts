/**
 * answerReview.test.ts — Review：代码校验 + 语义审查合并（BEV-364 P2 / BEV-366 verdict-first）
 *
 * 覆盖：审查 payload 携带草稿与别名化证据；语义输出解析（verdict-first：只收 violation 项、
 * ok 项连同 analysis 丢弃、别名换真实 ID、非法 code/verdict 拒收）；reviewService 合并代码
 * issues 与语义 issues、规则 3 机械收口、JSON 非法一次修复重试。
 */
import { describe, expect, it, vi } from 'vitest';
import { buildReviewPayload } from '../answer/reviewPayload';
import { parseSemanticReviewIssues } from '../answer/reviewParse';
import { buildCitationAliasMap } from '../answer/citations';
import { createReviewService } from '../answer/reviewService';
import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  type AnswerDraft,
  type Evidence,
  type ResearchOutput,
} from '../protocol';
import type { ChatResult } from '../../llm/types';
import { frozenTask } from '../testing/fixtures';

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
    evidenceLedger: [bookEvidence('ev-1')],
    coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
    ...overrides,
  };
}

function draft(body: string): AnswerDraft {
  return { schemaVersion: AGENT_V2_SCHEMA_VERSION, body };
}

/** 一条 supported finding —— 让 missing_finding 成为合法 issue（不被规则 3 机械收口丢弃） */
const supportedFinding = {
  questionId: 'q1',
  researchQuestion: 'q',
  status: 'supported' as const,
  conclusion: '结论',
  evidenceIds: ['ev-1'],
};

function chatResult(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

// verdict-first 输出构造：ok 项只有 analysis；violation 项带 message（+可选字段）
const ok = (code: string) => ({ code, verdict: 'ok', analysis: '逐句核对，未命中' });
const violation = (code: string, extra: Record<string, unknown> = {}) =>
  ({ code, verdict: 'violation', analysis: '命中的推理', message: 'm', ...extra });
const checksPayload = (...items: unknown[]) => JSON.stringify({ checks: items });

describe('buildReviewPayload', () => {
  it('携带草稿正文与别名化证据', () => {
    const payload = buildReviewPayload(baseOutput(), draft('结论 [[cite:ev_1]]'));
    expect(payload).toContain('结论 [[cite:ev_1]]');
    expect(payload).toContain('"alias":"ev_1"');
    expect(payload).not.toContain('"ev-1"');
  });
});

describe('parseSemanticReviewIssues（verdict-first）', () => {
  it('只从 violation 项收 issue，把别名换算为真实 ID、未知别名静默丢弃', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const issues = parseSemanticReviewIssues(
      { checks: [violation('missing_citation', { message: 'm', evidenceIds: ['ev_1', 'ev_99'] })] },
      { aliasMap },
    );
    expect(issues).toEqual([{ code: 'missing_citation', message: 'm', evidenceIds: ['ev-1'] }]);
  });

  it('verdict=ok 的项连同 analysis 一律丢弃', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const issues = parseSemanticReviewIssues(
      { checks: [ok('missing_citation'), violation('unsupported_claim', { message: '真问题' })] },
      { aliasMap },
    );
    expect(issues).toEqual([{ code: 'unsupported_claim', message: '真问题' }]);
  });

  it('六项检查全 ok（各带 analysis）→ issues 为空（review:0 误判的结构性根除）', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const codes = ['missing_citation', 'unsupported_claim', 'missing_finding',
      'scope_expansion', 'overstated_coverage', 'requirement_violation'];
    const issues = parseSemanticReviewIssues({ checks: codes.map(ok) }, { aliasMap });
    expect(issues).toEqual([]);
  });

  it('violation 缺 message 时用 analysis 兜底', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const issues = parseSemanticReviewIssues(
      { checks: [{ code: 'unsupported_claim', verdict: 'violation', analysis: '兜底文案' }] },
      { aliasMap },
    );
    expect(issues).toEqual([{ code: 'unsupported_claim', message: '兜底文案' }]);
  });

  it('非法 issue code 抛 ProtocolValidationError', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    expect(() => parseSemanticReviewIssues(
      { checks: [violation('not_a_real_code')] },
      { aliasMap },
    )).toThrow(ProtocolValidationError);
  });

  it('非法 verdict 抛 ProtocolValidationError', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    expect(() => parseSemanticReviewIssues(
      { checks: [{ code: 'unsupported_claim', verdict: 'maybe', analysis: 'x' }] },
      { aliasMap },
    )).toThrow(ProtocolValidationError);
  });

  it('misused_evidence 是合法 code 但不归语义审查管，丢弃该条而不抛错', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const issues = parseSemanticReviewIssues(
      {
        checks: [
          violation('misused_evidence', { message: '不该由我判断' }),
          violation('missing_citation', { message: '真正的语义问题' }),
        ],
      },
      { aliasMap },
    );
    expect(issues).toEqual([{ code: 'missing_citation', message: '真正的语义问题' }]);
  });

  it('空 checks 数组合法', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    expect(parseSemanticReviewIssues({ checks: [] }, { aliasMap })).toEqual([]);
  });
});

describe('createReviewService.review', () => {
  it('合并代码 issues 与语义 issues；两边都空时 passed=true', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(checksPayload()));
    const service = createReviewService({ complete });
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
      draft: draft('结论 [[cite:ev_1]]'),
    });
    expect(result.passed).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('代码 issue 与语义 issue 都存在时合并进同一份 AnswerValidation，passed=false', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(
      checksPayload(violation('missing_finding', { message: '遗漏了一个结论' })),
    ));
    const service = createReviewService({ complete });
    // 有一条 supported finding，missing_finding 才是合法 issue（否则被规则 3 收口丢弃）
    const output = baseOutput({ findings: [supportedFinding] });
    // 引用未知别名 ev_99 触发 codeValidation 的 misused_evidence
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: output,
      draft: draft('结论 [[cite:ev_99]]'),
    });
    expect(result.passed).toBe(false);
    expect(result.issues.map(i => i.code).sort()).toEqual(['missing_finding', 'misused_evidence']);
  });

  it('无 supported/contradicted finding 时，语义层 missing_finding 被丢弃（规则 3 机械收口）', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(
      checksPayload(violation('missing_finding', { message: '模型对着 inconclusive finding 误判' })),
    ));
    const service = createReviewService({ complete });
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput({
        findings: [{ ...supportedFinding, status: 'inconclusive', conclusion: '未得出明确结论' }],
      }),
      draft: draft('结论 [[cite:ev_1]]'),
    });
    expect(result.passed).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('missing_finding 之外的语义 issue 不受规则 3 收口影响', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(
      checksPayload(violation('overstated_coverage', { message: '语气问题' })),
    ));
    const service = createReviewService({ complete });
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput({ findings: [] }),
      draft: draft('结论 [[cite:ev_1]]'),
    });
    expect(result.issues.map(i => i.code)).toEqual(['overstated_coverage']);
  });

  it('代码校验发现问题时语义审查照常调用，不省略', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(checksPayload()));
    const service = createReviewService({ complete });
    await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
      draft: draft('结论 [[cite:ev_99]]'),
    });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('JSON 非法触发一次修复重试，第二次成功即返回', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(chatResult('不是 JSON'))
      .mockResolvedValueOnce(chatResult(checksPayload()));
    const service = createReviewService({ complete });
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
      draft: draft('结论 [[cite:ev_1]]'),
    });
    expect(result.passed).toBe(true);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('语义审查模型输出 misused_evidence 被丢弃，不会让 review 不可重试地失败', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(
      checksPayload(violation('misused_evidence', { message: '模型误判的分类' })),
    ));
    const service = createReviewService({ complete });
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
      draft: draft('结论 [[cite:ev_1]]'),
    });
    // misused_evidence 被丢弃、代码校验也没查出问题 → 干净通过，而不是抛 ProtocolValidationError
    expect(result.passed).toBe(true);
    expect(result.issues).toEqual([]);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('两次都非法则抛 ProtocolValidationError', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('不是 JSON'));
    const service = createReviewService({ complete });
    await expect(service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
      draft: draft('结论 [[cite:ev_1]]'),
    })).rejects.toThrow(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });
});
