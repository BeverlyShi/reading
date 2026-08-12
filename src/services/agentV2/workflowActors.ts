import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  type AgentFailure,
  type AgentTerminalKind,
} from './protocol';
import type { AgentWorkflowServices } from './services';
import { persistTerminalState } from './terminalActor';
import { createAgentAnswerActor } from './agentAnswerActor';
import type { WorkflowActorInput } from './workflowActorShared';

export type { WorkflowActorInput } from './workflowActorShared';

/** Agent V2 只剩一个执行 actor：模型自己在工具循环中完成检索与作答。 */
export function createWorkflowActors(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());
  return {
    ...createAgentAnswerActor(services),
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
