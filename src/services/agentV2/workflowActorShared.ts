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
  /**
   * BEV-376：v2 终端作答闸门专用——Reviewer v2 命中 blocking 后 Repair 前记下的问题码，
   * Repair 后再次进 validating_answer 时供状态机判定"要不要强制 targeted re-review"，
   * 也供 answerActorsV2.ts 的 repair/review actor 取用（无需回查已完成的 review operation）。
   */
  reviewBlockingCodes?: string[];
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
