/**
 * workflowMachineHelpers.ts — workflowMachine.ts 的上下文类型与小工具函数（BEV-364）
 *
 * 纯搬运：BEV-364 新增 summarizing_evidence 状态后 workflowMachine.ts 逼近/超出
 * 400 行约束，把 context 类型与两个无状态辅助函数外提，机器定义本体不改行为。
 */

import { AGENT_V2_SCHEMA_VERSION, type AgentBlocked, type AgentFailure, type DecisionResolution } from './protocol';
import type { WorkflowRecoveryPlan } from './recovery';
import type { WorkflowActorInput } from './workflowActorShared';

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

/** Review→Repair→Review 两轮都不通过时的失败态；summarizing_evidence 兜底失败也复用同一口径 */
export function validationFailure(): AgentFailure {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    code: 'validation_failed',
    message: 'Answer validation failed after the single allowed repair',
    phase: 'review',
    retryable: true,
  };
}
