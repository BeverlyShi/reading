/**
 * workflowMachine.test.ts — 状态机层：Review 兜底分支的实机流转（BEV-364 P5）
 *
 * 覆盖 workflowMachine.ts 新增的 summarizing_evidence 分支：
 *  - 第二次 review 未通过 → 不再直接进 failing，先进 summarizing_evidence；
 *    fallback 有可展示证据时最终落 'partial'（不是 'failed'）。
 *  - findings 全 inconclusive 但有证据时兜底仍成立 → 落 'partial'；
 *  - findings 与 evidenceLedger 都空（NoFallbackEvidenceError）→ 落 'failed'，
 *    failure 可重试且 message 如实说明"没有可用于降级摘要的证据"。
 *
 * 从 'reviewing' 状态直接起步（借道 recovery 输入），不重复覆盖 probe/research 的路由——
 * 那些已有各自模块的单测。研究/编排前置操作（research、repair 草稿）预先写入仓库。
 */
import { describe, expect, it } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { createAgentWorkflowMachine } from '../workflowMachine';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION, type ResearchPhaseResult } from '../protocol';
import { noopAgentEventSink, type AgentWorkflowServices } from '../services';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { answerDraft, finalAnswer, frozenTask } from '../testing/fixtures';

const bookEvidence = {
  id: 'ev:q1:res:book:c1',
  questionId: 'q1',
  sourceType: 'book' as const,
  claim: 'claim',
  relation: 'supports' as const,
  bookRef: 'book:b-1',
  bookTitle: '活着',
  quote: 'quote',
  locator: { cfiStart: 'epubcfi(/6/4!/4/2)' },
};

/** 'empty' = findings 与 evidenceLedger 都空，兜底摘要拿不出任何东西 */
function researchWithFindings(status: 'supported' | 'inconclusive' | 'empty'): ResearchPhaseResult {
  const evidenceLedger = status === 'empty' ? [] : [bookEvidence];
  const findings = status === 'empty'
    ? []
    : [{
        questionId: 'q1',
        researchQuestion: '问题？',
        status,
        conclusion: status === 'supported' ? '结论' : '现有材料不足以下结论',
        evidenceIds: [bookEvidence.id],
      }];
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'completed',
    output: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      task: {
        resolvedQuestion: 'q',
        resolvedScope: [],
        sourceConstraint: { mode: 'none' },
        answerRequirements: [],
      },
      findings,
      evidenceLedger,
      coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
    },
  };
}

async function seedReviewingAtRepairLimit(
  repo: InMemoryAgentRepository,
  taskId: string,
  research: ResearchPhaseResult,
) {
  await repo.saveTask(frozenTask(taskId));
  const seed = async (id: string, phase: 'research' | 'answer', result: unknown) => {
    await repo.claimOperation(
      {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        operationId: id,
        idempotencyKey: id,
        taskId,
        runId: `run-${taskId}`,
        phase,
        status: 'running',
        attempt: 0,
        updatedAt: 'now',
      },
      false,
    );
    await repo.completeOperation(id, result, 'now');
  };
  await seed(operationId(taskId, 'research', 0), 'research', research);
  await seed(operationId(taskId, 'repair', 0), 'answer', answerDraft);
}

/** repairCount 0 起步：只有 compose 草稿，尚未 repair（用于 advisory 直接交付路径） */
async function seedReviewingFresh(
  repo: InMemoryAgentRepository,
  taskId: string,
  research: ResearchPhaseResult,
) {
  await repo.saveTask(frozenTask(taskId));
  const seed = async (id: string, phase: 'research' | 'answer', result: unknown) => {
    await repo.claimOperation(
      {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        operationId: id,
        idempotencyKey: id,
        taskId,
        runId: `run-${taskId}`,
        phase,
        status: 'running',
        attempt: 0,
        updatedAt: 'now',
      },
      false,
    );
    await repo.completeOperation(id, result, 'now');
  };
  await seed(operationId(taskId, 'research', 0), 'research', research);
  await seed(operationId(taskId, 'compose', 0), 'answer', answerDraft);
}

function notImplemented(name: string) {
  return () => { throw new Error(`unexpected call: ${name}`); };
}

function servicesWithFailingReview(repo: InMemoryAgentRepository): AgentWorkflowServices {
  return {
    probe: { probe: notImplemented('probe') },
    research: { research: notImplemented('research') },
    answer: {
      answerDirect: notImplemented('answerDirect'),
      compose: notImplemented('compose'),
      finalize: notImplemented('finalize'),
      review: async () => ({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        passed: false,
        issues: [{ code: 'unsupported_claim', message: '仍未通过' }],
      }),
      repair: notImplemented('repair'),
    },
    repository: repo,
    eventSink: noopAgentEventSink,
    now: () => 'now',
  };
}

/** advisory-only：review 只返回质量组 issue（missing_finding），repair 绝不能被调用 */
function servicesWithAdvisoryReview(repo: InMemoryAgentRepository): AgentWorkflowServices {
  return {
    probe: { probe: notImplemented('probe') },
    research: { research: notImplemented('research') },
    answer: {
      answerDirect: notImplemented('answerDirect'),
      compose: notImplemented('compose'),
      finalize: async () => finalAnswer('complete'),
      review: async () => ({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        passed: false,
        issues: [{ code: 'overstated_coverage', message: '质量问题，不该弄死 run' }],
      }),
      repair: notImplemented('repair'),
    },
    repository: repo,
    eventSink: noopAgentEventSink,
    now: () => 'now',
  };
}

async function runFromReviewing(
  services: AgentWorkflowServices,
  taskId: string,
  repairCount = 1,
) {
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: {
      taskId,
      recovery: { state: 'reviewing', probeAttempt: 0, repairCount },
      recover: false,
    },
  });
  actor.start();
  const snapshot = await waitFor(
    actor,
    s => s.value === 'partial' || s.value === 'failed' || s.value === 'completed',
    { timeout: 2000 },
  );
  return snapshot;
}

describe('workflowMachine — summarizing_evidence（BEV-364）', () => {
  it('第二次 review 未通过，fallback 有可展示证据 → 落 partial（不是 failed）', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-success';
    await seedReviewingAtRepairLimit(repo, taskId, researchWithFindings('supported'));

    const snapshot = await runFromReviewing(servicesWithFailingReview(repo), taskId);
    expect(snapshot.value).toBe('partial');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(taskId, 'fallback', 0));
  });

  it('findings 全 inconclusive 但有证据 → 仍落 partial', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-inconclusive';
    await seedReviewingAtRepairLimit(repo, taskId, researchWithFindings('inconclusive'));

    const snapshot = await runFromReviewing(servicesWithFailingReview(repo), taskId);
    expect(snapshot.value).toBe('partial');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(taskId, 'fallback', 0));
  });

  it('fallback 没有任何可摘证据 → 落 failed，failure 如实说明真实失败点', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-empty';
    await seedReviewingAtRepairLimit(repo, taskId, researchWithFindings('empty'));

    const snapshot = await runFromReviewing(servicesWithFailingReview(repo), taskId);
    expect(snapshot.value).toBe('failed');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('failed');
    expect(terminal?.failure?.code).toBe('validation_failed');
    expect(terminal?.failure?.retryable).toBe(true);
    expect(terminal?.failure?.message).toBe('回答两轮审查未通过，且研究结果里没有可用于降级摘要的证据');
  });
});

describe('workflowMachine — advisory issue 直接交付（BEV-366）', () => {
  it('review 只剩 advisory（质量组）→ 照常 finalize 交付，不消耗 repair、不进兜底', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-advisory-deliver';
    await seedReviewingFresh(repo, taskId, researchWithFindings('supported'));

    // repairCount 0：第一轮 review 只返回 advisory issue。repair 桩是 notImplemented，
    // 若被调用会抛错让测试失败——以此断言"advisory 不触发 repair"。
    const snapshot = await runFromReviewing(servicesWithAdvisoryReview(repo), taskId, 0);
    expect(snapshot.value).toBe('completed');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('completed');
    expect(terminal?.outputRef).toBe(operationId(taskId, 'finalize', 0));
  });
});
