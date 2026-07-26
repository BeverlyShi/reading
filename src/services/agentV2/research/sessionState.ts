/**
 * research/sessionState.ts — 研究过程态的落库形状与重启还原（BEV-363）
 *
 * 每问题的「题面 + 上一轮归一结果」存进 agent_research_state.normalized_result（JSON 列，
 * 无需 schema 迁移，见 BEV-363 决策三）。loadResearchState 只还原进展，还原不了题面与
 * 命中缓存，而这两样正是断点续跑所必需的。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  type NormalizedSearchResult,
  type ResearchPlan,
  type ResearchPlanQuestion,
  type ResearchQuestionState,
  type ResearchState,
} from '../protocol';

/** 持久化在 normalized_result 里的每问题载荷 */
export interface QuestionPayload {
  spec: ResearchPlanQuestion;
  results: NormalizedSearchResult[];
}

export function newQuestionState(questionId: string): ResearchQuestionState {
  return { questionId, status: 'pending', attemptHistory: [], evidenceIds: [] };
}

export interface HydratedSession {
  states: Map<string, ResearchQuestionState>;
  questions: ResearchPlanQuestion[];
  resultCache: Map<string, NormalizedSearchResult>;
}

/** 把持久化的进展与载荷合成回内存态。题面缺失的行直接跳过——没有题面就无从续跑 */
export function hydrateSession(
  persisted: ResearchState | null,
  payloads: Map<string, unknown>,
): HydratedSession {
  const states = new Map<string, ResearchQuestionState>();
  const questions: ResearchPlanQuestion[] = [];
  const resultCache = new Map<string, NormalizedSearchResult>();
  for (const state of persisted?.questions ?? []) {
    const payload = payloads.get(state.questionId) as QuestionPayload | undefined;
    if (!payload?.spec) continue;
    states.set(state.questionId, state);
    questions.push(payload.spec);
    for (const result of payload.results ?? []) resultCache.set(result.resultRef, result);
  }
  return { states, questions, resultCache };
}

/**
 * 重启后从持久化载荷还原计划。planType 与 reasonCodes 不落库——它们只进 Supervisor
 * 的展示上下文，不参与控制流；为它们加一次 schema 迁移不划算。
 */
export function reconstructPlan(
  researchSessionId: string,
  questions: ResearchPlanQuestion[],
): ResearchPlan {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId,
    planType: questions.length > 1 ? 'decomposed' : 'single',
    reasonCodes: ['resumed_from_persisted_state'],
    questions,
    initialActions: [],
  };
}
