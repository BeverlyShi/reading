import { assertFinalAnswer, type AgentBlocked, type AgentTerminalKind } from './protocol';
import { operationId } from './operation';
import type { AgentRepository } from './services';

export type RecoverableWorkflowState =
  | 'agent_running'
  | 'completing'
  | 'blocking'
  | 'failing'
  | AgentTerminalKind;

export interface WorkflowRecoveryPlan {
  state: RecoverableWorkflowState;
  coverage?: 'complete' | 'partial';
  outputRef?: string;
  blocked?: AgentBlocked;
}

const KNOWN_BLOCKED_REASON_CODES: ReadonlyArray<AgentBlocked['reasonCode']> = [
  'source_unavailable',
  'tool_unavailable',
  'budget_exhausted',
  'required_material_missing',
  'research_failed',
];

export function normalizeBlockedReasonCode(code: string): AgentBlocked['reasonCode'] {
  return (KNOWN_BLOCKED_REASON_CODES as readonly string[]).includes(code)
    ? (code as AgentBlocked['reasonCode'])
    : 'research_failed';
}

export async function deriveRecoveryPlan(
  repository: AgentRepository,
  taskId: string,
): Promise<WorkflowRecoveryPlan> {
  const terminal = await repository.loadTerminalState(taskId);
  if (terminal) return { state: terminal.kind, outputRef: terminal.outputRef };

  const agentId = operationId(taskId, 'agent');
  const operation = await repository.loadOperation(agentId);
  if (operation?.status !== 'completed') return { state: 'agent_running' };
  assertFinalAnswer(operation.result);
  return {
    state: 'completing',
    coverage: operation.result.coverage,
    outputRef: agentId,
  };
}
