import type { AgentBlocked, AgentFailure } from './protocol';
import type { WorkflowRecoveryPlan } from './recovery';
import type { WorkflowActorInput } from './workflowActorShared';

export interface AgentWorkflowContext {
  taskId: string;
  recoveryState: WorkflowRecoveryPlan['state'];
  recover: boolean;
  coverage?: 'complete' | 'partial';
  failure?: AgentFailure;
  outputRef?: string;
  blocked?: AgentBlocked;
}

export function actorInput(context: AgentWorkflowContext): WorkflowActorInput {
  return {
    taskId: context.taskId,
    recover: context.recover,
    failure: context.failure,
    outputRef: context.outputRef,
    coverage: context.coverage,
    blocked: context.blocked,
  };
}
