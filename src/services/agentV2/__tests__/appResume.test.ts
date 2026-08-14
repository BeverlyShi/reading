/**
 * appResume.test.ts — 断点恢复编排的两条纪律
 *
 *  1. 续跑判据只在**确定查不到**会话行时跳过。sessionExists 一律 false 的老口径下，一次瞬时的
 *     锁冲突就会让会话行明明健在的任务被永久跳过——既不续跑、也不落终态、也不写任何说明，
 *     用户看到的是一个永远没人回答的问题（旧判据是纯内存比较，没有这个失败模式）。
 *  2. 恢复出来的 assistant 消息要与提问消息带同一份冻结范围（P0-2 只覆盖了 appEntry 的正常
 *     交付路径），否则这些答案与旧结论落进全局桶，每轮跨主题注入。
 *
 * 桩法同 appEntryScope.test.ts：桩掉 controller 与 conversationStore / sessionStore，
 * 由测试直接触发终态事件。appResume 模块级的 hasResumed 只允许跑一次，故每例 resetModules 重导。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type FrozenTask,
  type MemoryScope,
} from '../protocol';
import type { AgentWorkflowServices } from '../services';

const USER_SCOPE: MemoryScope = { topicIds: ['proj_7'], bookIds: [] };
const NOW = '2026-08-12T00:00:00.000Z';

const sessionStoreMocks = vi.hoisted(() => ({
  ensureDefaultSession: vi.fn(async () => {}),
  sessionExists: vi.fn(async (_id: string): Promise<boolean | 'unknown'> => true),
}));
vi.mock('../persistence/sessionStore', () => sessionStoreMocks);

const conversationStoreMocks = vi.hoisted(() => ({
  saveMessage: vi.fn(async (
    _conversationId: string,
    _role: 'user' | 'assistant',
    _content: string,
    id?: string,
  ) => id ?? 'a-resume'),
  loadMessageScopes: vi.fn(async (_conversationId: string, ids: string[]) =>
    new Map(ids.map(id => [id, { topicIds: ['proj_7'], bookIds: [] }]))),
  setMessageScope: vi.fn(async (
    _conversationId: string,
    _messageId: string,
    _scope: MemoryScope,
  ) => {}),
}));
vi.mock('../persistence/conversationStore', () => conversationStoreMocks);

const priorAnswerMock = vi.hoisted(() => ({
  recordTrustedPriorAnswer: vi.fn(async (_input: { assistantMessageId: string; scope?: MemoryScope }) => {}),
}));
vi.mock('../summary', async (orig) => ({
  ...await orig<typeof import('../summary')>(),
  ...priorAnswerMock,
}));

/** 摘要维护是 fire-and-forget 的真实链路，恢复测试不该被它拖去碰库 */
vi.mock('../appEntry', async (orig) => ({
  ...await orig<typeof import('../appEntry')>(),
  triggerSummaryMaintenance: vi.fn(),
}));

const controllerState = vi.hoisted(() => ({
  resumed: [] as string[],
  onResume: null as null | ((services: AgentWorkflowServices, taskId: string) => Promise<void>),
}));

vi.mock('../controller', () => ({
  resumeAgentTask: vi.fn(async (services: AgentWorkflowServices, taskId: string) => {
    controllerState.resumed.push(taskId);
    await controllerState.onResume?.(services, taskId);
    return {
      taskId,
      getState: () => 'running',
      subscribe: () => () => {},
      resolveDecision: () => {},
      cancel: () => {},
      stop: () => {},
    };
  }),
}));

import { InMemoryAgentRepository } from '../testing';
import type { ResumableAgentRepository } from '../appResume';

function unfinishedTask(): FrozenTask {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: 'task-1',
    runId: 'run-1',
    createdAt: '2026-08-11T23:00:00.000Z',
    request: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      requestId: 'req-1',
      conversationId: 'conv-1',
      userMessage: '这个主题里怎么说的？',
      runId: 'run-1',
      createdAt: '2026-08-11T23:00:00.000Z',
      userMessageId: 'u-1',
    },
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: null,
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
      evidenceGoal: 'relevance',
    },
  };
}

async function runResume(repository: ResumableAgentRepository) {
  vi.resetModules();
  const { resumeUnfinishedAgentTasks } = await import('../appResume');
  return resumeUnfinishedAgentTasks({
    repository,
    buildServices: (repo, eventSink) => ({ repository: repo, eventSink }) as AgentWorkflowServices,
    now: () => NOW,
  });
}

async function seededRepository(): Promise<ResumableAgentRepository> {
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(unfinishedTask());
  return repository;
}

beforeEach(() => {
  controllerState.resumed = [];
  controllerState.onResume = null;
  sessionStoreMocks.sessionExists.mockClear();
  sessionStoreMocks.sessionExists.mockResolvedValue(true);
  for (const mock of Object.values(conversationStoreMocks)) mock.mockClear();
  priorAnswerMock.recordTrustedPriorAnswer.mockClear();
});

describe('续跑判据：查不到 ≠ 查不了', () => {
  it('会话行确定不存在 → 跳过，不续跑也不写任何消息', async () => {
    sessionStoreMocks.sessionExists.mockResolvedValue(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await runResume(await seededRepository());
    warn.mockRestore();

    expect(result).toMatchObject({ resumed: 0, expired: 0, failed: 0 });
    expect(controllerState.resumed).toEqual([]);
    expect(conversationStoreMocks.saveMessage).not.toHaveBeenCalled();
  });

  it('DB 读抛错（sessionExists 报 unknown）→ 不当成会话不存在，照常续跑', async () => {
    sessionStoreMocks.sessionExists.mockResolvedValue('unknown');
    controllerState.onResume = async (services, taskId) => {
      services.eventSink.emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        taskId,
        runId: 'run-1',
        timestamp: NOW,
        type: 'task_cancelled',
        terminalKind: 'cancelled',
      } satisfies AgentRuntimeEvent);
    };
    const result = await runResume(await seededRepository());

    expect(controllerState.resumed).toEqual(['task-1']);
    expect(result.resumed).toBe(1);
  });
});

describe('恢复路径的 assistant 范围盖章（P0-2 同款）', () => {
  it('恢复交付的答案带着与提问消息相同的范围，可信旧答案继承同一份', async () => {
    const repository = await seededRepository();
    controllerState.onResume = async (services, taskId) => {
      await services.repository.claimOperation({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        operationId: 'op-1',
        idempotencyKey: 'op-1',
        taskId,
        runId: 'run-1',
        phase: 'research',
        status: 'running',
        attempt: 0,
        updatedAt: NOW,
      }, false);
      await services.repository.completeOperation('op-1', {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        body: '恢复出来的答案',
        evidenceIds: [],
        evidence: [],
        coverage: 'complete',
      }, NOW);
      await services.repository.saveTerminalState({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        taskId,
        runId: 'run-1',
        kind: 'completed',
        completedAt: NOW,
        outputRef: 'op-1',
      });
      services.eventSink.emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        taskId,
        runId: 'run-1',
        timestamp: NOW,
        type: 'task_completed',
        terminalKind: 'completed',
      } satisfies AgentRuntimeEvent);
    };

    const result = await runResume(repository);

    expect(result.resumed).toBe(1);
    // 范围读回来的就是提问消息那一份，盖在刚落库的 assistant 消息上
    expect(conversationStoreMocks.loadMessageScopes).toHaveBeenCalledWith('conv-1', ['u-1']);
    const stamped = conversationStoreMocks.setMessageScope.mock.calls;
    expect(stamped).toHaveLength(1);
    expect(stamped[0][1]).toBe('a-resume');
    expect(stamped[0][2]).toEqual(USER_SCOPE);
    expect(priorAnswerMock.recordTrustedPriorAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ assistantMessageId: 'a-resume', scope: USER_SCOPE }),
    );
  });

  it('终态说明（取消 / 失败）这条 assistant 消息同样盖章', async () => {
    controllerState.onResume = async (services, taskId) => {
      services.eventSink.emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        taskId,
        runId: 'run-1',
        timestamp: NOW,
        type: 'task_cancelled',
        terminalKind: 'cancelled',
      } satisfies AgentRuntimeEvent);
    };
    await runResume(await seededRepository());

    expect(conversationStoreMocks.saveMessage).toHaveBeenCalledWith(
      'conv-1', 'assistant', '本次任务已取消。', undefined, undefined, 'shelf',
    );
    const stamped = conversationStoreMocks.setMessageScope.mock.calls;
    expect(stamped).toHaveLength(1);
    expect(stamped[0][2]).toEqual(USER_SCOPE);
  });
});
