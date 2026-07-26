/**
 * answerReview.test.ts — Review：代码校验 + 语义审查合并（BEV-364 P2）
 *
 * 覆盖：审查 payload 携带草稿与别名化证据；语义输出解析（别名换真实 ID、非法 code 拒收）；
 * reviewService 合并代码 issues 与语义 issues、passed 与 issues 互斥一致、JSON 非法一次修复重试。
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

function chatResult(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

describe('buildReviewPayload', () => {
  it('携带草稿正文与别名化证据', () => {
    const payload = buildReviewPayload(baseOutput(), draft('结论 [[cite:ev_1]]'));
    expect(payload).toContain('结论 [[cite:ev_1]]');
    expect(payload).toContain('"alias":"ev_1"');
    expect(payload).not.toContain('"ev-1"');
  });
});

describe('parseSemanticReviewIssues', () => {
  it('把别名换算为真实 Evidence ID，未知别名静默丢弃', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const issues = parseSemanticReviewIssues(
      { issues: [{ code: 'missing_citation', message: 'm', evidenceIds: ['ev_1', 'ev_99'] }] },
      { aliasMap },
    );
    expect(issues).toEqual([
      { code: 'missing_citation', message: 'm', evidenceIds: ['ev-1'] },
    ]);
  });

  it('非法 issue code 抛 ProtocolValidationError', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    expect(() => parseSemanticReviewIssues(
      { issues: [{ code: 'not_a_real_code', message: 'm' }] },
      { aliasMap },
    )).toThrow(ProtocolValidationError);
  });

  it('misused_evidence 是合法 code 但不归语义审查管，丢弃该条而不抛错', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    const issues = parseSemanticReviewIssues(
      {
        issues: [
          { code: 'misused_evidence', message: '不该由我判断' },
          { code: 'missing_citation', message: '真正的语义问题' },
        ],
      },
      { aliasMap },
    );
    expect(issues).toEqual([{ code: 'missing_citation', message: '真正的语义问题' }]);
  });

  it('空 issues 数组合法', () => {
    const aliasMap = buildCitationAliasMap(baseOutput());
    expect(parseSemanticReviewIssues({ issues: [] }, { aliasMap })).toEqual([]);
  });
});

describe('createReviewService.review', () => {
  it('合并代码 issues 与语义 issues；两边都空时 passed=true', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({ issues: [] })));
    const service = createReviewService({ complete });
    const output = baseOutput();
    const result = await service.review({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: output,
      draft: draft('结论 [[cite:ev_1]]'),
    });
    expect(result.passed).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('代码 issue 与语义 issue 都存在时合并进同一份 AnswerValidation，passed=false', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      issues: [{ code: 'missing_finding', message: '遗漏了一个结论' }],
    })));
    const service = createReviewService({ complete });
    const output = baseOutput();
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

  it('代码校验发现问题时语义审查照常调用，不省略', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({ issues: [] })));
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
      .mockResolvedValueOnce(chatResult(JSON.stringify({ issues: [] })));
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
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      issues: [{ code: 'misused_evidence', message: '模型误判的分类' }],
    })));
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
