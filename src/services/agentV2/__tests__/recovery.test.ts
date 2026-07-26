/**
 * recovery.test.ts — 断点恢复路由，聚焦 BEV-364 新增的兜底分支（P5）
 *
 * 覆盖：第二次 review 未通过、fallback 操作尚未完成 → summarizing_evidence；
 * fallback 操作已完成 → completing（outputRef 指向 fallback 操作，coverage 取 fallback 结果）。
 */
import { describe, expect, it } from 'vitest';
import { deriveRecoveryPlan } from '../recovery';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { frozenTask, investigateDecision, completedResearch, failedValidation, answerDraft, finalAnswer } from '../testing/fixtures';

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

async function seedUpToSecondReviewFailed(repo: InMemoryAgentRepository, taskId: string) {
  await repo.saveTask(frozenTask(taskId));
  await seed(repo, taskId, 'probe', operationId(taskId, 'probe', 0), investigateDecision);
  await seed(repo, taskId, 'research', operationId(taskId, 'research', 0), completedResearch('complete'));
  await seed(repo, taskId, 'answer', operationId(taskId, 'compose', 0), answerDraft);
  await seed(repo, taskId, 'review', operationId(taskId, 'review', 0), failedValidation);
  await seed(repo, taskId, 'answer', operationId(taskId, 'repair', 0), answerDraft);
  await seed(repo, taskId, 'review', operationId(taskId, 'review', 1), failedValidation);
}

describe('deriveRecoveryPlan — 兜底分支（BEV-364）', () => {
  it('第二次 review 未通过、fallback 操作尚未完成 → summarizing_evidence', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-pending';
    await seedUpToSecondReviewFailed(repo, taskId);

    const plan = await deriveRecoveryPlan(repo, taskId);
    expect(plan).toEqual({
      state: 'summarizing_evidence',
      probeAttempt: 0,
      repairCount: 1,
      coverage: 'complete',
    });
  });

  it('fallback 操作已完成 → completing，outputRef 指向 fallback 操作，coverage 取 fallback 结果', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-fallback-done';
    await seedUpToSecondReviewFailed(repo, taskId);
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
