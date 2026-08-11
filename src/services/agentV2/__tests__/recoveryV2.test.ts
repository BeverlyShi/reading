/**
 * recoveryV2.test.ts — investigate 分支的断点恢复（硬切阶段 4 重写）
 *
 * 旧版覆盖的是 research → answer_gate → answer_repair → finalize/fallback 的多段回溯；
 * 那条链已随 Gate/Compose 管线整体拆除。agent 循环只有一个幂等 operation
 * （`taskId:agent:probeAttempt`），恢复因而只有两个分支：没完成 → 整轮重跑（agent_running），
 * 完成了 → 回放它的 FinalAnswer 直投 completing。
 *
 * 直接测 deriveRecoveryPlan，不经状态机/actor：只预置 operations 表，断言路由结果。
 */
import { describe, expect, it } from 'vitest';
import { deriveRecoveryPlan } from '../recovery';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { finalAnswer, frozenTask, investigateDecision, directDecision } from '../testing/fixtures';

const TASK_ID = 'task-v2-recovery';

async function seed(
  repo: InMemoryAgentRepository,
  taskId: string,
  phase: 'probe' | 'research' | 'answer',
  id: string,
  result: unknown,
) {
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

async function repoWithProbe(decision: unknown = investigateDecision) {
  const repo = new InMemoryAgentRepository();
  await repo.saveTask(frozenTask(TASK_ID));
  await seed(repo, TASK_ID, 'probe', operationId(TASK_ID, 'probe', 0), decision);
  return repo;
}

describe('deriveRecoveryPlan — agent 循环', () => {
  it('agent operation 未完成 → 整轮重跑', async () => {
    const repo = await repoWithProbe();

    expect(await deriveRecoveryPlan(repo, TASK_ID)).toEqual({
      state: 'agent_running',
      probeAttempt: 0,
    });
  });

  it('agent operation 已完成 → 直投 completing，coverage/outputRef 取自回放结果', async () => {
    const repo = await repoWithProbe();
    const agentId = operationId(TASK_ID, 'agent', 0);
    await seed(repo, TASK_ID, 'research', agentId, finalAnswer('partial'));

    expect(await deriveRecoveryPlan(repo, TASK_ID)).toEqual({
      state: 'completing',
      probeAttempt: 0,
      coverage: 'partial',
      outputRef: agentId,
    });
  });

  it('probe 未完成时不看 agent operation', async () => {
    const repo = new InMemoryAgentRepository();
    await repo.saveTask(frozenTask(TASK_ID));

    expect(await deriveRecoveryPlan(repo, TASK_ID)).toEqual({
      state: 'probing',
      probeAttempt: 0,
    });
  });

  it('direct 决策仍走 direct operation，不碰 agent 分支', async () => {
    const repo = await repoWithProbe(directDecision);

    expect(await deriveRecoveryPlan(repo, TASK_ID)).toEqual({
      state: 'answering_direct',
      probeAttempt: 0,
    });
  });

  it('终态已落库时直接回终态', async () => {
    const repo = await repoWithProbe();
    await repo.saveTerminalState({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      taskId: TASK_ID,
      runId: `run-${TASK_ID}`,
      kind: 'completed',
      outputRef: operationId(TASK_ID, 'agent', 0),
      completedAt: 'now',
    });

    expect(await deriveRecoveryPlan(repo, TASK_ID)).toMatchObject({
      state: 'completed',
      outputRef: operationId(TASK_ID, 'agent', 0),
    });
  });
});
