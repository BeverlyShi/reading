/**
 * workflowMachine.test.ts — 状态机层：遗留 v1 数据的 summarizing_evidence 兜底实机流转
 * （BEV-364 P5；BEV-375 收窄）
 *
 * BEV-375：v1 answering（compose）/reviewing/repairing 三个状态已删除，recovery.ts 不再
 * 回放这三个已下线阶段的中间进度——遗留 v1 research 结果统一收口到 summarizing_evidence
 * （见 recovery.ts recoverAnswer() 头注释）。本文件从该状态直接起步（借道 recovery 输入），
 * 覆盖 fallback 的两种落地结果：
 *  - 有可展示证据（含全 inconclusive 但挂着证据的场景）→ 落 'partial'；
 *  - findings 与 evidenceLedger 都空（NoFallbackEvidenceError）→ 落 'failed'，
 *    failure 可重试且 message 如实说明"没有可用于降级摘要的证据"。
 * 不重复覆盖 probe/research 的路由——那些已有各自模块的单测。
 */
import { describe, expect, it } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { createAgentWorkflowMachine } from '../workflowMachine';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION, type ResearchPhaseResult } from '../protocol';
import { noopAgentEventSink, type AgentWorkflowServices } from '../services';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { frozenTask } from '../testing/fixtures';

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

/** summarizeEvidence actor 只读 research operation，不依赖任何 compose/review 中间产物 */
async function seedSummarizingEvidence(
  repo: InMemoryAgentRepository,
  taskId: string,
  research: ResearchPhaseResult,
) {
  await repo.saveTask(frozenTask(taskId));
  const id = operationId(taskId, 'research', 0);
  await repo.claimOperation(
    {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: id,
      idempotencyKey: id,
      taskId,
      runId: `run-${taskId}`,
      phase: 'research',
      status: 'running',
      attempt: 0,
      updatedAt: 'now',
    },
    false,
  );
  await repo.completeOperation(id, research, 'now');
}

function notImplemented(name: string) {
  return () => { throw new Error(`unexpected call: ${name}`); };
}

/** summarizeEvidence 是纯代码渲染，不经过 services.answer——answer 桩全 notImplemented 即可 */
function servicesForFallback(repo: InMemoryAgentRepository): AgentWorkflowServices {
  return {
    probe: { probe: notImplemented('probe') },
    answer: {
      answerDirect: notImplemented('answerDirect'),
      finalize: notImplemented('finalize'),
    },
    repository: repo,
    eventSink: noopAgentEventSink,
    now: () => 'now',
  };
}

async function runFromSummarizingEvidence(services: AgentWorkflowServices, taskId: string) {
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: {
      taskId,
      recovery: { state: 'summarizing_evidence', probeAttempt: 0, repairCount: 1 },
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

describe('workflowMachine — summarizing_evidence（BEV-364；BEV-375 遗留恢复唯一收口）', () => {
  it('遗留 v1 research 结果有可展示证据 → 落 partial（不是 failed）', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-success';
    await seedSummarizingEvidence(repo, taskId, researchWithFindings('supported'));

    const snapshot = await runFromSummarizingEvidence(servicesForFallback(repo), taskId);
    expect(snapshot.value).toBe('partial');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(taskId, 'fallback', 0));
  });

  it('findings 全 inconclusive 但有证据 → 仍落 partial', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-inconclusive';
    await seedSummarizingEvidence(repo, taskId, researchWithFindings('inconclusive'));

    const snapshot = await runFromSummarizingEvidence(servicesForFallback(repo), taskId);
    expect(snapshot.value).toBe('partial');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(taskId, 'fallback', 0));
  });

  it('fallback 没有任何可摘证据 → 落 failed，failure 如实说明真实失败点', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-empty';
    await seedSummarizingEvidence(repo, taskId, researchWithFindings('empty'));

    const snapshot = await runFromSummarizingEvidence(servicesForFallback(repo), taskId);
    expect(snapshot.value).toBe('failed');

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('failed');
    expect(terminal?.failure?.code).toBe('validation_failed');
    expect(terminal?.failure?.retryable).toBe(true);
    expect(terminal?.failure?.message).toBe('回答两轮审查未通过，且研究结果里没有可用于降级摘要的证据');
  });
});
