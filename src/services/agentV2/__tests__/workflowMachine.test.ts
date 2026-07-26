/**
 * workflowMachine.test.ts — 状态机层：Review 兜底分支的实机流转（BEV-364 P5）
 *
 * 覆盖 workflowMachine.ts 新增的 summarizing_evidence 分支：
 *  - 第二次 review 未通过 → 不再直接进 failing，先进 summarizing_evidence；
 *    fallback 有可展示证据时最终落 'partial'（不是 'failed'）。
 *  - fallback 没有可展示证据（NoFallbackEvidenceError）→ 落 'failed'，failure 可重试。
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
import { answerDraft, frozenTask } from '../testing/fixtures';

function researchWithFindings(status: 'supported' | 'inconclusive'): ResearchPhaseResult {
  const evidenceLedger = status === 'supported'
    ? [{
        id: 'ev:q1:res:book:c1',
        questionId: 'q1',
        sourceType: 'book' as const,
        claim: 'claim',
        relation: 'supports' as const,
        bookRef: 'book:b-1',
        bookTitle: '活着',
        quote: 'quote',
        locator: { cfiStart: 'epubcfi(/6/4!/4/2)' },
      }]
    : [];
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
      findings: [{
        questionId: 'q1',
        researchQuestion: '问题？',
        status,
        conclusion: status === 'supported' ? '结论' : '现有材料不足以下结论',
        evidenceIds: status === 'supported' ? ['ev:q1:res:book:c1'] : [],
      }],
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

async function runFromReviewing(services: AgentWorkflowServices, taskId: string) {
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: {
      taskId,
      recovery: { state: 'reviewing', probeAttempt: 0, repairCount: 1 },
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

  it('fallback 没有可展示证据 → 落 failed，failure 可重试', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-empty';
    await seedReviewingAtRepairLimit(repo, taskId, researchWithFindings('inconclusive'));

    const snapshot = await runFromReviewing(servicesWithFailingReview(repo), taskId);
    expect(snapshot.value).toBe('failed');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('failed');
    expect(terminal?.failure?.code).toBe('validation_failed');
    expect(terminal?.failure?.retryable).toBe(true);
  });
});
