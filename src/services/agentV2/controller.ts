import { createActor } from 'xstate';
import type { FrozenTask } from './protocol';
import { deriveRecoveryPlan } from './recovery';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';
import {
  createAgentWorkflowMachine,
  type AgentWorkflowEvent,
} from './workflowMachine';

export type AgentWorkflowState =
  | 'routing'
  | 'agent_running'
  | 'completing'
  | 'blocking'
  | 'failing'
  | 'cancelling'
  | 'completed'
  | 'partial'
  | 'blocked'
  | 'failed'
  | 'cancelled';

export interface AgentController {
  taskId: string;
  getState(): AgentWorkflowState;
  subscribe(listener: (state: AgentWorkflowState) => void): () => void;
  cancel(): void;
  stop(): void;
}

export class AgentTaskAlreadyExistsError extends Error {
  constructor(public readonly taskId: string) {
    super(`Agent task already exists: ${taskId}`);
    this.name = 'AgentTaskAlreadyExistsError';
  }
}

async function createController(
  services: AgentWorkflowServices,
  task: FrozenTask,
  recover: boolean,
): Promise<AgentController> {
  const recovery = await deriveRecoveryPlan(services.repository, task.taskId);
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: { taskId: task.taskId, recovery, recover },
  });
  actor.start();

  return {
    taskId: task.taskId,
    getState: () => actor.getSnapshot().value as AgentWorkflowState,
    subscribe(listener) {
      const subscription = actor.subscribe(snapshot => {
        listener(snapshot.value as AgentWorkflowState);
      });
      return () => subscription.unsubscribe();
    },
    cancel() {
      actor.send({ type: 'CANCEL' } satisfies AgentWorkflowEvent);
    },
    stop() {
      actor.stop();
    },
  };
}

export async function startAgentTask(
  services: AgentWorkflowServices,
  task: FrozenTask,
): Promise<AgentController> {
  const existing = await services.repository.loadTask(task.taskId);
  if (existing) throw new AgentTaskAlreadyExistsError(task.taskId);
  await services.repository.saveTask(task);
  emitRuntimeEvent(
    services.eventSink,
    task,
    { type: 'task_started' },
    services.now ?? (() => new Date().toISOString()),
  );
  return createController(services, task, false);
}

export async function resumeAgentTask(
  services: AgentWorkflowServices,
  taskId: string,
): Promise<AgentController> {
  const task = await services.repository.loadTask(taskId);
  if (!task) throw new Error(`Agent task not found: ${taskId}`);
  return createController(services, task, true);
}
