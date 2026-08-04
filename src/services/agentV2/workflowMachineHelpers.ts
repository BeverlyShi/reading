/**
 * workflowMachineHelpers.ts — workflowMachine.ts 的上下文类型与小工具函数（BEV-364）
 *
 * 纯搬运：workflowMachine.ts 逼近/超出 400 行约束时把 context 类型与两个无状态辅助函数
 * 外提，机器定义本体不改行为。
 */

import { AGENT_V2_SCHEMA_VERSION, type AgentBlocked, type AgentFailure, type DecisionResolution } from './protocol';
import { NoFallbackEvidenceError } from './answer/fallbackSummaryV2';
import type { WorkflowRecoveryPlan } from './recovery';
import { failureFrom } from './workflowActors';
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
  /** BEV-376：v2 终端作答闸门——见 workflowActorShared.ts WorkflowActorInput 同名字段注释 */
  reviewBlockingCodes?: string[];
  /**
   * 延迟优化第五轮：审查-修复止损——记录"触发上一次修复"那次审查的 blocking 条数，供
   * reviewing_answer 判断复审是否有净改善（未改善直接止损，不再烧一次修复+复审）。
   * 只在状态机内部决策用，不进 WorkflowActorInput——actor 不需要它。首次审查（还未发生过
   * 修复）时恒为 undefined，天然不触发止损。
   */
  lastReviewBlockingCount?: number;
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
    reviewBlockingCodes: context.reviewBlockingCodes,
  };
}

/** summarizing_evidence_v2 的失败收口：区分"没有可摘证据"与其它错误，message 如实反映真实失败点 */
export function fallbackFailure(error: unknown): AgentFailure {
  if (error instanceof NoFallbackEvidenceError) {
    return {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      code: 'validation_failed',
      message: '回答两轮审查未通过，且研究结果里没有可用于降级摘要的证据',
      phase: 'answer',
      retryable: true,
    };
  }
  return { ...failureFrom(error), phase: 'answer' };
}
