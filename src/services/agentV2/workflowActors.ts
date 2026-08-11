import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertProbeDecision,
  type AgentFailure,
  type AgentTerminalKind,
  type FrozenTask,
  type PendingDecision,
  type ProbeDecision,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';
import { loadProbeContext, resolvedDecisionFor } from './context';
import { findPriorAnswerReuse } from './probe/priorAnswerReuse';
import { synthesizeBypassDecision } from './probe/probeBypass';
import { persistTerminalState } from './terminalActor';
import { createAnswerActors } from './answerActors';
import { createAgentAnswerActor } from './agentAnswerActor';
import { call, taskFor, type WorkflowActorInput } from './workflowActorShared';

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
    evidenceGoal: decision.kind === 'investigate'
      ? decision.evidenceGoal ?? 'relevance'
      : task.contract.evidenceGoal ?? 'relevance',
    // BEV-360：investigate 决策带出的题面作答要求一并冻结；其余分支保持既有（恒空）
    ...(decision.kind === 'investigate' && decision.answerRequirements
      ? { answerRequirements: decision.answerRequirements }
      : {}),
  });
}

/**
 * BEV-364：作答环 actor 拆到 answerActors.ts（本文件原已超 400 行约束），此处只装配。
 * 该文件现只剩 answerDirect——compose/review/repair/finalize/summarizeEvidence 已随
 * BEV-375/BEV-368/P2-9 陆续删除。
 * 硬切阶段 4：investigate 分支的 research + Gate + Compose + Repair + Finalize 五段链塌缩成
 * agentAnswerActor.ts 的单个 agentRun。
 */
export function createWorkflowActors(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());
  const answerActors = createAnswerActors(services);
  const agentActor = createAgentAnswerActor(services);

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
        execute: async () => {
          // 旁路（probe/probeBypass.ts）：合成决策照常经本 operation 落库，崩溃恢复重放
          // 命中的仍是同一条已完成结果，幂等口径与真实探测轮一致。
          if (services.probeBypass) return synthesizeBypassDecision(task);
          const decision = await services.probe.probe({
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
          });
          if (decision.kind !== 'investigate') return decision;
          const reusedPriorAnswer = await findPriorAnswerReuse(services.repository, task, decision);
          return reusedPriorAnswer ? { ...decision, reusedPriorAnswer } : decision;
        },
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
      // persistDecision 的来源只可能是 probe 决策：BEV-375 起 research actor 只走
      // researcherLoop，其落库结果是 ResearcherLoopOutcome（answer_submitted/blocked/
      // cancelled），没有 needs_clarification kind，不会再产出需要 persistDecision 收口的
      // research-derived 待决策。v1 research 分支（ResearchPhaseResult 形状）与其在
      // recovery.ts 里唯一的产出路径已随该分支一并删除（72h 恢复窗口 + BEV-375/379 退役期
      // 论证见 recovery.ts 头注释/本次提交信息）。
      if (!input.sourceOperationId.includes(':probe:')) {
        throw new Error('persistDecision requires a probe-derived source operation');
      }
      assertProbeDecision(source);

      const kind = source.kind === 'restricted' ? 'restricted' : 'clarify';
      const candidates = source.kind === 'clarify' ? source.resolvedScope.candidates : [];
      const decision: PendingDecision = {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        id: `decision:${input.sourceOperationId}`,
        taskId: task.taskId,
        taskRef: task.taskId,
        kind,
        question: source.kind === 'clarify'
          ? source.clarificationQuestion
          : '现有内容不足以可靠回答，是否允许本次检索？',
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

    ...answerActors,
    ...agentActor,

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
