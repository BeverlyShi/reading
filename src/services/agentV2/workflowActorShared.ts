/**
 * workflowActorShared.ts — workflowActors.ts / answerActors.ts 共用的最小基础设施（BEV-364）
 *
 * 纯搬运：BEV-364 把作答相关 actor 从 workflowActors.ts 拆到 answerActors.ts（原文件
 * 已超 400 行约束），两边都要用的 WorkflowActorInput / taskFor / completed / call /
 * withPhaseEvents 收到这里，避免两个 actor 文件互相 import 造成循环依赖。
 */

import type {
  AgentBlocked,
  AgentFailure,
  AgentPhase,
  AgentTerminalKind,
  DecisionResolution,
  FrozenTask,
} from './protocol';
import { emitRuntimeEvent } from './runtimeEvents';
import type { AgentWorkflowServices } from './services';

export interface WorkflowActorInput {
  taskId: string;
  probeAttempt: number;
  repairCount: number;
  recover: boolean;
  sourceOperationId?: string;
  resolution?: DecisionResolution;
  resolutionIdempotencyKey?: string;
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

export async function completed<T>(
  services: AgentWorkflowServices,
  id: string,
  validate: (value: unknown) => asserts value is T,
): Promise<T> {
  const operation = await services.repository.loadOperation(id);
  if (operation?.status !== 'completed') throw new Error(`Operation not completed: ${id}`);
  validate(operation.result);
  return operation.result;
}

export function call(id: string, signal: AbortSignal) {
  return { operationId: id, idempotencyKey: id, signal };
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
