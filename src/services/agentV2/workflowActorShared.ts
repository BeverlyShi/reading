/**
 * workflowActorShared.ts — workflow actor 共用的最小基础设施。
 */

import type {
  AgentBlocked,
  AgentFailure,
  AgentPhase,
  AgentTerminalKind,
  FrozenTask,
} from './protocol';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';

export interface WorkflowActorInput {
  taskId: string;
  recover: boolean;
  failure?: AgentFailure;
  terminalKind?: AgentTerminalKind;
  outputRef?: string;
  coverage?: 'complete' | 'partial';
  blocked?: AgentBlocked;
}

export async function taskFor(services: AgentWorkflowServices, taskId: string): Promise<FrozenTask> {
  const task = await services.repository.loadTask(taskId);
  if (!task) throw new Error(`Agent task not found: ${taskId}`);
  return task;
}

export async function withPhaseEvents<T>(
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
