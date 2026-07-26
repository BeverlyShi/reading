import { assign, fromPromise, setup } from 'xstate';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentBlocked,
  type AgentFailure,
  type DecisionResolution,
} from './protocol';
import { operationId } from './operation';
import { EXHAUSTED_PROBE, MAX_PROBE_ATTEMPTS } from './probeAttempts';
import type { WorkflowRecoveryPlan } from './recovery';
import type { AgentWorkflowServices } from './services';
import {
  createWorkflowActors,
  failureFrom,
  type WorkflowActorInput,
} from './workflowActors';

export interface AgentWorkflowInput {
  taskId: string;
  recovery: WorkflowRecoveryPlan;
  recover: boolean;
}

interface AgentWorkflowContext {
  taskId: string;
  recoveryState: WorkflowRecoveryPlan['state'];
  probeAttempt: number;
  repairCount: number;
  recover: boolean;
  coverage?: 'complete' | 'partial';
  sourceOperationId?: string;
  pendingDecisionId?: string;
  resolution?: DecisionResolution;
  resolutionIdempotencyKey?: string;
  failure?: AgentFailure;
  outputRef?: string;
  blocked?: AgentBlocked;
}

export type AgentWorkflowEvent =
  | {
      type: 'DECISION.RESOLVE';
      resolution: DecisionResolution;
      idempotencyKey: string;
    }
  | { type: 'CANCEL' };

function actorInput(context: AgentWorkflowContext): WorkflowActorInput {
  return {
    taskId: context.taskId,
    probeAttempt: context.probeAttempt,
    repairCount: context.repairCount,
    recover: context.recover,
    sourceOperationId: context.sourceOperationId,
    resolution: context.resolution,
    resolutionIdempotencyKey: context.resolutionIdempotencyKey,
    failure: context.failure,
    outputRef: context.outputRef,
    coverage: context.coverage,
    blocked: context.blocked,
  };
}

function validationFailure(): AgentFailure {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    code: 'validation_failed',
    message: 'Answer validation failed after the single allowed repair',
    phase: 'review',
    retryable: true,
  };
}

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
            { guard: ({ event }) => event.output.passed, target: 'finalizing' },
            { guard: ({ context }) => context.repairCount < 1, target: 'repairing' },
            {
              target: 'failing',
              actions: assign({ failure: validationFailure() }),
            },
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
