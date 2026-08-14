import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentTerminalState,
  type FinalAnswer,
  type FrozenTask,
  type PersistedOperation,
  type RollingSummary,
} from '../protocol';
import { frozenTask } from '../testing';
import { operationId } from '../operation';
import { recordTrustedPriorAnswer, taskIdentityKey } from '../summary';

const ISO = '2026-08-09T00:00:00.000Z';

function resolvedTask(taskId: string, conversationId = 'conversation-1'): FrozenTask {
  const task = frozenTask(taskId);
  return {
    ...task,
    request: { ...task.request, conversationId, userMessage: '比较甲与乙' },
    contract: {
      ...task.contract,
      resolvedQuestion: '比较甲与乙',
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [
          { type: 'named_book', ref: 'book:a', label: '甲' },
          { type: 'named_book', ref: 'book:b', label: '乙' },
        ],
      },
      sourceConstraint: { mode: 'book_only' },
      evidenceGoal: 'coverage',
      answerRequirements: [
        { type: 'structure', value: '先甲后乙' },
        { type: 'language', value: '中文' },
      ],
    },
  };
}

function finalAnswer(coverage: 'complete' | 'partial' = 'complete'): FinalAnswer {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: '已验证答案 [C 1]',
    coverage,
    evidenceIds: ['e-1'],
    evidence: [{
      id: 'e-1', questionId: '', sourceType: 'web', claim: '证据', relation: 'supports',
      url: 'https://example.com', title: '来源', accessedAt: ISO, excerpt: '逐字材料',
    }],
  };
}

function completedAgentRun(task: FrozenTask, result: FinalAnswer): PersistedOperation {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: operationId(task.taskId, 'agent', 0),
    idempotencyKey: operationId(task.taskId, 'agent', 0),
    taskId: task.taskId,
    runId: task.runId,
    phase: 'research',
    status: 'completed',
    attempt: 0,
    result,
    updatedAt: ISO,
  };
}

function terminal(task: FrozenTask, operation: PersistedOperation, kind: 'completed' | 'partial' = 'completed'): AgentTerminalState {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: task.taskId,
    runId: task.runId,
    kind,
    outputRef: operation.operationId,
    completedAt: ISO,
  };
}

describe('trusted prior answer producer', () => {
  it('only records a landed, complete agent result', async () => {
    const task = resolvedTask('source');
    let stored: RollingSummary | null = null;
    const store = {
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (summary: RollingSummary) => { stored = summary; return 'saved' as const; },
    };
    const operation = completedAgentRun(task, finalAnswer());
    await expect(recordTrustedPriorAnswer({
      store, task, terminal: terminal(task, operation), operation,
      assistantMessageId: 'assistant-source',
    })).resolves.toBe(true);
    expect(stored!.state.priorAnswers[0]).toMatchObject({
      validation: 'validated',
      provenance: 'assistant_message',
      sourceTaskId: 'source',
      outputRef: 'source:agent:0',
      // 问题原文与结论一起记：只记结论，模型认不出「这题答过」
      question: '比较甲与乙',
      limitations: [],
    });
    // 调用方没给范围：缺省落全局桶（宁可啰嗦），不编一个出来
    expect(stored!.state.priorAnswers[0].scope).toBeUndefined();
  });

  it('inherits the frozen task scope so the answer stops leaking across topics', async () => {
    const task = resolvedTask('source');
    let stored: RollingSummary | null = null;
    const store = {
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (summary: RollingSummary) => { stored = summary; return 'saved' as const; },
    };
    const operation = completedAgentRun(task, finalAnswer());
    await expect(recordTrustedPriorAnswer({
      store, task, terminal: terminal(task, operation), operation,
      assistantMessageId: 'assistant-source',
      scope: { topicIds: ['proj_7'], bookIds: ['b-1'] },
    })).resolves.toBe(true);
    expect(stored!.state.priorAnswers[0]).toMatchObject({
      messageRef: 'assistant-source',
      scope: { topicIds: ['proj_7'], bookIds: ['b-1'] },
    });
  });

  // 护栏收口的 partial 与没带引用的答案都是真答过的答案：挡在记忆外面等于同一 session
  // 再问一次就彻底失忆，改为照记但把成色写进 limitations
  it.each<[string, FinalAnswer, string[]]>([
    ['护栏收口', finalAnswer('partial'), ['该回答因检索达到上限而收口，可能不完整']],
    ['没带引用', { ...finalAnswer(), evidenceIds: [], evidence: [] }, ['该回答未附引用来源']],
    ['两样都占', { ...finalAnswer('partial'), evidenceIds: [], evidence: [] }, [
      '该回答因检索达到上限而收口，可能不完整', '该回答未附引用来源',
    ]],
  ])('%s 的回答照样记，成色写进 limitations', async (_label, final, limitations) => {
    const task = resolvedTask('source');
    let stored: RollingSummary | null = null;
    const store = {
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (summary: RollingSummary) => { stored = summary; return 'saved' as const; },
    };
    const operation = completedAgentRun(task, final);
    await expect(recordTrustedPriorAnswer({
      store, task, terminal: terminal(task, operation), operation,
      assistantMessageId: 'assistant-source',
    })).resolves.toBe(true);
    expect(stored!.state.priorAnswers[0]).toMatchObject({
      validation: 'validated',
      question: '比较甲与乙',
      evidenceIds: [...final.evidenceIds],
      limitations: [...limitations],
    });
  });

  it('evidence 与 evidenceIds 对不上仍然拒收（那是坏数据，不是成色问题）', async () => {
    const task = resolvedTask('source');
    const final: FinalAnswer = { ...finalAnswer(), evidenceIds: ['e-1', 'e-2'] };
    const operation = completedAgentRun(task, final);
    const saveRollingSummary = vi.fn(async () => 'saved' as const);
    await expect(recordTrustedPriorAnswer({
      store: { loadRollingSummary: async () => null, saveRollingSummary },
      task, terminal: terminal(task, operation), operation,
      assistantMessageId: 'assistant-source',
    })).resolves.toBe(false);
    expect(saveRollingSummary).not.toHaveBeenCalled();
  });

  it.each([
    ['partial terminal', finalAnswer(), 'partial', 'source:agent:0'],
    ['fallback/review failure', finalAnswer(), 'completed', 'source:fallback:0'],
  ] as const)('%s cannot become validated memory', async (_label, final, terminalKind, outputRef) => {
    const task = resolvedTask('source');
    const operation = { ...completedAgentRun(task, final), operationId: outputRef, idempotencyKey: outputRef };
    const saveRollingSummary = vi.fn(async () => 'saved' as const);
    await expect(recordTrustedPriorAnswer({
      store: { loadRollingSummary: async () => null, saveRollingSummary },
      task,
      terminal: terminal(task, operation, terminalKind),
      operation,
      assistantMessageId: 'assistant-source',
    })).resolves.toBe(false);
    expect(saveRollingSummary).not.toHaveBeenCalled();
  });
});

describe('exact task identity', () => {
  it('ignores scope confidence but includes targets/source/evidence goal and preserves requirement order', () => {
    const task = resolvedTask('source');
    const base = taskIdentityKey(task.contract);
    const reversedTargets = {
      ...task.contract,
      resolvedScope: task.contract.resolvedScope.status === 'resolved'
        ? { ...task.contract.resolvedScope, targets: [...task.contract.resolvedScope.targets].reverse() }
        : task.contract.resolvedScope,
    };
    expect(taskIdentityKey(reversedTargets)).toBe(base);
    expect(taskIdentityKey({
      ...task.contract,
      resolvedScope: task.contract.resolvedScope.status === 'resolved'
        ? { ...task.contract.resolvedScope, confidence: 'low' }
        : task.contract.resolvedScope,
    })).toBe(base);
    expect(taskIdentityKey({
      ...task.contract,
      resolvedScope: task.contract.resolvedScope.status === 'resolved'
        ? {
            ...task.contract.resolvedScope,
            targets: task.contract.resolvedScope.targets.map((target, index) =>
              index === 0 ? { ...target, ref: 'book:changed' } : target),
          }
        : task.contract.resolvedScope,
    })).not.toBe(base);
    expect(taskIdentityKey({ ...task.contract, sourceConstraint: { mode: 'web_required' } })).not.toBe(base);
    expect(taskIdentityKey({ ...task.contract, evidenceGoal: 'relevance' })).not.toBe(base);
    expect(taskIdentityKey({
      ...task.contract,
      answerRequirements: [...task.contract.answerRequirements].reverse(),
    })).not.toBe(base);
  });
});
