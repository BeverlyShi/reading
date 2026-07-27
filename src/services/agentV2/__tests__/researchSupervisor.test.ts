/**
 * researchSupervisor.test.ts — 督导服务调用回路与 payload 边界（BEV-363 P4）
 */
import { describe, it, expect, vi } from 'vitest';
import { createSupervisorService } from '../research/supervisorService';
import { buildSupervisorPayload } from '../research/supervisorPayload';
import type { SupervisorValidationContext } from '../research/decisionValidation';
import { PAYLOAD_ATTEMPTS_PER_QUESTION, PAYLOAD_RESULTS_PER_ACTION } from '../research/limits';
import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  bookRef,
  type NormalizedSearchResult,
  type ResearchAttempt,
  type SupervisorContext,
} from '../protocol';
import type { SupervisorInput } from '../services';
import type { ChatResult } from '../../llm/types';

const BOOK = bookRef('b1');
const QUOTE = '作者认为经验主义忽略了尺度效应，因此在跨量级推断时会系统性失真。';

const result: NormalizedSearchResult = {
  resultRef: 'res:book:b1:c1',
  actionId: 'a1',
  questionId: 'q1',
  source: 'book',
  title: '规模 · 第三章',
  snippet: '作者认为经验主义忽略了尺度效应',
  citable: true,
  book: {
    bookRef: BOOK, bookTitle: '规模', chapterTitle: '第三章', chunkId: 'c1',
    text: QUOTE, cfiStart: 'epubcfi(/6/4!/4/2)',
  },
};

const question = {
  questionId: 'q1', question: '作者反对经验主义的理由',
  dependsOn: [] as string[], targetRefs: [BOOK], requiredSources: ['book' as const],
};

const context: SupervisorContext = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  base: {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    task: {
      resolvedQuestion: '《规模》的作者为什么反对经验主义？',
      resolvedScope: [{ type: 'named_book', ref: BOOK, label: '规模' }],
      scopeStatus: 'resolved',
      scopeConfidence: 'high',
      sourceConstraint: { mode: 'book_only' },
      answerRequirements: [],
    },
    resources: [{ ref: BOOK, label: '规模', kind: 'book', availability: 'available' }],
    tools: ['book'],
    budget: { searchCalls: 12, readCalls: 6, timeMs: 120_000 },
  },
  plan: {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: 'task-1:research:0',
    planType: 'single',
    reasonCodes: [],
    questions: [question],
    initialActions: [],
  },
  researchState: {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: 'task-1:research:0',
    status: 'active',
    questions: [{
      questionId: 'q1', status: 'in_progress', evidenceIds: [],
      attemptHistory: [{ direction: '经验主义 批判', outcome: 'empty', source: 'book' }],
    }],
  },
  currentQuestionIds: ['q1'],
  batch: [{
    action: { actionId: 'a1', questionId: 'q1', source: 'book', query: '经验主义 批判' },
    status: 'ok',
    results: [result],
  }],
  relevantEvidence: [],
  remainingBudget: { searchCalls: 11, readCalls: 6, timeMs: 120_000 },
};

const validation: SupervisorValidationContext = {
  plan: {
    researchSessionId: 'task-1:research:0',
    allowedRefs: new Set([BOOK]),
    scopeStatus: 'resolved',
    allowedSources: ['book'],
  },
  questions: [question],
  batchQuestionIds: ['q1'],
  resolvedQuestionIds: new Set(),
  blockedQuestionIds: new Set(),
  knownResultRefs: new Set(['res:book:b1:c1']),
  citableResultRefs: new Set(['res:book:b1:c1']),
};

const COMPLETE = {
  kind: 'complete',
  questionEvaluations: [{ questionId: 'q1', status: 'resolved', outcome: 'useful', findingSummary: '有结论' }],
  evidenceRegistrations: [{
    questionId: 'q1', resultRef: 'res:book:b1:c1', claim: '经验主义忽略尺度效应', relation: 'supports',
  }],
  nextActions: [],
};

function reply(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

function call(): SupervisorInput {
  return {
    operationId: 'op-1',
    idempotencyKey: 'op-1',
    signal: new AbortController().signal,
    context,
    validation,
  };
}

/** 换一份只改了 q1 尝试史的上下文 */
function withAttempts(attemptHistory: ResearchAttempt[]): SupervisorContext {
  return {
    ...context,
    researchState: {
      ...context.researchState,
      questions: [{ ...context.researchState.questions[0], attemptHistory }],
    },
  };
}

describe('buildSupervisorPayload', () => {
  it('只给 snippet 与 resultRef，整段原文绝不进模型上下文', () => {
    const payload = buildSupervisorPayload(context);
    expect(payload).toContain('res:book:b1:c1');
    expect(payload).toContain('作者认为经验主义忽略了尺度效应');
    expect(payload).not.toContain(QUOTE);
    expect(payload).not.toContain('epubcfi');
  });

  it('已试过的方向必须出现，否则模型会换个措辞重搜同一件事', () => {
    expect(buildSupervisorPayload(context)).toContain('经验主义 批判');
  });

  it('空批次时给出明确说明，而不是一个让人误解的空数组', () => {
    expect(buildSupervisorPayload({ ...context, batch: [] })).toContain('本轮没有新的检索结果');
  });

  it('snippet 超预算时裁剪并标记——每轮重建 × 6 轮，不裁会把上下文撑爆', () => {
    const long = { ...result, snippet: '尺'.repeat(1000) };
    const payload = buildSupervisorPayload({
      ...context,
      batch: [{ ...context.batch[0], results: [long] }],
    });
    expect(payload).not.toContain('尺'.repeat(1000));
    expect(payload).toContain('snippetTruncated');
  });

  it('单条动作的命中数封顶，被截掉的条数显式出', () => {
    const many = Array.from({ length: PAYLOAD_RESULTS_PER_ACTION + 3 }, (_, i) => ({
      ...result, resultRef: `res:book:b1:c${i}`,
    }));
    const payload = buildSupervisorPayload({
      ...context,
      batch: [{ ...context.batch[0], results: many }],
    });
    expect(payload).toContain(`res:book:b1:c${PAYLOAD_RESULTS_PER_ACTION - 1}`);
    expect(payload).not.toContain(`res:book:b1:c${PAYLOAD_RESULTS_PER_ACTION}"`);
    expect(payload).toContain('"omittedResults":3');
  });

  it('同一方向只出一次：queryFingerprint 相同就是同一次搜索，重复列出纯属浪费', () => {
    const payload = buildSupervisorPayload(withAttempts([
      { direction: '经验主义 批判', outcome: 'empty', source: 'book', queryFingerprint: 'fp-1' },
      { direction: '经验主义　批判', outcome: 'useful', source: 'book', queryFingerprint: 'fp-1' },
    ]));
    expect(payload.match(/"direction"/g)).toHaveLength(1);
    // 结论以最新一次为准，否则模型会以为这个方向依然是空的
    expect(payload).toContain('"outcome":"useful"');
  });

  it('尝试史超上限时留最近的几条并标注省略量', () => {
    const payload = buildSupervisorPayload(withAttempts(
      Array.from({ length: PAYLOAD_ATTEMPTS_PER_QUESTION + 2 }, (_, i) => ({
        direction: `方向 ${i}`, outcome: 'empty' as const, source: 'book' as const,
        queryFingerprint: `fp-${i}`,
      })),
    ));
    expect(payload).toContain('"omittedEarlierAttempts":2');
    expect(payload).toContain(`方向 ${PAYLOAD_ATTEMPTS_PER_QUESTION + 1}`);
    expect(payload).not.toContain('方向 0');
  });

  it('不带缩进：pretty-print 的空白在这种嵌套上要多耗约三成 token', () => {
    expect(buildSupervisorPayload(context)).not.toContain('\n  "');
  });
});

describe('createSupervisorService', () => {
  it('返回校验后的决策与应用增量后的问题列表', async () => {
    const complete = vi.fn().mockResolvedValue(reply('```json\n' + JSON.stringify(COMPLETE) + '\n```'));
    const { decision, questions } = await createSupervisorService({ complete }).superviseDecision(call());
    expect(decision.kind).toBe('complete');
    expect(decision.schemaVersion).toBe(AGENT_V2_SCHEMA_VERSION);
    expect(questions).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('引用不存在的 resultRef 触发一次修复重试', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(reply(JSON.stringify({
        ...COMPLETE,
        evidenceRegistrations: [{ ...COMPLETE.evidenceRegistrations[0], resultRef: 'res:book:b1:c9' }],
      })))
      .mockResolvedValueOnce(reply(JSON.stringify(COMPLETE)));
    await createSupervisorService({ complete }).superviseDecision(call());
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[1][0].at(-1).content).toContain('unknown resultRef');
  });

  it('二次仍非法则上抛 ProtocolValidationError', async () => {
    const complete = vi.fn().mockResolvedValue(reply(JSON.stringify({ ...COMPLETE, kind: 'retry' })));
    await expect(createSupervisorService({ complete }).superviseDecision(call()))
      .rejects.toBeInstanceOf(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });
});
