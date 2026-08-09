/**
 * priorAnswerReuse.stage0.test.ts — 阶段 0 第 8 项（方案 §3.9）
 *
 * 两条待修行为：
 *  1. web_required 的可信旧答案有时效性，不得被无限期复用（首版直接禁止，不做 TTL）；
 *  2. 复用链二次验真失败必须降级回正常研究，不能让任务硬失败。
 */

import { createActor, waitFor } from 'xstate';
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentTerminalState,
  type ConversationTurn,
  type FinalAnswer,
  type FrozenTask,
  type PersistedOperation,
  type ProbeDecision,
  type RollingSummary,
  type SourceConstraint,
} from '../protocol';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import { operationId } from '../operation';
import { recordTrustedPriorAnswer } from '../summary';
import {
  findPriorAnswerReuse,
  loadReusableFinalAnswer,
  type PriorAnswerReuse,
} from '../probe/priorAnswerReuse';
import { createAgentWorkflowMachine } from '../workflowMachine';
import { deriveRecoveryPlan } from '../recovery';
import type { AgentWorkflowServices } from '../services';

const ISO = '2026-08-09T00:00:00.000Z';
const CONVERSATION = 'conversation-1';

function resolvedTask(taskId: string, mode: SourceConstraint['mode']): FrozenTask {
  const task = frozenTask(taskId);
  return {
    ...task,
    request: { ...task.request, conversationId: CONVERSATION, userMessage: '甲的观点是什么' },
    contract: {
      ...task.contract,
      resolvedQuestion: '甲的观点是什么',
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:a', label: '甲' }],
      },
      sourceConstraint: { mode } as SourceConstraint,
      evidenceGoal: 'coverage',
      answerRequirements: [{ type: 'language', value: '中文' }],
    },
  };
}

function finalAnswer(): FinalAnswer {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: '已验证答案 [C 1]',
    coverage: 'complete',
    evidenceIds: ['e-1'],
    evidence: [{
      id: 'e-1', questionId: '', sourceType: 'web', claim: '证据', relation: 'supports',
      url: 'https://example.com', title: '来源', accessedAt: ISO, excerpt: '逐字材料',
    }],
  };
}

function completedFinalize(task: FrozenTask, result: FinalAnswer): PersistedOperation {
  const id = operationId(task.taskId, 'finalize', 0);
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: id,
    idempotencyKey: id,
    taskId: task.taskId,
    runId: task.runId,
    phase: 'answer',
    status: 'completed',
    attempt: 0,
    result,
    updatedAt: ISO,
  };
}

function terminal(task: FrozenTask, operation: PersistedOperation): AgentTerminalState {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: task.taskId,
    runId: task.runId,
    kind: 'completed',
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

/** 造一条完整可信链：source 任务的 finalize operation + completed 终态 + 落地 assistant 消息 + summary 记录 */
async function seedTrustedSource(
  repo: InMemoryAgentRepository,
  mode: SourceConstraint['mode'],
): Promise<{ source: FrozenTask; reuse: PriorAnswerReuse }> {
  const source = resolvedTask('source', mode);
  const final = finalAnswer();
  const op = completedFinalize(source, final);
  await repo.saveTask(source);
  await repo.claimOperation({ ...op, status: 'running', result: undefined }, false);
  await repo.completeOperation(op.operationId, final, ISO);
  await repo.saveTerminalState(terminal(source, op));
  repo.seedRecentTurns(CONVERSATION, [{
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
  const trusted = summary!.state.priorAnswers[0];
  return {
    source,
    reuse: {
      taskIdentityKey: trusted.taskIdentityKey!,
      sourceTaskId: trusted.sourceTaskId!,
      messageRef: trusted.messageRef,
      outputRef: trusted.outputRef!,
    },
  };
}

describe('web_required 不复用旧答案', () => {
  it('查找与二次验真两处都拒绝', async () => {
    const repo = new InMemoryAgentRepository();
    const { reuse } = await seedTrustedSource(repo, 'web_required');
    const duplicate = resolvedTask('duplicate', 'web_required');
    expect(reuse.taskIdentityKey).toBeTruthy();
    expect(await findPriorAnswerReuse(repo, duplicate, investigate(duplicate))).toBeNull();
    // 旧 summary 里可能已存有 web_required 的复用记录，load 侧同样要拒（纵深防御）
    expect(await loadReusableFinalAnswer(repo, duplicate, reuse)).toBeNull();
  });

  it.each(['book_only', 'none'] as const)('%s 行为不变，仍可复用', async mode => {
    const repo = new InMemoryAgentRepository();
    const { reuse } = await seedTrustedSource(repo, mode);
    const duplicate = resolvedTask('duplicate', mode);
    expect(await findPriorAnswerReuse(repo, duplicate, investigate(duplicate))).toEqual(reuse);
    expect(await loadReusableFinalAnswer(repo, duplicate, reuse)).toEqual(finalAnswer());
  });
});

/** 复用链在 probe 命中之后失效：第二次读落地消息时内容已被改写 */
function breakChainAfterFirstCheck(repo: InMemoryAgentRepository): void {
  const original = repo.loadTurnsByIdsForConversation.bind(repo);
  let checks = 0;
  repo.loadTurnsByIdsForConversation = async (conversationId: string, ids: string[]) => {
    checks += 1;
    const turns: ConversationTurn[] = await original(conversationId, ids);
    return checks === 1 ? turns : turns.map(turn => ({ ...turn, content: '被改写的消息' }));
  };
}

function loopStub(researcherLoop: { run: ReturnType<typeof vi.fn> }) {
  return { findSession: async () => null, ...researcherLoop };
}

describe('复用链二次验真失败降级回研究', () => {
  it('probe 命中复用但链已失效 → 走 researching，不落 failed', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTrustedSource(repo, 'book_only');
    const current = resolvedTask('duplicate', 'book_only');
    await repo.saveTask(current);
    breakChainAfterFirstCheck(repo);

    const run = vi.fn(async () => ({
      kind: 'blocked' as const,
      reasonCode: 'budget_exhausted',
      message: '预算耗尽',
      retryable: false,
      researchSessionId: 'session-1',
    }));
    const answerDirect = vi.fn(async () => { throw new Error('must not call answer model'); });
    const services = {
      repository: repo,
      eventSink: { emit: () => {} },
      now: () => ISO,
      probe: { probe: async () => investigate(current) },
      answer: { answerDirect, finalize: vi.fn() },
      researcherLoop: loopStub({ run }),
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
    // blocked 是研究桩自己的结论——能到这里就说明降级后确实跑了研究环，而不是 failed
    expect(snapshot.value).toBe('blocked');
    expect(run).toHaveBeenCalledTimes(1);
    expect(answerDirect).not.toHaveBeenCalled();
    // 失效的 direct operation 不得留下 completed 结果
    expect((await repo.loadOperation(operationId('duplicate', 'direct', 0)))?.status)
      .not.toBe('completed');
  });

  it('崩溃恢复：带 reusedPriorAnswer 的 investigate 任务恢复到 researching，不重进 answering_direct', async () => {
    const repo = new InMemoryAgentRepository();
    const { reuse } = await seedTrustedSource(repo, 'book_only');
    const current = resolvedTask('duplicate', 'book_only');
    await repo.saveTask(current);
    const probeId = operationId(current.taskId, 'probe', 0);
    const decision = { ...investigate(current), reusedPriorAnswer: reuse };
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: probeId,
      idempotencyKey: probeId,
      taskId: current.taskId,
      runId: current.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: ISO,
    }, false);
    await repo.completeOperation(probeId, decision, ISO);

    // recovery.ts 只对 kind==='direct' 回溯 direct operation，investigate 一律走研究回溯——
    // 复用链在崩溃期间失效的会话恢复后天然重新研究，无需额外降级接线。
    const plan = await deriveRecoveryPlan(repo, current.taskId);
    expect(plan.state).toBe('researching');
  });

  it('direct 决策的作答失败仍走 failing，降级范围不扩大', async () => {
    const repo = new InMemoryAgentRepository();
    const current = resolvedTask('direct-task', 'book_only');
    await repo.saveTask(current);
    const direct: ProbeDecision = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'direct',
      resolvedQuestion: current.contract.resolvedQuestion!,
      resolvedScope: current.contract.resolvedScope as Extract<typeof current.contract.resolvedScope, { status: 'resolved' }>,
      sourceConstraint: current.contract.sourceConstraint,
      basis: 'conversation',
    };
    const run = vi.fn(async () => { throw new Error('must not run research'); });
    const services = {
      repository: repo,
      eventSink: { emit: () => {} },
      now: () => ISO,
      probe: { probe: async () => direct },
      answer: {
        answerDirect: async () => { throw new Error('answer model exploded'); },
        finalize: vi.fn(),
      },
      researcherLoop: loopStub({ run }),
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
    expect(snapshot.value).toBe('failed');
    expect(run).not.toHaveBeenCalled();
  });
});
