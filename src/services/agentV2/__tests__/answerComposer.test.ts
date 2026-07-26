/**
 * answerComposer.test.ts — Compose/Repair payload 与调用形态（BEV-364 P1）
 *
 * 覆盖：payload 别名化与引文截断标注、compose 正常路径、空输出触发一次修复重试、
 * 再失败抛 ProtocolValidationError、repair 携带上一稿与 issues。
 */
import { describe, expect, it, vi } from 'vitest';
import { buildComposerPayload } from '../answer/composerPayload';
import { createComposerService } from '../answer/composerService';
import { TOKEN_BUDGET } from '../tokens';
import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  type AnswerDraft,
  type AnswerValidation,
  type Evidence,
  type ResearchOutput,
} from '../protocol';
import type { ChatResult, LlmMessage } from '../../llm/types';
import { frozenTask } from '../testing/fixtures';

function bookEvidence(id: string, quote: string): Evidence {
  return {
    id,
    questionId: 'q1',
    sourceType: 'book',
    claim: 'claim',
    relation: 'supports',
    bookRef: 'book:b-1',
    bookTitle: '《活着》',
    quote,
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
    findings: [{
      questionId: 'q1',
      researchQuestion: 'q1？',
      status: 'supported',
      conclusion: '结论',
      evidenceIds: ['ev-1'],
    }],
    evidenceLedger: [bookEvidence('ev-1', 'short quote')],
    coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
    ...overrides,
  };
}

function result(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

describe('buildComposerPayload', () => {
  it('证据块只出别名，不出真实 ID；findings 的 evidenceIds 映射为别名', () => {
    const output = baseOutput();
    const payload = buildComposerPayload(output);
    expect(payload).toContain('"alias":"ev_1"');
    expect(payload).not.toContain('"ev-1"');
    expect(payload).toContain('"evidenceAliases":["ev_1"]');
  });

  it('超出 answerQuoteMax 的引文被截断并标注 quoteTruncated', () => {
    const longQuote = '很长的引文内容。'.repeat(TOKEN_BUDGET.answerQuoteMax);
    const output = baseOutput({ evidenceLedger: [bookEvidence('ev-1', longQuote)] });
    const payload = buildComposerPayload(output);
    expect(payload).toContain('"quoteTruncated":true');
    expect(payload).not.toContain(longQuote);
  });

  it('短引文不标注 quoteTruncated', () => {
    const payload = buildComposerPayload(baseOutput());
    expect(payload).not.toContain('quoteTruncated');
  });
});

describe('createComposerService.compose', () => {
  it('正常路径：模型输出去除首尾空白后包成 AnswerDraft', async () => {
    const complete = vi.fn().mockResolvedValue(result('  正文内容 [[cite:ev_1]]  '));
    const service = createComposerService({ complete });
    const draft = await service.compose({
      operationId: 'op-1',
      idempotencyKey: 'op-1',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
    });
    expect(draft).toEqual<AnswerDraft>({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      body: '正文内容 [[cite:ev_1]]',
    });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('空输出触发一次修复重试，第二次成功即返回', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(result('   '))
      .mockResolvedValueOnce(result('修复后的正文'));
    const service = createComposerService({ complete });
    const draft = await service.compose({
      operationId: 'op-1',
      idempotencyKey: 'op-1',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
    });
    expect(draft.body).toBe('修复后的正文');
    expect(complete).toHaveBeenCalledTimes(2);
    const secondCallMessages = complete.mock.calls[1][0] as LlmMessage[];
    expect(secondCallMessages[secondCallMessages.length - 1]?.role).toBe('user');
  });

  it('两次都空输出则抛 ProtocolValidationError', async () => {
    const complete = vi.fn().mockResolvedValue(result(''));
    const service = createComposerService({ complete });
    await expect(service.compose({
      operationId: 'op-1',
      idempotencyKey: 'op-1',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
    })).rejects.toThrow(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });
});

describe('createComposerService.repair', () => {
  it('携带上一稿与 issues 给模型', async () => {
    const complete = vi.fn().mockResolvedValue(result('修好的正文'));
    const service = createComposerService({ complete });
    const draft: AnswerDraft = { schemaVersion: AGENT_V2_SCHEMA_VERSION, body: '旧正文 [[cite:ev_99]]' };
    const validation: AnswerValidation = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      passed: false,
      issues: [{ code: 'misused_evidence', message: '引用了不存在的别名 ev_99' }],
    };
    const result_ = await service.repair({
      operationId: 'op-1',
      idempotencyKey: 'op-1',
      signal: new AbortController().signal,
      task: frozenTask(),
      researchOutput: baseOutput(),
      draft,
      validation,
    });
    expect(result_.body).toBe('修好的正文');
    const messages = complete.mock.calls[0][0] as LlmMessage[];
    const repairBlock = messages.map(m => m.content).join('\n');
    expect(repairBlock).toContain('旧正文 [[cite:ev_99]]');
    expect(repairBlock).toContain('ev_99');
  });
});
