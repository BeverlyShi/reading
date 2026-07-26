/**
 * answerDirectAndService.test.ts — answerDirect 最小实现 + createAnswerService 装配（BEV-364 P4）
 */
import { describe, expect, it, vi } from 'vitest';
import { createDirectAnswerService } from '../answer/directService';
import { createAnswerService } from '../answer/answerService';
import { ProtocolValidationError, type Evidence, type ProbeDecision, type ResearchOutput } from '../protocol';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import type { ChatResult } from '../../llm/types';
import { directDecision, frozenTask } from '../testing/fixtures';

const directOnlyDecision = directDecision as Extract<ProbeDecision, { kind: 'direct' }>;

function chatResult(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

describe('createDirectAnswerService', () => {
  it('正常路径：产出 evidenceIds 空、coverage complete 的 FinalAnswer', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('你好！'));
    const service = createDirectAnswerService({ complete });
    const answer = await service.answerDirect({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      decision: directOnlyDecision,
    });
    expect(answer).toEqual({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      body: '你好！',
      evidenceIds: [],
      coverage: 'complete',
    });
  });

  it('第一次空输出、第二次成功 → 重试后返回成功结果', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(chatResult('   '))
      .mockResolvedValueOnce(chatResult('修复后的回答'));
    const service = createDirectAnswerService({ complete });
    const answer = await service.answerDirect({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      decision: directOnlyDecision,
    });
    expect(answer).toEqual({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      body: '修复后的回答',
      evidenceIds: [],
      coverage: 'complete',
    });
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('两次都空则抛 ProtocolValidationError', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(''));
    const service = createDirectAnswerService({ complete });
    await expect(service.answerDirect({
      operationId: 'op',
      idempotencyKey: 'op',
      signal: new AbortController().signal,
      task: frozenTask(),
      decision: directOnlyDecision,
    })).rejects.toThrow(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });
});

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

function baseOutput(): ResearchOutput {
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
  };
}

describe('createAnswerService', () => {
  it('装配出的五方法各自路由到对应子服务；finalize 不调模型、直接渲染', async () => {
    const compose = vi.fn().mockResolvedValue(chatResult('正文 [[cite:ev_1]]'));
    const review = vi.fn().mockResolvedValue(chatResult(JSON.stringify({ issues: [] })));
    const direct = vi.fn().mockResolvedValue(chatResult('直接回答'));
    const service = createAnswerService({ compose, review, direct });

    const task = frozenTask();
    const researchOutput = baseOutput();
    const signal = new AbortController().signal;
    const call = (operationId: string) => ({ operationId, idempotencyKey: operationId, signal });

    const draft = await service.compose({ ...call('compose'), task, researchOutput });
    expect(draft.body).toBe('正文 [[cite:ev_1]]');

    const validation = await service.review({ ...call('review'), task, researchOutput, draft });
    expect(validation.passed).toBe(true);

    const repaired = await service.repair({ ...call('repair'), task, researchOutput, draft, validation });
    // repair 与 compose 共用同一个注入的 complete（同一份 System Prompt，决策六）
    expect(compose).toHaveBeenCalledTimes(2);
    expect(repaired.body).toBe('正文 [[cite:ev_1]]');

    const final = await service.finalize({ ...call('finalize'), task, researchOutput, draft });
    expect(final.body).toContain('[C1]');
    expect(final.evidenceIds).toEqual(['ev-1']);

    const directAnswer = await service.answerDirect({ ...call('direct'), task, decision: directOnlyDecision });
    expect(directAnswer.body).toBe('直接回答');
    expect(direct).toHaveBeenCalledTimes(1);
  });
});
