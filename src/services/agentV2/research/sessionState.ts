/**
 * research/sessionState.ts — 研究过程态的落库形状与重启还原（BEV-363）
 *
 * 每问题的「题面 + 阶段结论 + 上一轮归一结果」存进 agent_research_state.normalized_result
 * （JSON 列，无需 schema 迁移，见 BEV-363 决策三）。loadResearchState 只还原
 * status / attemptHistory / evidenceIds 三样，题面、findingSummary、remainingGap 与命中缓存
 * 都没有对应的列——而这些正是断点续跑与最终 ResearchOutput 所必需的，故一并塞进本载荷。
 *
 * 还原是「全有或全无」：任何一行读不回来就整体放弃续跑、重新规划。理由见 hydrateSession。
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
  /** 协议里在 ResearchQuestionState 上，但 agent_research_state 没有对应列，故随载荷走 */
  findingSummary?: string;
  remainingGap?: string;
}

export function newQuestionState(questionId: string): ResearchQuestionState {
  return { questionId, status: 'pending', attemptHistory: [], evidenceIds: [] };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/**
 * 运行时校验载荷形状。这是唯一一处「模型产物绕过 planValidation 重新进入内存」的入口：
 * 计划新生成时逐条校验过，重启还原时却是从 JSON 列裸读回来的。少了这道检查，一行由旧版本
 * 写下的 spec（例如还没有 targetRefs / requiredSources）会一路流进 Supervisor 的问题全集，
 * 直到 parseSearchActions 在 undefined 上取值抛 TypeError——那时已经烧掉两次模型调用，
 * 且每次重试都会以同样方式死掉，错误信息还指向模型而不是这行陈旧数据。
 */
export function isQuestionPayload(value: unknown): value is QuestionPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  const spec = payload.spec as Record<string, unknown> | undefined;
  if (typeof spec !== 'object' || spec === null) return false;
  if (typeof spec.questionId !== 'string' || typeof spec.question !== 'string') return false;
  if (!isStringArray(spec.dependsOn) || !isStringArray(spec.targetRefs)) return false;
  if (!isStringArray(spec.requiredSources)) return false;
  if (!Array.isArray(payload.results)) return false;
  return true;
}

export interface HydratedSession {
  states: Map<string, ResearchQuestionState>;
  questions: ResearchPlanQuestion[];
  resultCache: Map<string, NormalizedSearchResult>;
}

/**
 * 必须每次新建，不能用模块级常量：researchService 拿到返回值后直接往 states 与
 * resultCache 里写。共享同一份 Map 会让每个新会话继承此前所有会话的命中缓存与问题
 * 状态——decisionValidation 的 knownResultRefs 据此把陈旧 ref 当合法，零增量判定也
 * 会把首轮命中误记为「已见过」。
 */
function emptySession(): HydratedSession {
  return { states: new Map(), questions: [], resultCache: new Map() };
}

/**
 * 把持久化的进展与载荷合成回内存态。
 *
 * 任何一行的载荷缺失或形状不合，整体放弃续跑（返回空，调用方据此重新规划）。
 * 不能只跳过坏行继续：被跳过的问题会同时从 questions 和 states 里消失，而 coverage
 * 只按幸存的 questions 计算 unresolvedQuestionIds——一个从没被检索过的问题就这样
 * 变成了 coverage.status = 'complete'，作答环会被告知「研究已完整」。
 * 宁可多花一次 Planner 调用重来，也不能把没查过的问题报成查完了。
 */
export function hydrateSession(
  persisted: ResearchState | null,
  payloads: Map<string, unknown>,
): HydratedSession {
  const rows = persisted?.questions ?? [];
  if (rows.length === 0) return emptySession();

  const states = new Map<string, ResearchQuestionState>();
  const questions: ResearchPlanQuestion[] = [];
  const resultCache = new Map<string, NormalizedSearchResult>();
  for (const state of rows) {
    const payload = payloads.get(state.questionId);
    if (!isQuestionPayload(payload)) {
      console.warn(
        `[agentV2] 研究会话载荷不可用（questionId=${state.questionId}），放弃续跑并重新规划`,
      );
      return emptySession();
    }
    states.set(state.questionId, {
      ...state,
      // 这两个字段没有 DB 列，loadResearchState 还原不出来，只能从载荷里补回。
      // 漏补的后果是「有证据支撑」的 finding 配上「什么都没找到」的结论一起交给作答环。
      ...(payload.findingSummary ? { findingSummary: payload.findingSummary } : {}),
      ...(payload.remainingGap ? { remainingGap: payload.remainingGap } : {}),
    });
    questions.push(payload.spec);
    for (const result of payload.results) resultCache.set(result.resultRef, result);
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
