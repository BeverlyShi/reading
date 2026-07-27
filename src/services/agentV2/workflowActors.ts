import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertProbeDecision,
  assertResearchPhaseResult,
  assertResearcherLoopOutcome,
  type AgentFailure,
  type AgentTerminalKind,
  type FrozenTask,
  type PendingDecision,
  type ProbeDecision,
  type ResearchPhaseResult,
  type ResearcherLoopOutcome,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';
import { loadProbeContext, resolvedDecisionFor } from './context';
import { persistTerminalState } from './terminalActor';
import { createAnswerActors } from './answerActors';
import { createAnswerActorsV2 } from './answerActorsV2';
import { call, completed, taskFor, type WorkflowActorInput } from './workflowActorShared';

export type { WorkflowActorInput } from './workflowActorShared';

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

/**
 * BEV-364：answerDirect/compose/review/repair/finalize/summarizeEvidence 拆到
 * answerActors.ts（本文件原已超 400 行约束），此处只装配。
 */
export function createWorkflowActors(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());
  const answerActors = createAnswerActors(services);
  const answerActorsV2 = createAnswerActorsV2(services);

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
        // [BEV-362 停用] 旧调用直接把 task + resolution 丢给 ProbeService 自行处理，
        // 原文已归档至 BEV-362 评论区（BEV-366 清理）。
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
          // BEV-369：§2.2 裁决 3/4（取交集丢弃检索 / 截断超额检索）外发计量，
          // 同 onRefRejected 的理由——事件需要 taskId/runId，ProbeService 不该依赖它们。
          onViolation: ({ kind, dropped }) => emitRuntimeEvent(
            services.eventSink,
            task,
            { type: 'first_turn_violation', violation: kind, dropped },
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

    research: async (
      input: WorkflowActorInput,
      signal: AbortSignal,
    ): Promise<ResearchPhaseResult | ResearcherLoopOutcome> => {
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
      //
      // BEV-376：services.researcherLoop 装配时改走 v2 自由工具循环——同一个 operationId
      // 命名空间（taskId:research:probeAttempt），validate 二选一区分新旧数据形状，
      // 与 recovery.ts 的双链并存判定同一套规则（先试 v2 assert，形状不对再退回 v1）。
      // run-or-resume：run() 虽"天然可重放"（见 loopDriver.ts 头注释），但它不检查会话
      // 当前状态就从 turn 0 语义继续，遇到已存在会话（含终态/answer_pending）会误判，
      // 故存在会话时改走 resume（其 locateResumePoint 正确处理这些分支）。
      const loop = services.researcherLoop;
      emitRuntimeEvent(services.eventSink, task, { type: 'phase_started', phase: 'research' }, now);
      const result = await runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'research',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: (value: unknown): asserts value is ResearchPhaseResult | ResearcherLoopOutcome => {
          if (loop) assertResearcherLoopOutcome(value);
          else assertResearchPhaseResult(value);
        },
        execute: async () => {
          if (loop) {
            const existing = await loop.findSession(task.taskId);
            return existing
              ? loop.resume({ researchSessionId: existing.researchSessionId, signal })
              : loop.run({
                  taskId: task.taskId,
                  conversationId: task.request.conversationId,
                  decision: probe,
                  signal,
                });
          }
          return services.research.research({
            ...call(id, signal),
            task,
            decision: probe,
            onProgress: message => emitRuntimeEvent(
              services.eventSink, task, { type: 'research_progress', message }, now,
            ),
            onRound: metrics => emitRuntimeEvent(
              services.eventSink, task, { type: 'research_round', ...metrics }, now,
            ),
          });
        },
      });
      emitRuntimeEvent(services.eventSink, task, { type: 'phase_completed', phase: 'research' }, now);
      return result;
    },

    ...answerActors,
    ...answerActorsV2,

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
