/**
 * appResume.test.ts — P2-7 应用启动断点恢复编排
 *
 * 桩法同 agentV2Workflow.recovery.test.ts：用 InMemoryAgentRepository + 桩 probe/answer
 * 驱动真实 controller/workflowMachine，只把 appResume.ts 的装配点（buildServices）与
 * conversationStore 的落库替换成可断言的桩。
 *
 * 「resume 续跑到终态」场景刻意选用 v1 探测→直答路由（probe 已完成、direct 未完成），
 * 不是计划文字里的「v2 作答闸门」路由——v2 Gate/Review actor（answerActorsV2.ts）直接读
 * persistence/registryStore 真实 DB，要在此单测里复现需要重量级 mock 一整套研究会话/证据
 * 查询，且 recoveryV2.test.ts 已完整覆盖该路由的推导判定。appResume 的编排逻辑（services
 * 注入点、终态事件落库、决策卡呈现）与恢复目标状态无关，direct 路由足以验证同样的行为面。
 *
 * 每个用例前 `vi.resetModules()` + 动态 import：appResume.ts 的 `hasResumed` 是模块级布尔
 * （防 HMR 重入），同一模块实例只会真正跑一次；重置模块注册表换取每个用例独立的防重入状态。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_V2_SCHEMA_VERSION, type FrozenTask } from '../protocol';
import { operationId } from '../operation';
import { InMemoryAgentRepository, directDecision, finalAnswer, frozenTask as baseFrozenTask } from '../testing';
import { GLOBAL_CONVERSATION_KEY } from '@/services/conversationKey';

/**
 * 迁移 v68 之后 appResume 只续跑挂在全局会话键上的任务（旧分片键 project:/book: 的未终态
 * 任务一律跳过，见 appResume.ts），本文件的夹具因此统一换成全局键；共享夹具
 * （testing/fixtures.ts frozenTask）保持原样，它服务的是与会话键无关的其余用例。
 */
function frozenTask(taskId?: string): FrozenTask {
  const task = baseFrozenTask(taskId);
  return { ...task, request: { ...task.request, conversationId: GLOBAL_CONVERSATION_KEY } };
}
import type { AgentEventSink, AgentRepository, AgentWorkflowServices } from '../services';
import type { ResumableAgentRepository } from '../appResume';

const conversationStoreMocks = vi.hoisted(() => ({
  createConversation: vi.fn(async () => {}),
  saveMessage: vi.fn(async (
    _conversationId: string,
    _role: 'user' | 'assistant',
    _content: string,
    id?: string,
  ) => id ?? 'generated-id'),
  loadRecentTurns: vi.fn(async () => []),
  loadTurnsByIds: vi.fn(async () => []),
  deleteConversation: vi.fn(async () => {}),
}));

vi.mock('../persistence/conversationStore', () => conversationStoreMocks);

function assistantMessages() {
  return conversationStoreMocks.saveMessage.mock.calls.filter(c => c[1] === 'assistant');
}

beforeEach(() => {
  vi.resetModules();
  conversationStoreMocks.createConversation.mockClear();
  conversationStoreMocks.saveMessage.mockClear();
  conversationStoreMocks.loadRecentTurns.mockClear();
  conversationStoreMocks.loadTurnsByIds.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** InMemoryAgentRepository 的 listUnfinishedTasks 只看 this.tasks——注入一个未落 saveTask 的
 *  「幽灵任务」，让 resumeAgentTask 内部 loadTask 命中 null 抛错，验证单任务失败不中断整体。 */
class GhostTaskRepository extends InMemoryAgentRepository {
  constructor(private readonly ghost: FrozenTask) {
    super();
  }
  async listUnfinishedTasks(opts?: { createdAfter?: string }): Promise<FrozenTask[]> {
    const real = await super.listUnfinishedTasks(opts);
    return [this.ghost, ...real];
  }
}

/**
 * 模拟发现1/3/6描述的残余错误路径：`persistTerminalState`（terminalActor.ts）在
 * `saveTerminalState` 之前先 `loadTask`，这里让指定 taskId 的第二次及以后 loadTask 调用
 * 抛错——第一次（resumeAgentTask 内的存在性检查）放行，后续（persistTerminal invoke 内）
 * 抛错，模拟「事件永不发出，但状态机仍到达 failed/cancelled」。
 */
class LoadTaskThrowsInPersistTerminalRepository extends InMemoryAgentRepository {
  private readonly callCounts = new Map<string, number>();
  constructor(private readonly targetTaskId: string) {
    super();
  }
  async loadTask(taskId: string): Promise<FrozenTask | null> {
    if (taskId === this.targetTaskId) {
      const count = (this.callCounts.get(taskId) ?? 0) + 1;
      this.callCounts.set(taskId, count);
      if (count > 1) throw new Error('模拟 persistTerminal 内 loadTask 残余错误路径');
    }
    return super.loadTask(taskId);
  }
}

describe('resumeUnfinishedAgentTasks（P2-7）', () => {
  it('无终态任务 + 挂起 clarify 决策：present 被调，controller 状态 awaiting_clarification', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');
    const { useAgentDecisionStore } = await import('@/stores/agentDecisionStore');

    const repository = new InMemoryAgentRepository();
    const task = frozenTask('t-clarify');
    await repository.saveTask(task);
    await repository.savePendingDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      id: 'decision-1',
      taskId: task.taskId,
      taskRef: task.taskId,
      kind: 'clarify',
      question: 'Which one?',
      options: [{ id: 'opt-1', label: 'first' }],
      sourceOperationId: operationId(task.taskId, 'probe', 0),
      nextProbeAttempt: 1,
      createdAt: task.createdAt,
    });

    const services: AgentWorkflowServices = {
      probe: { probe: vi.fn() },
      answer: { answerDirect: vi.fn() },
      repository,
      eventSink: { emit: vi.fn() },
    };

    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({ ...services, repository: repo, eventSink }),
      // frozenTask() 的 createdAt 固定为 2026-07-24：now 需落在其 72h 窗口内，否则会被误判过期
      now: () => '2026-07-24T01:00:00.000Z',
    });

    expect(result).toEqual({ resumed: 1, expired: 0, failed: 0, cancelledEval: 0 });
    const state = useAgentDecisionStore.getState();
    expect(state.pending?.id).toBe('decision-1');
    expect(state.controller?.getState()).toBe('awaiting_clarification');
  });

  it('probe 已完成、direct 未完成的任务：续跑到终态，不重调 probe，assistant turn 落进 agent_messages', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');

    const repository = new InMemoryAgentRepository();
    const task = frozenTask('t-direct');
    await repository.saveTask(task);
    const probeId = operationId(task.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: probeId,
      idempotencyKey: probeId,
      taskId: task.taskId,
      runId: task.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: task.createdAt,
    }, false);
    await repository.completeOperation(probeId, directDecision, task.createdAt);

    const probe = vi.fn();
    const answerDirect = vi.fn(async () => finalAnswer('complete'));

    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({
        probe: { probe },
        answer: { answerDirect },
        repository: repo,
        eventSink,
        now: () => '2026-07-24T01:00:00.000Z',
      }),
      // frozenTask() 的 createdAt 固定为 2026-07-24：now 需落在其 72h 窗口内，否则会被误判过期
      now: () => '2026-07-24T01:00:00.000Z',
    });

    expect(result).toEqual({ resumed: 1, expired: 0, failed: 0, cancelledEval: 0 });
    expect(probe).not.toHaveBeenCalled();
    expect(answerDirect).toHaveBeenCalledTimes(1);
    expect((await repository.loadTerminalState(task.taskId))?.kind).toBe('completed');
    const assistantCalls = assistantMessages();
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][0]).toBe(task.request.conversationId);
    expect(assistantCalls[0][2]).toBe('final');
  });

  it('超过 72h 的任务：直接落 cancelled 终态 + expired 计数，不组装 services', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');

    const repository = new InMemoryAgentRepository();
    const task: FrozenTask = { ...frozenTask('t-expired'), createdAt: '2020-01-01T00:00:00.000Z' };
    await repository.saveTask(task);

    const buildServices = vi.fn();
    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices,
      now: () => '2026-07-28T00:00:00.000Z',
    });

    expect(result).toEqual({ resumed: 0, expired: 1, failed: 0, cancelledEval: 0 });
    expect(buildServices).not.toHaveBeenCalled();
    const terminal = await repository.loadTerminalState(task.taskId);
    expect(terminal?.kind).toBe('cancelled');
    const assistantCalls = assistantMessages();
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][2]).toContain('已自动取消');
  });

  it('BEV-378：eval 来源的未终结任务不续跑，直接落 cancelled + cancelledEval 计数，不写 assistant turn', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');

    const repository = new InMemoryAgentRepository();
    const base = frozenTask('t-eval');
    const task: FrozenTask = { ...base, request: { ...base.request, origin: 'eval' } };
    await repository.saveTask(task);

    const buildServices = vi.fn();
    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices,
      // frozenTask() 的 createdAt 固定为 2026-07-24：now 需落在其 72h 窗口内，验证 eval
      // 分支先于超龄判断命中，未终结但未超龄的 eval 任务也不续跑。
      now: () => '2026-07-24T01:00:00.000Z',
    });

    expect(result).toEqual({ resumed: 0, expired: 0, failed: 0, cancelledEval: 1 });
    expect(buildServices).not.toHaveBeenCalled();
    const terminal = await repository.loadTerminalState(task.taskId);
    expect(terminal?.kind).toBe('cancelled');
    expect(assistantMessages()).toHaveLength(0);
  });

  it('v68 配套：旧分片会话键的未终态任务直接跳过——不组装 services、不落终态、不写 assistant turn', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');

    const repository = new InMemoryAgentRepository();
    const base = baseFrozenTask('t-legacy-key'); // conversationId = 'conversation-1'（非全局键）
    await repository.saveTask(base);

    const buildServices = vi.fn();
    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices,
      now: () => '2026-07-24T01:00:00.000Z',
    });

    expect(result).toEqual({ resumed: 0, expired: 0, failed: 0, cancelledEval: 0 });
    expect(buildServices).not.toHaveBeenCalled();
    // 留库不动：既不续跑也不落终态，下次启动扫到再跳过一次
    expect(await repository.loadTerminalState(base.taskId)).toBeNull();
    expect(assistantMessages()).toHaveLength(0);
  });

  it('单任务恢复抛错不影响后续任务：计入 failed，继续处理其余任务', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');

    const ghost = frozenTask('t-ghost'); // 从不 saveTask —— resumeAgentTask 内 loadTask 命中 null
    const repository = new GhostTaskRepository(ghost);
    const goodTask = frozenTask('t-good');
    await repository.saveTask(goodTask);
    await repository.savePendingDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      id: 'decision-good',
      taskId: goodTask.taskId,
      taskRef: goodTask.taskId,
      kind: 'clarify',
      question: 'Which one?',
      options: [{ id: 'opt-1', label: 'first' }],
      sourceOperationId: operationId(goodTask.taskId, 'probe', 0),
      nextProbeAttempt: 1,
      createdAt: goodTask.createdAt,
    });

    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({
        probe: { probe: vi.fn() },
        answer: { answerDirect: vi.fn() },
        repository: repo,
        eventSink,
      }),
      now: () => '2026-07-24T01:00:00.000Z',
    });

    expect(result).toEqual({ resumed: 1, expired: 0, failed: 1, cancelledEval: 0 });
  });

  it('终态事件缺失残余错误路径（loadTask 在 persistTerminal 内抛错）：resumeOneTask 兜底 resolve，队列继续处理下一个任务（发现1/3/6）', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');
    const { TERMINAL_FALLBACK_FAILED_MESSAGE } = await import('../appEntry');

    const failingTask = frozenTask('t-fallback-failing');
    const repository = new LoadTaskThrowsInPersistTerminalRepository(failingTask.taskId);
    await repository.saveTask(failingTask);
    const failingProbeId = operationId(failingTask.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: failingProbeId,
      idempotencyKey: failingProbeId,
      taskId: failingTask.taskId,
      runId: failingTask.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: failingTask.createdAt,
    }, false);
    // direct 决策已完成，answering_direct 内 taskFor() 会再次 loadTask——第二次调用即触发
    // 本仓库桩的抛错，先于任何 answerDirect 调用；'failing' 状态的 persistTerminal invoke
    // 内 loadTask 同样抛错，事件永不发出，正是发现1/3/6描述的残余错误路径。
    await repository.completeOperation(failingProbeId, directDecision, failingTask.createdAt);

    const nextTask = frozenTask('t-fallback-next');
    await repository.saveTask(nextTask);
    const nextProbeId = operationId(nextTask.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: nextProbeId,
      idempotencyKey: nextProbeId,
      taskId: nextTask.taskId,
      runId: nextTask.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: nextTask.createdAt,
    }, false);
    await repository.completeOperation(nextProbeId, directDecision, nextTask.createdAt);

    const answerDirect = vi.fn(async () => finalAnswer('complete'));

    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({
        probe: { probe: vi.fn() },
        answer: { answerDirect },
        repository: repo,
        eventSink,
        now: () => '2026-07-24T01:00:00.000Z',
      }),
      now: () => '2026-07-24T01:00:00.000Z',
    });

    // 两个任务都被算作 resumed——命中残余错误路径的那个靠兜底 resolve，不计入 failed，
    // 也没有拖死后面 nextTask 的处理（answerDirect 确实被为 nextTask 调用过）。
    expect(result).toEqual({ resumed: 2, expired: 0, failed: 0, cancelledEval: 0 });
    expect(answerDirect).toHaveBeenCalledTimes(1);

    const assistantCalls = assistantMessages();
    const fallbackTurn = assistantCalls.find(c => c[2] === TERMINAL_FALLBACK_FAILED_MESSAGE);
    expect(fallbackTurn).toBeDefined();
    const nextTurn = assistantCalls.find(c => c[2] === 'final');
    expect(nextTurn).toBeDefined();
  });

  it('多个 awaiting 决策任务：只有第一个被 present，第二个仍在后台运行且未被取消（发现4）', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');
    const { useAgentDecisionStore } = await import('@/stores/agentDecisionStore');

    const repository = new InMemoryAgentRepository();
    const taskA = frozenTask('t-decision-a');
    await repository.saveTask(taskA);
    await repository.savePendingDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      id: 'decision-a',
      taskId: taskA.taskId,
      taskRef: taskA.taskId,
      kind: 'clarify',
      question: 'A?',
      options: [{ id: 'opt-1', label: 'first' }],
      sourceOperationId: operationId(taskA.taskId, 'probe', 0),
      nextProbeAttempt: 1,
      createdAt: taskA.createdAt,
    });

    const taskB = frozenTask('t-decision-b');
    await repository.saveTask(taskB);
    await repository.savePendingDecision({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      id: 'decision-b',
      taskId: taskB.taskId,
      taskRef: taskB.taskId,
      kind: 'clarify',
      question: 'B?',
      options: [{ id: 'opt-1', label: 'first' }],
      sourceOperationId: operationId(taskB.taskId, 'probe', 0),
      nextProbeAttempt: 1,
      createdAt: taskB.createdAt,
    });

    const services: AgentWorkflowServices = {
      probe: { probe: vi.fn() },
      answer: { answerDirect: vi.fn() },
      repository,
      eventSink: { emit: vi.fn() },
    };

    const result = await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({ ...services, repository: repo, eventSink }),
      now: () => '2026-07-24T01:00:00.000Z',
    });

    // 两个任务都被恢复（controller 都在跑），但决策卡单卡位只展示第一个
    expect(result).toEqual({ resumed: 2, expired: 0, failed: 0, cancelledEval: 0 });
    const state = useAgentDecisionStore.getState();
    expect(state.pending?.id).toBe('decision-a');
    expect(state.controller?.taskId).toBe(taskA.taskId);

    // taskB 仍停在 awaiting_clarification（未被取消、未落终态），只是没有卡片展示出来
    const terminalB = await repository.loadTerminalState(taskB.taskId);
    expect(terminalB).toBeNull();
  });
});

describe('resumeUnfinishedAgentTasks → resumeDelivery 分流上屏（P1-5）', () => {
  it('completed 路径：publish 了 kind:"answer"，messageId 与 saveMessage 返回值一致', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');
    const { subscribeResumeDeliveries, __resetResumeDeliveryForTest } = await import('../resumeDelivery');
    __resetResumeDeliveryForTest();
    conversationStoreMocks.saveMessage.mockImplementationOnce(async () => 'assistant-msg-1');

    const repository = new InMemoryAgentRepository();
    const task = frozenTask('t-direct-deliver');
    await repository.saveTask(task);
    const probeId = operationId(task.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: probeId,
      idempotencyKey: probeId,
      taskId: task.taskId,
      runId: task.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: task.createdAt,
    }, false);
    await repository.completeOperation(probeId, directDecision, task.createdAt);

    const deliveries: Array<{ conversationId: string; messageId: string; content: string; kind: string }> = [];
    const unsubscribe = subscribeResumeDeliveries(d => deliveries.push(d));

    await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({
        probe: { probe: vi.fn() },
        answer: { answerDirect: vi.fn(async () => finalAnswer('complete')) },
        repository: repo,
        eventSink,
      }),
      now: () => '2026-07-24T01:00:00.000Z',
    });
    unsubscribe();

    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      conversationId: task.request.conversationId,
      messageId: 'assistant-msg-1',
      content: 'final',
      kind: 'answer',
    });
  });

  it('failed 路径：publish 了 kind:"notice"', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');
    const { subscribeResumeDeliveries, __resetResumeDeliveryForTest } = await import('../resumeDelivery');
    __resetResumeDeliveryForTest();

    const repository = new InMemoryAgentRepository();
    const task = frozenTask('t-direct-failed');
    await repository.saveTask(task);
    const probeId = operationId(task.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: probeId,
      idempotencyKey: probeId,
      taskId: task.taskId,
      runId: task.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: task.createdAt,
    }, false);
    await repository.completeOperation(probeId, directDecision, task.createdAt);

    const deliveries: Array<{ conversationId: string; messageId: string; content: string; kind: string }> = [];
    const unsubscribe = subscribeResumeDeliveries(d => deliveries.push(d));

    await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({
        probe: { probe: vi.fn() },
        answer: { answerDirect: vi.fn(async () => { throw new Error('model down'); }) },
        repository: repo,
        eventSink,
      }),
      now: () => '2026-07-24T01:00:00.000Z',
    });
    unsubscribe();

    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      conversationId: task.request.conversationId,
      kind: 'notice',
    });
  });

  it('saveAgentTurn 落库失败：不 publish', async () => {
    const { resumeUnfinishedAgentTasks } = await import('../appResume');
    const { subscribeResumeDeliveries, __resetResumeDeliveryForTest } = await import('../resumeDelivery');
    __resetResumeDeliveryForTest();
    conversationStoreMocks.saveMessage.mockImplementationOnce(async () => { throw new Error('db down'); });

    const repository = new InMemoryAgentRepository();
    const task = frozenTask('t-direct-save-fail');
    await repository.saveTask(task);
    const probeId = operationId(task.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: probeId,
      idempotencyKey: probeId,
      taskId: task.taskId,
      runId: task.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: task.createdAt,
    }, false);
    await repository.completeOperation(probeId, directDecision, task.createdAt);

    const deliveries: Array<{ conversationId: string; messageId: string; content: string; kind: string }> = [];
    const unsubscribe = subscribeResumeDeliveries(d => deliveries.push(d));

    await resumeUnfinishedAgentTasks({
      repository: repository as ResumableAgentRepository,
      buildServices: (repo: AgentRepository, eventSink: AgentEventSink) => ({
        probe: { probe: vi.fn() },
        answer: { answerDirect: vi.fn(async () => finalAnswer('complete')) },
        repository: repo,
        eventSink,
      }),
      now: () => '2026-07-24T01:00:00.000Z',
    });
    unsubscribe();

    expect(deliveries).toHaveLength(0);
  });
});
