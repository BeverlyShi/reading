import { createActor, waitFor } from 'xstate';
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentTerminalState,
  type FinalAnswer,
  type FrozenTask,
  type PersistedOperation,
  type ProbeDecision,
  type RollingSummary,
} from '../protocol';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import { operationId } from '../operation';
import { recordTrustedPriorAnswer, taskIdentityKey } from '../summary';
import { findPriorAnswerReuse, loadReusableFinalAnswer } from '../probe/priorAnswerReuse';
import { createAgentWorkflowMachine } from '../workflowMachine';
import type { AgentWorkflowServices } from '../services';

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

function completedFinalize(task: FrozenTask, result: FinalAnswer): PersistedOperation {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: operationId(task.taskId, 'finalize', 0),
    idempotencyKey: operationId(task.taskId, 'finalize', 0),
    taskId: task.taskId,
    runId: task.runId,
    phase: 'answer',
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

function investigate(task: FrozenTask): Extract<ProbeDecision, { kind: 'investigate' }> {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: task.contract.resolvedQuestion!,
    resolvedScope: task.contract.resolvedScope as Extract<typeof task.contract.resolvedScope, { status: 'resolved' }>,
    sourceConstraint: task.contract.sourceConstraint,
    evidenceGoal: task.contract.evidenceGoal,
    answerRequirements: task.contract.answerRequirements,
  };
}

describe('trusted prior answer producer', () => {
  it('only records a landed, complete finalize result', async () => {
    const task = resolvedTask('source');
    let stored: RollingSummary | null = null;
    const store = {
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (summary: RollingSummary) => { stored = summary; return 'saved' as const; },
    };
    const operation = completedFinalize(task, finalAnswer());
    await expect(recordTrustedPriorAnswer({
      store, task, terminal: terminal(task, operation), operation,
      assistantMessageId: 'assistant-source',
    })).resolves.toBe(true);
    expect(stored!.state.priorAnswers[0]).toMatchObject({
      validation: 'validated',
      provenance: 'assistant_message',
      sourceTaskId: 'source',
      outputRef: 'source:finalize:0',
    });
  });

  it.each([
    ['partial coverage', finalAnswer('partial'), 'completed', 'source:finalize:0'],
    ['partial terminal', finalAnswer(), 'partial', 'source:finalize:0'],
    ['fallback/review failure', finalAnswer(), 'completed', 'source:fallback:0'],
  ] as const)('%s cannot become validated memory', async (_label, final, terminalKind, outputRef) => {
    const task = resolvedTask('source');
    const operation = { ...completedFinalize(task, final), operationId: outputRef, idempotencyKey: outputRef };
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

async function seedTrustedSource(repo: InMemoryAgentRepository): Promise<{ source: FrozenTask; summary: RollingSummary }> {
  const source = resolvedTask('source');
  const final = finalAnswer();
  const op = completedFinalize(source, final);
  await repo.saveTask(source);
  await repo.claimOperation({ ...op, status: 'running', result: undefined }, false);
  await repo.completeOperation(op.operationId, final, ISO);
  await repo.saveTerminalState(terminal(source, op));
  repo.seedRecentTurns(source.request.conversationId, [{
    messageId: 'assistant-source', role: 'assistant', content: final.body, createdAt: ISO,
  }]);
  let summary: RollingSummary | null = null;
  await recordTrustedPriorAnswer({
    store: {
      loadRollingSummary: async () => summary,
      saveRollingSummary: async value => { summary = value; return 'saved' as const; },
    },
    task: source,
    terminal: terminal(source, op),
    operation: (await repo.loadOperation(op.operationId))!,
    assistantMessageId: 'assistant-source',
  });
  repo.seedRollingSummary(summary!);
  return { source, summary: summary! };
}

describe('exact duplicate reuse', () => {
  it('hits only the same conversation and exact contract', async () => {
    const repo = new InMemoryAgentRepository();
    const { source } = await seedTrustedSource(repo);
    const duplicate = resolvedTask('duplicate');
    expect(await findPriorAnswerReuse(repo, duplicate, investigate(duplicate))).not.toBeNull();
    const lowConfidence = {
      ...duplicate,
      contract: {
        ...duplicate.contract,
        resolvedScope: duplicate.contract.resolvedScope.status === 'resolved'
          ? { ...duplicate.contract.resolvedScope, confidence: 'low' as const }
          : duplicate.contract.resolvedScope,
      },
    };
    expect(await findPriorAnswerReuse(repo, lowConfidence, investigate(lowConfidence))).not.toBeNull();

    const changed = { ...duplicate, contract: { ...duplicate.contract, resolvedQuestion: '比较甲与丙' } };
    expect(await findPriorAnswerReuse(repo, changed, investigate(changed))).toBeNull();
    const changedTarget = {
      ...duplicate,
      contract: {
        ...duplicate.contract,
        resolvedScope: duplicate.contract.resolvedScope.status === 'resolved'
          ? {
              ...duplicate.contract.resolvedScope,
              targets: duplicate.contract.resolvedScope.targets.map((target, index) =>
                index === 0 ? { ...target, ref: 'book:changed' } : target),
            }
          : duplicate.contract.resolvedScope,
      },
    };
    expect(await findPriorAnswerReuse(repo, changedTarget, investigate(changedTarget))).toBeNull();
    const changedSource = {
      ...duplicate,
      contract: { ...duplicate.contract, sourceConstraint: { mode: 'web_required' as const } },
    };
    expect(await findPriorAnswerReuse(repo, changedSource, investigate(changedSource))).toBeNull();
    const changedGoal = {
      ...duplicate,
      contract: { ...duplicate.contract, evidenceGoal: 'relevance' as const },
    };
    expect(await findPriorAnswerReuse(repo, changedGoal, investigate(changedGoal))).toBeNull();

    const otherScope = resolvedTask('other-scope', 'conversation-2');
    expect(await findPriorAnswerReuse(repo, otherScope, investigate(otherScope))).toBeNull();
    expect(source.request.conversationId).toBe('conversation-1');
  });

  it('routes an exact duplicate around research and direct-answer model calls', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTrustedSource(repo);
    const current = frozenTask('duplicate');
    current.request = { ...current.request, conversationId: 'conversation-1', userMessage: '比较甲与乙' };
    await repo.saveTask(current);
    const target = resolvedTask('duplicate');
    const answerDirect = vi.fn(async () => { throw new Error('must not call answer model'); });
    const researcherLoop = vi.fn(async () => { throw new Error('must not run research'); });
    const services = {
      repository: repo,
      eventSink: { emit: () => {} },
      now: () => ISO,
      probe: { probe: async () => investigate(target) },
      answer: { answerDirect, finalize: vi.fn() },
      researcherLoop,
      answerV2: { review: vi.fn(), repair: vi.fn() },
    } as unknown as AgentWorkflowServices;
    const actor = createActor(createAgentWorkflowMachine(services), {
      input: {
        taskId: current.taskId,
        recovery: { state: 'probing', probeAttempt: 0, repairCount: 0 },
        recover: false,
      },
    });
    actor.start();
    const snapshot = await waitFor(actor, state => state.status === 'done', { timeout: 2000 });
    expect(snapshot.value).toBe('completed');
    expect(researcherLoop).not.toHaveBeenCalled();
    expect(answerDirect).not.toHaveBeenCalled();
    expect((await repo.loadOperation(operationId('duplicate', 'direct', 0)))?.result)
      .toEqual(finalAnswer());
  });

  it('rejects reuse when the referenced assistant landing no longer matches the finalize result', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTrustedSource(repo);
    const duplicate = resolvedTask('duplicate');
    const reuse = await findPriorAnswerReuse(repo, duplicate, investigate(duplicate));
    expect(reuse).not.toBeNull();
    repo.seedRecentTurns('conversation-1', [{
      messageId: 'assistant-source', role: 'assistant', content: '被改写的消息', createdAt: ISO,
    }]);
    await expect(loadReusableFinalAnswer(repo, duplicate, reuse!)).resolves.toBeNull();
  });
});
