/**
 * recovery.test.ts — 断点恢复路由，聚焦 v1 遗留数据的恢复映射（BEV-364 P5；BEV-375 收口）
 *
 * BEV-375：v1 固定阶段链（compose/review/repair）下线后，recoverAnswer() 不再回放这三个
 * 已删除阶段的中间进度，只看两个终点 operation：
 *  - research completed（v1 形状）+ finalize/fallback 均未完成 → summarizing_evidence；
 *  - finalize 已完成 → completing（outputRef 指向 finalize 操作）；
 *  - fallback 已完成 → completing（outputRef 指向 fallback 操作）。
 * 另覆盖 research operation 未完成时的恢复目标（researching——工作流层面重新以
 * researcherLoop 跑研究，见 recovery.ts recoverAfterResearch() 头注释）。
 */
import { describe, expect, it } from 'vitest';
import { deriveRecoveryPlan } from '../recovery';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { frozenTask, investigateDecision, completedResearch, finalAnswer } from '../testing/fixtures';

async function seed(repo: InMemoryAgentRepository, taskId: string, phase: 'probe' | 'research' | 'answer' | 'review', id: string, result: unknown) {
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
}

async function seedInvestigate(repo: InMemoryAgentRepository, taskId: string) {
  await repo.saveTask(frozenTask(taskId));
  await seed(repo, taskId, 'probe', operationId(taskId, 'probe', 0), investigateDecision);
}

describe('deriveRecoveryPlan — v1 遗留研究结果恢复（BEV-375）', () => {
  it('research operation 未完成 → researching（工作流层面重新以 researcherLoop 跑研究）', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-research-pending';
    await seedInvestigate(repo, taskId);

    const plan = await deriveRecoveryPlan(repo, taskId);
    expect(plan).toEqual({ state: 'researching', probeAttempt: 0, repairCount: 0 });
  });

  it('v1 research completed，finalize/fallback 均未完成 → summarizing_evidence（不再回放 compose/review/repair）', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-pending';
    await seedInvestigate(repo, taskId);
    await seed(repo, taskId, 'research', operationId(taskId, 'research', 0), completedResearch('complete'));

    const plan = await deriveRecoveryPlan(repo, taskId);
    expect(plan).toEqual({
      state: 'summarizing_evidence',
      probeAttempt: 0,
      repairCount: 1,
      coverage: 'complete',
    });
  });

  it('v1 finalize 操作已完成 → completing，outputRef 指向 finalize 操作，coverage 取 finalize 结果', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-finalize-done';
    await seedInvestigate(repo, taskId);
    await seed(repo, taskId, 'research', operationId(taskId, 'research', 0), completedResearch('complete'));
    const finalizeId = operationId(taskId, 'finalize', 0);
    await seed(repo, taskId, 'answer', finalizeId, finalAnswer('complete'));

    const plan = await deriveRecoveryPlan(repo, taskId);
    expect(plan).toEqual({
      state: 'completing',
      probeAttempt: 0,
      repairCount: 1,
      coverage: 'complete',
      outputRef: finalizeId,
    });
  });

  it('fallback 操作已完成 → completing，outputRef 指向 fallback 操作，coverage 取 fallback 结果', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-done';
    await seedInvestigate(repo, taskId);
    await seed(repo, taskId, 'research', operationId(taskId, 'research', 0), completedResearch('complete'));
    const fallbackId = operationId(taskId, 'fallback', 0);
    await seed(repo, taskId, 'answer', fallbackId, finalAnswer('partial'));

    const plan = await deriveRecoveryPlan(repo, taskId);
    expect(plan).toEqual({
      state: 'completing',
      probeAttempt: 0,
      repairCount: 1,
      coverage: 'partial',
      outputRef: fallbackId,
    });
  });
});
