/**
 * workflowMachineHelpers.ts — workflowMachine.ts 的上下文类型与小工具函数（BEV-364）
 *
 * 纯搬运：workflowMachine.ts 逼近/超出 400 行约束时把 context 类型与两个无状态辅助函数
 * 外提，机器定义本体不改行为。
 */

import type { AgentBlocked, AgentFailure, DecisionResolution } from './protocol';
import type { WorkflowRecoveryPlan } from './recovery';
import type { WorkflowActorInput } from './workflowActorShared';

export interface AgentWorkflowContext {
  taskId: string;
  recoveryState: WorkflowRecoveryPlan['state'];
  probeAttempt: number;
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
