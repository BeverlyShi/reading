/**
 * context/researchContext.ts — 研究上下文纯函数组装（BEV-362）
 *
 * 研究环不接收原始对话和滚动摘要，只接收探测环冻结的独立任务。见 Linear BEV-362 §5：
 *  - buildResearchBaseContext：共享基础（任务边界 + 范围内资源 + 工具与预算），给 Planner。
 *  - buildSupervisorContext：共享基础 + 计划/状态/当前问题证据/尝试史/剩余预算，每轮重建。
 * 纯函数，无副作用；资源/工具/预算由调用层（ResearchService，BEV-363）传入，本文件不查库。
 * 任务边界（resolvedQuestion/resolvedScope/sourceConstraint）来自 investigate 决策，研究环不得改写。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  type FrozenTask,
  type PlannerContext,
  type ProbeDecision,
  type ResearchAttempt,
  type ResearchBaseContext,
  type ResearchBudget,
  type ResearchPlan,
  type ResearchState,
  type ResourceDescriptor,
  type ScopeTarget,
  type SearchActionOutcome,
  type SupervisorContext,
} from '../protocol';
import type { Evidence } from '../protocol';

type InvestigateDecision = Extract<ProbeDecision, { kind: 'investigate' }>;

export interface BuildResearchBaseContextInput {
  task: FrozenTask;
  decision: InvestigateDecision;
  resources?: ResourceDescriptor[];
  tools?: string[];
  budget?: ResearchBudget;
}

const EMPTY_BUDGET: ResearchBudget = { searchCalls: 0, readCalls: 0, timeMs: 0 };

function scopeTargets(decision: InvestigateDecision): ScopeTarget[] {
  return decision.resolvedScope.status === 'resolved' ? decision.resolvedScope.targets : [];
}

export function buildResearchBaseContext(
  input: BuildResearchBaseContextInput,
): ResearchBaseContext {
  const scope = input.decision.resolvedScope;
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    task: {
      resolvedQuestion: input.decision.resolvedQuestion,
      resolvedScope: scopeTargets(input.decision),
      // 保留 scope 语义与置信度：空数组既可能是「全域检索」也可能是「范围内无资源」，
      // 且 low confidence 的推测范围必须让研究环知道，否则会把猜测当权威、白烧预算。
      scopeStatus: scope.status,
      scopeConfidence: scope.status === 'resolved' ? scope.confidence : undefined,
      sourceConstraint: input.decision.sourceConstraint,
      answerRequirements: input.task.contract.answerRequirements,
    },
    resources: input.resources ?? [],
    tools: input.tools ?? [],
    budget: input.budget ?? EMPTY_BUDGET,
  };
}

/** Planner 只接收共享基础 */
export function buildPlannerContext(input: BuildResearchBaseContextInput): PlannerContext {
  return buildResearchBaseContext(input);
}

export interface BuildSupervisorContextInput {
  base: ResearchBaseContext;
  plan: ResearchPlan;
  researchState: ResearchState;
  /** 本批覆盖的问题（BEV-363 由单问题改为批次，理由见 SupervisorContext 注释） */
  currentQuestionIds: string[];
  batch: SearchActionOutcome[];
  /** 只加载与本批问题相关的证据，而非完整 Evidence Ledger */
  relevantEvidence: Evidence[];
  remainingBudget: ResearchBudget;
}

function attemptHistoryFor(state: ResearchState, questionIds: string[]): ResearchAttempt[] {
  const wanted = new Set(questionIds);
  return state.questions
    .filter(q => wanted.has(q.questionId))
    .flatMap(q => q.attemptHistory);
}

export function buildSupervisorContext(
  input: BuildSupervisorContextInput,
): SupervisorContext {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    base: input.base,
    plan: input.plan,
    researchState: input.researchState,
    currentQuestionIds: input.currentQuestionIds,
    batch: input.batch,
    relevantEvidence: input.relevantEvidence,
    attemptHistory: attemptHistoryFor(input.researchState, input.currentQuestionIds),
    remainingBudget: input.remainingBudget,
  };
}
