import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentBlocked,
  type AgentFailure,
  type AgentTerminalKind,
} from './protocol';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';

export interface PersistTerminalInput {
  taskId: string;
  terminalKind?: AgentTerminalKind;
  outputRef?: string;
  failure?: AgentFailure;
  blocked?: AgentBlocked;
}

export async function persistTerminalState(
  services: AgentWorkflowServices,
  input: PersistTerminalInput,
  now: () => string,
): Promise<AgentTerminalKind> {
  const task = await services.repository.loadTask(input.taskId);
  if (!task) throw new Error(`Agent task not found: ${input.taskId}`);
  const kind = input.terminalKind ?? 'failed';
  await services.repository.saveTerminalState({
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId: task.taskId,
    runId: task.runId,
    kind,
    outputRef: input.outputRef,
    failure: input.failure,
    blocked: input.blocked,
    completedAt: now(),
  });
  if (kind === 'failed') {
    emitRuntimeEvent(services.eventSink, task, {
      type: 'task_failed',
      failure: input.failure ?? {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        code: 'phase_failed',
        message: 'Agent workflow failed',
        retryable: true,
      },
    }, now);
  } else if (kind === 'blocked') {
    if (!input.blocked) throw new Error('Blocked terminal state requires a reason');
    emitRuntimeEvent(services.eventSink, task, {
      type: 'task_blocked',
      terminalKind: 'blocked',
      blocked: input.blocked,
    }, now);
  } else {
    const type = kind === 'completed'
      ? 'task_completed'
      : kind === 'partial'
        ? 'task_partial'
        : 'task_cancelled';
    emitRuntimeEvent(services.eventSink, task, { type, terminalKind: kind }, now);
  }
  return kind;
}
