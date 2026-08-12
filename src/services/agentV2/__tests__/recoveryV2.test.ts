/** 单一 agent loop 的断点恢复：未完成重跑，已完成回放，终态优先。 */
import { describe, expect, it } from 'vitest';
import { deriveRecoveryPlan } from '../recovery';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { finalAnswer, frozenTask } from '../testing/fixtures';

const TASK_ID = 'task-v2-recovery';

async function repoWithTask() {
  const repo = new InMemoryAgentRepository();
  await repo.saveTask(frozenTask(TASK_ID));
  return repo;
}

async function completeAgent(repo: InMemoryAgentRepository) {
  const id = operationId(TASK_ID, 'agent');
  await repo.claimOperation({
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: id,
    idempotencyKey: id,
    taskId: TASK_ID,
    runId: `run-${TASK_ID}`,
    phase: 'research',
    status: 'running',
    attempt: 0,
    updatedAt: 'now',
  }, false);
  await repo.completeOperation(id, finalAnswer('partial'), 'now');
  return id;
}

describe('deriveRecoveryPlan — 单一 agent loop', () => {
  it('agent operation 未完成或不存在 → 整轮重跑', async () => {
    const repo = await repoWithTask();
    expect(await deriveRecoveryPlan(repo, TASK_ID)).toEqual({ state: 'agent_running' });
  });

  it('agent operation 已完成 → 直投 completing', async () => {
    const repo = await repoWithTask();
    const agentId = await completeAgent(repo);
    expect(await deriveRecoveryPlan(repo, TASK_ID)).toEqual({
      state: 'completing',
      coverage: 'partial',
      outputRef: agentId,
    });
  });

  it('终态已落库时优先回终态', async () => {
    const repo = await repoWithTask();
    const agentId = await completeAgent(repo);
    await repo.saveTerminalState({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      taskId: TASK_ID,
      runId: `run-${TASK_ID}`,
      kind: 'completed',
      outputRef: agentId,
      completedAt: 'now',
    });
    expect(await deriveRecoveryPlan(repo, TASK_ID)).toMatchObject({
      state: 'completed',
      outputRef: agentId,
    });
  });
});
