import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertAnswerDraft,
  assertAnswerValidation,
  assertFinalAnswer,
  assertProbeDecision,
  assertResearchPhaseResult,
  type AgentFailure,
  type AgentPhase,
  type AgentBlocked,
  type AgentTerminalKind,
  type AnswerDraft,
  type AnswerValidation,
  type DecisionResolution,
  type FinalAnswer,
  type FrozenTask,
  type PendingDecision,
  type ProbeDecision,
  type ResearchPhaseResult,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';
import { loadProbeContext, resolvedDecisionFor } from './context';
import { persistTerminalState } from './terminalActor';

export interface WorkflowActorInput {
  taskId: string;
  probeAttempt: number;
  repairCount: number;
  recover: boolean;
  sourceOperationId?: string;
  resolution?: DecisionResolution;
  resolutionIdempotencyKey?: string;
  failure?: AgentFailure;
  terminalKind?: AgentTerminalKind;
  outputRef?: string;
  coverage?: 'complete' | 'partial';
  blocked?: AgentBlocked;
}

async function taskFor(services: AgentWorkflowServices, taskId: string): Promise<FrozenTask> {
  const task = await services.repository.loadTask(taskId);
  if (!task) throw new Error(`Agent task not found: ${taskId}`);
  return task;
}

async function completed<T>(
  services: AgentWorkflowServices,
  id: string,
  validate: (value: unknown) => asserts value is T,
): Promise<T> {
  const operation = await services.repository.loadOperation(id);
  if (operation?.status !== 'completed') throw new Error(`Operation not completed: ${id}`);
  validate(operation.result);
  return operation.result;
}

function call(id: string, signal: AbortSignal) {
  return { operationId: id, idempotencyKey: id, signal };
}

/**
 * BEV-361：把探测解析出的问题/范围/来源约束冻结进任务契约。
 * 需求 §6：用户在决策卡上选择后不得依赖模型重新猜测原任务——原任务必须在库里，
 * 而 saveTask 是 `ON CONFLICT DO NOTHING`，创建之后再没人更新过 contract。
 * clarify 没有 resolvedQuestion（恒为 null），此时不写：还没解析出来的东西不该冒充已冻结。
 * 幂等：重放拿到同一个决策，写回的是同样的值。
 */
async function freezeContract(
  services: AgentWorkflowServices,
  task: FrozenTask,
  decision: ProbeDecision,
): Promise<void> {
  if (decision.kind === 'clarify') return;
  await services.repository.updateTaskContract(task.taskId, {
    ...task.contract,
    resolvedQuestion: decision.resolvedQuestion,
    resolvedScope: decision.resolvedScope,
    sourceConstraint: decision.sourceConstraint,
  });
}

async function withPhaseEvents<T>(
  services: AgentWorkflowServices,
  task: FrozenTask,
  phase: AgentPhase,
  now: () => string,
  execute: () => Promise<T>,
): Promise<T> {
  emitRuntimeEvent(services.eventSink, task, { type: 'phase_started', phase }, now);
  const result = await execute();
  emitRuntimeEvent(services.eventSink, task, { type: 'phase_completed', phase }, now);
  return result;
}

export function createWorkflowActors(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());

  return {
    probe: async (input: WorkflowActorInput, signal: AbortSignal): Promise<ProbeDecision> => {
      const task = await taskFor(services, input.taskId);
      const id = operationId(task.taskId, 'probe', input.probeAttempt);
      const pending = await services.repository.loadPendingDecision(task.taskId);
      const resolved = resolvedDecisionFor(pending, input.probeAttempt);
      emitRuntimeEvent(services.eventSink, task, { type: 'phase_started', phase: 'probe' }, now);
      const result = await runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'probe',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertProbeDecision,
        // [BEV-362 停用] 旧调用直接把 task + resolution 丢给 ProbeService 自行处理：
        // execute: () => services.probe.probe({
        //   ...call(id, signal),
        //   task,
        //   resolution: pending?.resolvedAt && pending.nextProbeAttempt === input.probeAttempt
        //     ? pending.resolution : undefined,
        // }),
        // BEV-362：上下文在 execute 内部组装 —— 幂等重放命中已完成结果时 execute 不会被调用，
        // 提前预取等于白跑两次查询，且读失败会在认领前抛错、让本可恢复的任务硬失败。
        execute: async () => services.probe.probe({
          ...call(id, signal),
          context: await loadProbeContext(services.repository, task, resolved),
          // 事件需要 taskId/runId，而 ProbeService 不该依赖 FrozenTask 与 eventSink，
          // 故由本 actor 传闭包（见 services.ts ProbeInput.onRefRejected）
          onRefRejected: ({ ref, reason }) => emitRuntimeEvent(
            services.eventSink,
            task,
            { type: 'probe_ref_rejected', ref, reason },
            now,
          ),
        }),
      });
      await freezeContract(services, task, result);
      emitRuntimeEvent(services.eventSink, task, { type: 'phase_completed', phase: 'probe' }, now);
      return result;
    },

    persistDecision: async (input: WorkflowActorInput): Promise<PendingDecision> => {
      if (!input.sourceOperationId) throw new Error('Decision source operation is missing');
      const task = await taskFor(services, input.taskId);
      const operation = await services.repository.loadOperation(input.sourceOperationId);
      if (operation?.status !== 'completed') throw new Error('Decision source is incomplete');
      const source = operation.result as Record<string, unknown>;
      const isProbe = input.sourceOperationId.includes(':probe:');
      if (isProbe) assertProbeDecision(source);
      else assertResearchPhaseResult(source);

      const kind = isProbe && source.kind === 'restricted' ? 'restricted' : 'clarify';
      const candidates = isProbe && source.kind === 'clarify'
        ? source.resolvedScope.candidates
        : [];
      const decision: PendingDecision = {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        id: `decision:${input.sourceOperationId}`,
        taskId: task.taskId,
        taskRef: task.taskId,
        kind,
        question: isProbe && source.kind === 'clarify'
          ? source.clarificationQuestion
          : isProbe && source.kind === 'restricted'
            ? '现有内容不足以可靠回答，是否允许本次检索？'
            : (source as Extract<ResearchPhaseResult, { kind: 'needs_clarification' }>).clarificationQuestion,
        options: kind === 'restricted'
          ? [
              { id: 'keep_restricted', label: '保持不检索，说明证据边界' },
              { id: 'allow_once', label: '允许本次检索' },
            ]
          : candidates.map(candidate => ({
              id: candidate.ref,
              label: candidate.label,
              targetRefs: [candidate.ref],
            })),
        sourceOperationId: input.sourceOperationId,
        nextProbeAttempt: input.probeAttempt + 1,
        createdAt: now(),
      };
      await services.repository.savePendingDecision(decision);
      emitRuntimeEvent(services.eventSink, task, {
        type: 'decision_required',
        decisionId: decision.id,
        decisionKind: decision.kind,
      }, now);
      return decision;
    },

    resolveDecision: async (input: WorkflowActorInput): Promise<PendingDecision> => {
      if (!input.resolution || !input.resolutionIdempotencyKey) {
        throw new Error('Decision resolution is missing');
      }
      const task = await taskFor(services, input.taskId);
      const pending = await services.repository.loadPendingDecision(task.taskId);
      if (!pending) throw new Error('Pending decision not found');
      const result = await services.repository.resolvePendingDecision(
        pending.id,
        input.resolution,
        input.resolutionIdempotencyKey,
        now(),
      );
      if (result.applied) {
        emitRuntimeEvent(services.eventSink, task, {
          type: 'decision_resolved',
          decisionId: pending.id,
        }, now);
      }
      return result.decision;
    },

    research: async (input: WorkflowActorInput, signal: AbortSignal): Promise<ResearchPhaseResult> => {
      const task = await taskFor(services, input.taskId);
      const probe = await completed(
        services,
        operationId(task.taskId, 'probe', input.probeAttempt),
        assertProbeDecision,
      );
      if (probe.kind !== 'investigate') throw new Error('Research requires investigate decision');
      const id = operationId(task.taskId, 'research', input.probeAttempt);
      // BEV-363：研究环只接收探测冻结的独立任务。资源/工具/预算要查库才知道，本 actor 拿不到，
      // 故共享基础上下文与 Planner/Supervisor 的每轮上下文都由 ResearchService 内部组装，
      // 不上浮到本 actor / 状态机。
      emitRuntimeEvent(services.eventSink, task, { type: 'phase_started', phase: 'research' }, now);
      const result = await runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'research',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertResearchPhaseResult,
        execute: () => services.research.research({
          ...call(id, signal),
          task,
          decision: probe,
          onProgress: message => emitRuntimeEvent(
            services.eventSink, task, { type: 'research_progress', message }, now,
          ),
          onRound: metrics => emitRuntimeEvent(
            services.eventSink, task, { type: 'research_round', ...metrics }, now,
          ),
        }),
      });
      emitRuntimeEvent(services.eventSink, task, { type: 'phase_completed', phase: 'research' }, now);
      return result;
    },

    answerDirect: async (input: WorkflowActorInput, signal: AbortSignal): Promise<FinalAnswer> => {
      const task = await taskFor(services, input.taskId);
      const probe = await completed(
        services,
        operationId(task.taskId, 'probe', input.probeAttempt),
        assertProbeDecision,
      );
      if (probe.kind !== 'direct') throw new Error('Direct answer requires direct decision');
      const id = operationId(task.taskId, 'direct', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: () => services.answer.answerDirect({ ...call(id, signal), task, decision: probe }),
      }));
    },

    compose: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerDraft> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      if (research.kind !== 'completed') throw new Error('Answer requires completed research');
      const id = operationId(task.taskId, 'compose', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertAnswerDraft,
        execute: () => services.answer.compose({ ...call(id, signal), task, researchOutput: research.output }),
      }));
    },

    review: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerValidation> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      if (research.kind !== 'completed') throw new Error('Review requires completed research');
      const draftId = input.repairCount === 0 ? 'compose' : 'repair';
      const draft = await completed(
        services,
        operationId(task.taskId, draftId, input.probeAttempt),
        assertAnswerDraft,
      );
      const reviewAttempt = input.probeAttempt * 2 + input.repairCount;
      const id = operationId(task.taskId, 'review', reviewAttempt);
      return withPhaseEvents(services, task, 'review', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'review',
        operationId: id,
        attempt: reviewAttempt,
        recover: input.recover,
        now,
        validate: assertAnswerValidation,
        execute: () => services.answer.review({ ...call(id, signal), task, researchOutput: research.output, draft }),
      }));
    },

    repair: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerDraft> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      const draft = await completed(
        services,
        operationId(task.taskId, 'compose', input.probeAttempt),
        assertAnswerDraft,
      );
      const validation = await completed(
        services,
        operationId(task.taskId, 'review', input.probeAttempt * 2),
        assertAnswerValidation,
      );
      if (research.kind !== 'completed') throw new Error('Repair requires completed research');
      const id = operationId(task.taskId, 'repair', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: 0,
        recover: input.recover,
        now,
        validate: assertAnswerDraft,
        execute: () => services.answer.repair({
          ...call(id, signal),
          task,
          researchOutput: research.output,
          draft,
          validation,
        }),
      }));
    },

    finalize: async (input: WorkflowActorInput, signal: AbortSignal): Promise<FinalAnswer> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      const draft = await completed(
        services,
        operationId(task.taskId, input.repairCount === 0 ? 'compose' : 'repair', input.probeAttempt),
        assertAnswerDraft,
      );
      if (research.kind !== 'completed') throw new Error('Finalize requires completed research');
      const id = operationId(task.taskId, 'finalize', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: () => services.answer.finalize({
          ...call(id, signal),
          task,
          researchOutput: research.output,
          draft,
        }),
      }));
    },

    persistTerminal: (input: WorkflowActorInput): Promise<AgentTerminalKind> =>
      persistTerminalState(services, input, now),
  };
}

export function failureFrom(error: unknown): AgentFailure {
  const invalid = error instanceof ProtocolValidationError;
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    code: invalid ? 'invalid_phase_output' : 'phase_failed',
    message: error instanceof Error ? error.message : String(error),
    retryable: !invalid,
  };
}
