import { assign, fromPromise, setup } from 'xstate';
import { type DecisionResolution } from './protocol';
import { operationId } from './operation';
import { EXHAUSTED_PROBE, MAX_PROBE_ATTEMPTS } from './probeAttempts';
import type { WorkflowRecoveryPlan } from './recovery';
import type { AgentWorkflowServices } from './services';
import {
  createWorkflowActors,
  failureFrom,
  type WorkflowActorInput,
} from './workflowActors';
import { actorInput, fallbackFailure, type AgentWorkflowContext } from './workflowMachineHelpers';
import { hasBlockingIssue } from './answer/issueSeverity';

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
      research: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.research(input, signal)),
      answerDirect: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.answerDirect(input, signal)),
      compose: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.compose(input, signal)),
      review: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.review(input, signal)),
      repair: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.repair(input, signal)),
      finalize: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.finalize(input, signal)),
      summarizeEvidence: fromPromise(({ input, signal }: { input: WorkflowActorInput; signal: AbortSignal }) =>
        actors.summarizeEvidence(input, signal)),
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
      repairCount: input.recovery.repairCount,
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
          { guard: ({ context }) => context.recoveryState === 'researching', target: 'researching' },
          { guard: ({ context }) => context.recoveryState === 'answering_direct', target: 'answering_direct' },
          { guard: ({ context }) => context.recoveryState === 'answering', target: 'answering' },
          { guard: ({ context }) => context.recoveryState === 'reviewing', target: 'reviewing' },
          { guard: ({ context }) => context.recoveryState === 'repairing', target: 'repairing' },
          { guard: ({ context }) => context.recoveryState === 'finalizing', target: 'finalizing' },
          { guard: ({ context }) => context.recoveryState === 'summarizing_evidence', target: 'summarizing_evidence' },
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
            { guard: ({ event }) => event.output.kind === 'investigate', target: 'researching' },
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
      researching: {
        invoke: {
          src: 'research',
          input: ({ context }) => actorInput(context),
          onDone: [
            {
              guard: ({ event }) => event.output.kind === 'completed',
              target: 'answering',
              actions: assign({
                coverage: ({ event }) =>
                  event.output.kind === 'completed' ? event.output.output.coverage.status : undefined,
              }),
            },
            {
              guard: ({ event }) => event.output.kind === 'needs_clarification',
              target: 'persisting_decision',
              actions: assign({
                sourceOperationId: ({ context }) =>
                  operationId(context.taskId, 'research', context.probeAttempt),
              }),
            },
            {
              target: 'blocking',
              actions: assign({
                outputRef: ({ context }) =>
                  operationId(context.taskId, 'research', context.probeAttempt),
                blocked: ({ event }) => event.output.kind === 'blocked'
                  ? {
                      reasonCode: event.output.reasonCode,
                      message: event.output.message,
                      retryable: event.output.retryable,
                    }
                  : undefined,
              }),
            },
          ],
          onError: { target: 'failing', actions: 'captureFailure' },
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
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      answering: {
        invoke: {
          src: 'compose',
          input: ({ context }) => actorInput(context),
          onDone: 'reviewing',
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      reviewing: {
        invoke: {
          src: 'review',
          input: ({ context }) => actorInput(context),
          onDone: [
            // BEV-366：按 blocking / advisory 分流，不再"任何 issue 都失败"。
            // 无 blocking issue（无 issue，或只剩 advisory 质量问题）→ 照常交付，
            // advisory 随 review operation 落库供观测，不消耗 repair、不进兜底。
            { guard: ({ event }) => !hasBlockingIssue(event.output.issues), target: 'finalizing' },
            // 有 blocking issue，仍有 repair 额度 → 修一次再审。
            { guard: ({ context }) => context.repairCount < 1, target: 'repairing' },
            // BEV-364 决策三：blocking issue 撑过唯一一次 repair → 不直接判失败，
            // 转 summarizing_evidence 走确定性证据摘要兜底。
            { target: 'summarizing_evidence' },
          ],
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      repairing: {
        invoke: {
          src: 'repair',
          input: ({ context }) => actorInput(context),
          onDone: {
            target: 'reviewing',
            actions: assign({ repairCount: 1 }),
          },
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      finalizing: {
        invoke: {
          src: 'finalize',
          input: ({ context }) => actorInput(context),
          onDone: {
            target: 'completing',
            actions: assign({
              coverage: ({ event }) => event.output.coverage,
              outputRef: ({ context }) =>
                operationId(context.taskId, 'finalize', context.probeAttempt),
            }),
          },
          onError: { target: 'failing', actions: 'captureFailure' },
        },
        on: cancel,
      },
      summarizing_evidence: {
        invoke: {
          src: 'summarizeEvidence',
          input: ({ context }) => actorInput(context),
          onDone: {
            target: 'completing',
            actions: assign({
              // fallbackSummary 恒交付 coverage: 'partial'（决策三），completing 据此落 terminalKind 'partial'
              coverage: ({ event }) => event.output.coverage,
              outputRef: ({ context }) =>
                operationId(context.taskId, 'fallback', context.probeAttempt),
            }),
          },
          // 没有任何可摘证据时 actor 抛 NoFallbackEvidenceError；其余错误（如库读取失败）
          // 同样落这里——fallbackFailure() 按错误类型给出如实的 message（UI 直接展示它），
          // 不再一律套用 review 未通过的文案。两者都 retryable: true（需求的"提供重试"）。
          onError: { target: 'failing', actions: assign({ failure: ({ event }) => fallbackFailure('error' in event ? event.error : event) }) },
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
        },
      },
      cancelling: {
        invoke: {
          src: 'persistTerminal',
          input: ({ context }) => ({ ...actorInput(context), terminalKind: 'cancelled' }),
          onDone: 'cancelled',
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
