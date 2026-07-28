/**
 * terminalActor.test.ts — 终态持久化失败兜底（agentV2-问题修复计划 批次A #2）
 *
 * 问题：sendMessageV2 只靠 eventSink 收到终态事件才 resolve；persistTerminalState 原先
 * 对 kind='failed'/'cancelled' 也是 saveTerminalState 失败就直接抛错——事件永远发不出去，
 * UI 永久挂起。修复：failed/cancelled 落库失败时照常发事件（消息里如实追加落库失败提示），
 * 状态机借道 workflowMachine.ts 的 failing/cancelling onError 兜底也总能到final。
 *
 * completed/partial/blocked 三种终态保留原样抛错（outputRef 是读取回答内容的唯一路标，
 * 不能假装成功交付一个读不到内容的终态）——不在本文件重复覆盖，行为未变。
 */
import { describe, expect, it } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { createAgentWorkflowMachine } from '../workflowMachine';
import type { AgentRuntimeEvent, AgentTerminalState } from '../protocol';
import type { AgentWorkflowServices } from '../services';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { frozenTask } from '../testing/fixtures';

/** saveTerminalState 恒抛错的仓库——模拟落库失败（例如 SQLite 写入异常） */
class SaveTerminalStateFailingRepository extends InMemoryAgentRepository {
  async saveTerminalState(_terminal: AgentTerminalState): Promise<void> {
    throw new Error('模拟落库失败：磁盘写入异常');
  }
}

function notImplemented(name: string) {
  return () => { throw new Error(`unexpected call: ${name}`); };
}

function servicesWithCapturedEvents(repo: InMemoryAgentRepository) {
  const events: AgentRuntimeEvent[] = [];
  const services: AgentWorkflowServices = {
    probe: { probe: notImplemented('probe') },
    answer: {
      answerDirect: notImplemented('answerDirect'),
      finalize: notImplemented('finalize'),
    },
    repository: repo,
    eventSink: { emit: (event) => { events.push(event); } },
    now: () => 'now',
  };
  return { services, events };
}

describe('persistTerminalState — 终态落库失败兜底（failed/cancelled 照常发事件）', () => {
  it('failing：saveTerminalState 抛错，仍发 task_failed 事件，状态机到达 failed', async () => {
    const repo = new SaveTerminalStateFailingRepository();
    const taskId = 'task-failing-persist-error';
    await repo.saveTask(frozenTask(taskId));
    const { services, events } = servicesWithCapturedEvents(repo);

    const machine = createAgentWorkflowMachine(services);
    const actor = createActor(machine, {
      input: {
        taskId,
        recovery: { state: 'failing', probeAttempt: 0, repairCount: 0 },
        recover: false,
      },
    });
    actor.start();
    const snapshot = await waitFor(actor, s => s.value === 'failed', { timeout: 2000 });
    expect(snapshot.value).toBe('failed');

    const failedEvents = events.filter(e => e.type === 'task_failed');
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0].type).toBe('task_failed');
    if (failedEvents[0].type === 'task_failed') {
      expect(failedEvents[0].failure.message).toContain('终态落库失败');
    }

    // 落库确实失败了（InMemory 抛错，没有写入）——终态事件是唯一的交付渠道
    expect(await repo.loadTerminalState(taskId)).toBeNull();
  });

  it('cancelling：saveTerminalState 抛错，仍发 task_cancelled 事件，状态机到达 cancelled', async () => {
    const repo = new SaveTerminalStateFailingRepository();
    const taskId = 'task-cancelling-persist-error';
    await repo.saveTask(frozenTask(taskId));
    const { services, events } = servicesWithCapturedEvents(repo);

    const machine = createAgentWorkflowMachine(services);
    const actor = createActor(machine, {
      input: {
        taskId,
        recovery: { state: 'awaiting_clarification', probeAttempt: 0, repairCount: 0 },
        recover: false,
      },
    });
    actor.start();
    // awaiting_clarification 只等事件，不跑任何 actor —— 送 CANCEL 触发 cancelling
    actor.send({ type: 'CANCEL' });
    const snapshot = await waitFor(actor, s => s.value === 'cancelled', { timeout: 2000 });
    expect(snapshot.value).toBe('cancelled');

    const cancelledEvents = events.filter(e => e.type === 'task_cancelled');
    expect(cancelledEvents).toHaveLength(1);

    expect(await repo.loadTerminalState(taskId)).toBeNull();
  });

  it('failing：saveTerminalState 正常时行为不变（落库成功 + 事件消息不含兜底提示）', async () => {
    const repo = new InMemoryAgentRepository();
    const taskId = 'task-failing-persist-ok';
    await repo.saveTask(frozenTask(taskId));
    const { services, events } = servicesWithCapturedEvents(repo);

    const machine = createAgentWorkflowMachine(services);
    const actor = createActor(machine, {
      input: {
        taskId,
        recovery: { state: 'failing', probeAttempt: 0, repairCount: 0 },
        recover: false,
      },
    });
    actor.start();
    const snapshot = await waitFor(actor, s => s.value === 'failed', { timeout: 2000 });
    expect(snapshot.value).toBe('failed');

    const failedEvents = events.filter(e => e.type === 'task_failed');
    expect(failedEvents).toHaveLength(1);
    if (failedEvents[0].type === 'task_failed') {
      expect(failedEvents[0].failure.message).not.toContain('终态落库失败');
    }

    const terminal = await repo.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('failed');
  });
});
