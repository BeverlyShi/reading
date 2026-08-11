import { assign, fromPromise, setup } from 'xstate';
import { type DecisionResolution } from './protocol';
import { operationId } from './operation';
import { EXHAUSTED_PROBE, MAX_PROBE_ATTEMPTS } from './probeAttempts';
import { isPriorAnswerReuseInvalid } from './probe/priorAnswerReuse';
import { type WorkflowRecoveryPlan } from './recovery';
import { isAgentRunBlocked } from './agentAnswerActor';
import type { AgentWorkflowServices } from './services';
import {
  createWorkflowActors,
  failureFrom,
  type WorkflowActorInput,
} from './workflowActors';
import { actorInput, type AgentWorkflowContext } from './workflowMachineHelpers';

export interface AgentWorkflowInput {
  taskId: string;
  recovery: WorkflowRecoveryPlan;
  recover: boolean;
}

export type AgentWorkflowEvent =
  | {
      type: 'DECISION.RESOLVE';
      resolution: DecisionResolution;
      idempotencyKey: string;
    }
  | { type: 'CANCEL' };

export function createAgentWorkflowMachine(services: AgentWorkflowServices) {
  const actors = createWorkflowActors(services);
  const cancel = {
    CANCEL: { target: 'cancelling' },
  } as const;

  return setup({
    types: {
      context: {} as AgentWorkflowContext,
      events: {} as AgentWorkflowEvent,
      input: {} as AgentWorkflowInput,
    },
    actors: {
      probe: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.probe(input, signal)),
      persistDecision: fromPromise(({ input }: { input: WorkflowActorInput }) =>
        actors.persistDecision(input)),
      resolveDecision: fromPromise(({ input }: { input: WorkflowActorInput }) =>
        actors.resolveDecision(input)),
      answerDirect: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.answerDirect(input, signal)),
      // 硬切阶段 4：research/validateAnswer/repairAnswer/finalizeAnswer/fallbackAnswerV2 五个
      // actor（及各自的状态块）随旧研究环 + 作答闸门链一并删除，塌缩成下面这一个——检索与
      // 成文在同一段 agent 循环里完成，中途没有第二个模型环节需要状态机来回调度。
      agentRun: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.agentRun(input, signal)),
      persistTerminal: fromPromise(({ input }: { input: WorkflowActorInput }) =>
        actors.persistTerminal(input)),
    },
    actions: {
      captureFailure: assign({
        failure: ({ event }) =>
          failureFrom('error' in event ? event.error : event),
      }),
    },
  }).createMachine({
    id: 'agentV2',
    initial: 'routing',
    context: ({ input }) => ({
      taskId: input.taskId,
      recoveryState: input.recovery.state,
      probeAttempt: input.recovery.probeAttempt,
      recover: input.recover,
      coverage: input.recovery.coverage,
      sourceOperationId: input.recovery.sourceOperationId,
      pendingDecisionId: input.recovery.pendingDecisionId,
      outputRef: input.recovery.outputRef,
      blocked: input.recovery.blocked,
    }),
    states: {
      routing: {
        always: [
          { guard: ({ context }) => context.recoveryState === 'probing', target: 'probing' },
          { guard: ({ context }) => context.recoveryState === 'persisting_decision', target: 'persisting_decision' },
          { guard: ({ context }) => context.recoveryState === 'awaiting_clarification', target: 'awaiting_clarification' },
          { guard: ({ context }) => context.recoveryState === 'awaiting_restricted', target: 'awaiting_restricted' },
          { guard: ({ context }) => context.recoveryState === 'agent_running', target: 'agent_running' },
          { guard: ({ context }) => context.recoveryState === 'answering_direct', target: 'answering_direct' },
          { guard: ({ context }) => context.recoveryState === 'completing', target: 'completing' },
          { guard: ({ context }) => context.recoveryState === 'blocking', target: 'blocking' },
          { guard: ({ context }) => context.recoveryState === 'failing', target: 'failing' },
          { guard: ({ context }) => context.recoveryState === 'completed', target: 'completed' },
          { guard: ({ context }) => context.recoveryState === 'partial', target: 'partial' },
          { guard: ({ context }) => context.recoveryState === 'blocked', target: 'blocked' },
          { guard: ({ context }) => context.recoveryState === 'failed', target: 'failed' },
          { target: 'cancelled' },
        ],
      },
      probing: {
        invoke: {
          src: 'probe',
          input: ({ context }) => actorInput(context),
          onDone: [
            { guard: ({ event }) => event.output.kind === 'direct', target: 'answering_direct' },
            {
              guard: ({ event }) => event.output.kind === 'investigate'
                && event.output.reusedPriorAnswer !== undefined,
              target: 'answering_direct',
            },
            { guard: ({ event }) => event.output.kind === 'investigate', target: 'agent_running' },
            // BEV-361：还要再问一次，但已问到上限 → 收在 blocked，不无声转圈
            {
              guard: ({ context }) => context.probeAttempt + 1 >= MAX_PROBE_ATTEMPTS,
              target: 'blocking',
              actions: assign({ blocked: EXHAUSTED_PROBE }),
            },
            {
              target: 'persisting_decision',
              actions: assign({
                sourceOperationId: ({ context }) =>
                  operationId(context.taskId, 'probe', context.probeAttempt),
              }),
            },
          ],
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      persisting_decision: {
        invoke: {
          src: 'persistDecision',
          input: ({ context }) => actorInput(context),
          onDone: [
            {
              guard: ({ event }) => event.output.kind === 'clarify',
              target: 'awaiting_clarification',
              actions: assign({ pendingDecisionId: ({ event }) => event.output.id }),
            },
            {
              target: 'awaiting_restricted',
              actions: assign({ pendingDecisionId: ({ event }) => event.output.id }),
            },
          ],
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      awaiting_clarification: {
        on: {
          'DECISION.RESOLVE': {
            target: 'resolving_decision',
            actions: assign({
              resolution: ({ event }) => event.resolution,
              resolutionIdempotencyKey: ({ event }) => event.idempotencyKey,
            }),
          },
          ...cancel,
        },
      },
      awaiting_restricted: {
        on: {
          'DECISION.RESOLVE': {
            target: 'resolving_decision',
            actions: assign({
              resolution: ({ event }) => event.resolution,
              resolutionIdempotencyKey: ({ event }) => event.idempotencyKey,
            }),
          },
          ...cancel,
        },
      },
      resolving_decision: {
        invoke: {
          src: 'resolveDecision',
          input: ({ context }) => actorInput(context),
          onDone: {
            target: 'probing',
            actions: assign({
              probeAttempt: ({ event }) => event.output.nextProbeAttempt,
              recover: false,
              pendingDecisionId: undefined,
              sourceOperationId: undefined,
              resolution: undefined,
              resolutionIdempotencyKey: undefined,
            }),
          },
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      // 硬切阶段 4：investigate 分支的唯一执行态。一个 agent 循环跑完检索 + 成文，
      // 产出直接是 FinalAnswer（渲染已在 actor 内完成），因此 onDone 直通 completing。
      agent_running: {
        invoke: {
          src: 'agentRun',
          input: ({ context }) => actorInput(context),
          onDone: {
            target: 'completing',
            actions: assign({
              coverage: ({ event }) => event.output.coverage,
              outputRef: ({ context }) => operationId(context.taskId, 'agent', context.probeAttempt),
            }),
          },
          onError: [
            // 驱动器如实报的「检索中断」→ blocked（有交付文案、可重试），其余是真故障 → failed
            {
              guard: ({ event }) => isAgentRunBlocked(event.error),
              target: 'blocking',
              actions: assign({
                blocked: ({ event }) => isAgentRunBlocked(event.error) ? event.error.blocked : undefined,
              }),
            },
            { target: 'failing', actions: 'captureFailure' },
          ],
        },
        on: cancel,
      },
      answering_direct: {
        invoke: {
          src: 'answerDirect',
          input: ({ context }) => actorInput(context),
          onDone: {
            target: 'completing',
            actions: assign({
              coverage: ({ event }) => event.output.coverage,
              outputRef: ({ context }) =>
                operationId(context.taskId, 'direct', context.probeAttempt),
            }),
          },
          onError: [
            // 复用旧答案的链路二次验真失败（旧 operation/落地消息已不可信）→ 降级回正常研究，
            // 不硬失败：这道题本来就是 investigate，只是省不掉研究这一步（方案 §3.9）。
            // 只有带 reusedPriorAnswer 的路径会抛该错，direct 决策的失败仍走 failing。
            {
              guard: ({ event }) => isPriorAnswerReuseInvalid(event.error),
              target: 'agent_running',
            },
            { target: 'failing', actions: 'captureFailure' },
          ],
        },
        on: cancel,
      },
      completing: {
        invoke: {
          src: 'persistTerminal',
          input: ({ context }) => ({
            ...actorInput(context),
            terminalKind: context.coverage === 'partial' ? 'partial' : 'completed',
          }),
          onDone: [
            { guard: ({ event }) => event.output === 'partial', target: 'partial' },
            { target: 'completed' },
          ],
          onError: { target: 'failing', actions: 'captureFailure' },
        },
      },
      blocking: {
        invoke: {
          src: 'persistTerminal',
          input: ({ context }) => ({ ...actorInput(context), terminalKind: 'blocked' }),
          onDone: 'blocked',
          onError: { target: 'failing', actions: 'captureFailure' },
        },
      },
      failing: {
        invoke: {
          src: 'persistTerminal',
          input: ({ context }) => ({ ...actorInput(context), terminalKind: 'failed' }),
          onDone: 'failed',
          // persistTerminalState 内 saveTerminalState 已对 'failed' 自我兜底不抛错；这里的
          // onError 只兜 loadTask 失败等残余抛错路径——状态机必须总能到达 final，不能卡在 failing。
          onError: { target: 'failed' },
        },
      },
      cancelling: {
        invoke: {
          src: 'persistTerminal',
          input: ({ context }) => ({ ...actorInput(context), terminalKind: 'cancelled' }),
          onDone: 'cancelled',
          // 同上：saveTerminalState 已自我兜底，这里兜 loadTask 失败等残余抛错路径。
          onError: { target: 'cancelled' },
        },
      },
      completed: { type: 'final' },
      partial: { type: 'final' },
      blocked: { type: 'final' },
      failed: { type: 'final' },
      cancelled: { type: 'final' },
    },
  });
}
