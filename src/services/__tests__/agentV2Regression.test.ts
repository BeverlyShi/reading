import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  AgentTaskAlreadyExistsError,
  AgentV2TraceEventSink,
  ProtocolValidationError,
  assertResearchPhaseResult,
  operationId,
  phaseOperation,
  resumeAgentTask,
  startAgentTask,
  type AgentController,
  type AgentWorkflowServices,
  type ProbeDecision,
} from '../agentV2';
import {
  InMemoryAgentRepository,
  directDecision,
  finalAnswer,
  frozenTask,
  investigateDecision,
} from '../agentV2/testing';
import {
  setTraceCorrelation,
  setTraceObserver,
  sinkExit,
  type TraceRecord,
} from '../aiChatTraceSink';

async function waitForState(controller: AgentController, expected: string): Promise<void> {
  if (controller.getState() === expected) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${expected}`));
    }, 2_000);
    const unsubscribe = controller.subscribe(state => {
      if (state !== expected) return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
  });
}

// BEV-375：v1 ResearchService/compose/review/repair 已随固定阶段链下线；本文件的用例
// 要么走 direct 路由，要么直接向 repository 预置一个已完成的 research operation 再
// resumeAgentTask（走 recovery 路由，不触达 research actor），故不需要 researcherLoop 桩。
function createServices(repository: InMemoryAgentRepository): AgentWorkflowServices {
  return {
    repository,
    probe: { probe: vi.fn(async () => directDecision) },
    answer: {
      answerDirect: vi.fn(async () => finalAnswer()),
      finalize: vi.fn(async () => finalAnswer()),
    },
    eventSink: { emit: vi.fn() },
    now: () => '2026-07-24T00:00:00.000Z',
  };
}

async function completeOperation(
  repository: InMemoryAgentRepository,
  task: ReturnType<typeof frozenTask>,
  phase: 'probe' | 'research',
  id: string,
  result: unknown,
): Promise<void> {
  await repository.claimOperation(
    phaseOperation(task, phase, id, 0, task.createdAt),
    false,
  );
  await repository.completeOperation(id, result, task.createdAt);
}

describe('Agent V2 review regressions', () => {
  it('rejects duplicate start while the original task is active', async () => {
    const repository = new InMemoryAgentRepository();
    const services = createServices(repository);
    let release: ((decision: ProbeDecision) => void) | undefined;
    services.probe.probe = vi.fn(() => new Promise<ProbeDecision>(resolve => {
      release = resolve;
    }));
    const task = frozenTask('duplicate-start');
    const first = await startAgentTask(services, task);
    await waitForState(first, 'probing');
    await vi.waitFor(() => expect(services.probe.probe).toHaveBeenCalledTimes(1));

    await expect(startAgentTask(services, task))
      .rejects.toBeInstanceOf(AgentTaskAlreadyExistsError);

    release?.(directDecision);
    await waitForState(first, 'completed');
    expect(services.probe.probe).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed nested ResearchOutput fields', () => {
    const malformed = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'completed',
      output: {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        task: {
          resolvedQuestion: 'question',
          resolvedScope: 'not-an-array',
          sourceConstraint: { mode: 'none' },
          answerRequirements: null,
        },
        findings: [],
        evidenceLedger: [],
        coverage: {
          status: 'complete',
          unresolvedQuestionIds: [],
          gaps: 1,
          conflicts: [],
          limitations: [],
        },
      },
    };

    expect(() => assertResearchPhaseResult(malformed))
      .toThrow(ProtocolValidationError);
  });

  it('retains blocked reason and output reference after recovery', async () => {
    const repository = new InMemoryAgentRepository();
    const services = createServices(repository);
    const task = frozenTask('blocked-recovery');
    await repository.saveTask(task);
    await completeOperation(
      repository,
      task,
      'probe',
      operationId(task.taskId, 'probe', 0),
      investigateDecision,
    );
    const researchId = operationId(task.taskId, 'research', 0);
    await completeOperation(repository, task, 'research', researchId, {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'blocked',
      reasonCode: 'source_unavailable',
      message: 'No source',
      retryable: true,
    });

    const controller = await resumeAgentTask(services, task.taskId);
    await waitForState(controller, 'blocked');

    const terminal = await repository.loadTerminalState(task.taskId);
    expect(terminal?.outputRef).toBe(researchId);
    expect(terminal?.blocked).toEqual({
      reasonCode: 'source_unavailable',
      message: 'No source',
      retryable: true,
    });
  });

  it('tags V2 events with their own identity when no trace correlation is active', async () => {
    const records: TraceRecord[] = [];
    setTraceObserver(record => records.push(record));
    try {
      new AgentV2TraceEventSink().emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        type: 'task_started',
        runId: 'v2-run',
        taskId: 'v2-task',
        timestamp: '2026-07-24T00:00:00.000Z',
      });

      expect(records[0]).toMatchObject({
        runId: 'v2-run',
        questionId: 'v2-task',
        agentVersion: 'v2',
      });
    } finally {
      setTraceObserver(null);
      setTraceCorrelation(null);
    }
  });

  // BEV-360：评测采集器（__evals__/investmentCoverageTrace.ts）靠 setTraceCorrelation 把
  // 「这一题的评测 runId/questionId」注入进来，再按 record.runId/questionId 过滤事件——agent
  // 内部的 taskId/runId 是每次调用随机生成的（appEntry.ts buildFrozenTask），与评测的 runId/
  // questionId 天然对不上。若 V2 事件坚持用自己的随机 id 覆盖掉激活中的评测关联，观察者的过滤
  // 永远匹配不上，v2 的 research_turn_started/research_tool_started 等事件对评测采集器全程
  // 不可见（验收报告里 researchRounds 恒 0、toolCalls 恒 1 的根因）。有活跃关联时必须让它生效。
  it('lets an active trace correlation win over a V2 event\'s own internal id', async () => {
    const records: TraceRecord[] = [];
    setTraceCorrelation({ runId: 'eval-run', questionId: 'eval-question', agentVersion: 'v2' });
    setTraceObserver(record => records.push(record));
    try {
      new AgentV2TraceEventSink().emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        type: 'task_started',
        runId: 'internal-random-run',
        taskId: 'internal-random-task',
        timestamp: '2026-07-24T00:00:00.000Z',
      });
      await sinkExit('after-v2');

      expect(records[0]).toMatchObject({
        runId: 'eval-run',
        questionId: 'eval-question',
        agentVersion: 'v2',
      });
      expect(records[1]).toMatchObject({
        runId: 'eval-run',
        questionId: 'eval-question',
        agentVersion: 'v2',
      });
    } finally {
      setTraceObserver(null);
      setTraceCorrelation(null);
    }
  });
});
