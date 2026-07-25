/**
 * workflowContext.ts — 状态机的上下文、事件与派生入参（BEV-361 从 workflowMachine.ts 拆出）
 *
 * 拆分原因：workflowMachine.ts 加上探测上限守卫后越过单文件 400 行上限。
 * 这里只放「机器持有什么状态、对外收什么事件、怎么派生 actor 入参」，
 * 状态迁移本身仍留在 workflowMachine.ts。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentBlocked,
  type AgentFailure,
  type DecisionResolution,
} from './protocol';
import type { WorkflowRecoveryPlan } from './recovery';
import type { WorkflowActorInput } from './workflowActors';

export interface AgentWorkflowInput {
  taskId: string;
  recovery: WorkflowRecoveryPlan;
  recover: boolean;
}

export interface AgentWorkflowContext {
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

export function actorInput(context: AgentWorkflowContext): WorkflowActorInput {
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

/**
 * BEV-361：探测重试上限。此前 clarify / restricted 都能无限转圈——模型每轮判 ambiguous、
 * 用户每次点候选，probeAttempt 一路递增，状态机与 recovery 都没有守卫。
 * 触顶后落 blocked 而不是继续问：多次澄清仍确定不了范围时，再问一次也问不出来。
 */
export const MAX_PROBE_ATTEMPTS = 3;

export function exhaustedProbe(): AgentBlocked {
  return {
    reasonCode: 'required_material_missing',
    message: '多次澄清后仍无法确定这个问题的对象或范围，请补充说明后重新提问。',
    retryable: false,
  };
}

export function validationFailure(): AgentFailure {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    code: 'validation_failed',
    message: 'Answer validation failed after the single allowed repair',
    phase: 'review',
    retryable: true,
  };
}
