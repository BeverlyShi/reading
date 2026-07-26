/**
 * research/decisionValidation.ts — Supervisor 决策真值校验（BEV-363）
 *
 * 与 planValidation 同理，必须持有上下文才能校验的三件事：
 *  - 评估/证据只能落在计划里真实存在的问题上；
 *  - 证据只能引用本轮真实检索回来、且可引用（有 CFI）的结果；
 *  - 下一批动作只能打在依赖已满足、且尚未收口的问题上。
 * 模型不写引文、不造 id、不定 researchSessionId——那些一律由代码持有。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  type EvidenceRegistration,
  type ResearchPlanQuestion,
  type ResearchQuestionEvaluation,
  type ResearchSupervisorDecision,
} from '../protocol';
import {
  parseSearchActions,
  readyQuestionIds,
  validateResearchPlanPatch,
  type PlanValidationContext,
} from './planValidation';

const PROTOCOL = 'ResearchSupervisorDecision';

export interface SupervisorValidationContext {
  plan: PlanValidationContext;
  questions: ResearchPlanQuestion[];
  /**
   * 本批要求给出评估的问题。漏评不是「没意见」——主循环拿不到判断就只能替模型
   * 猜一个 outcome 写进 attemptHistory，而那条历史下一轮又会被当成事实回喂给模型。
   */
  batchQuestionIds: string[];
  resolvedQuestionIds: ReadonlySet<string>;
  blockedQuestionIds: ReadonlySet<string>;
  /** 本次研究已缓存的全部归一结果 ref */
  knownResultRefs: ReadonlySet<string>;
  /** 其中可作为证据引用的子集（有 CFI 的书籍 chunk / 全部 web 结果） */
  citableResultRefs: ReadonlySet<string>;
}

function fail(detail: string): never {
  throw new ProtocolValidationError(PROTOCOL, detail);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} must be a non-empty string`);
  return (value as string).trim();
}

function optionalStr(value: unknown, field: string): string | undefined {
  return value === undefined || value === null ? undefined : str(value, field);
}

function parseEvaluations(
  value: unknown,
  questionIds: ReadonlySet<string>,
): ResearchQuestionEvaluation[] {
  if (!Array.isArray(value)) fail('questionEvaluations must be an array');
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const item = record(raw, `questionEvaluations[${index}]`);
    const questionId = str(item.questionId, `questionEvaluations[${index}].questionId`);
    if (!questionIds.has(questionId)) fail(`evaluation targets unknown question ${questionId}`);
    if (seen.has(questionId)) fail(`duplicate evaluation for question ${questionId}`);
    seen.add(questionId);
    if (!['in_progress', 'resolved', 'blocked'].includes(String(item.status))) {
      fail(`invalid status for question ${questionId}`);
    }
    if (!['useful', 'empty', 'irrelevant', 'failed'].includes(String(item.outcome))) {
      fail(`invalid outcome for question ${questionId}`);
    }
    const findingSummary = optionalStr(item.findingSummary, `questionEvaluations[${index}].findingSummary`);
    const remainingGap = optionalStr(item.remainingGap, `questionEvaluations[${index}].remainingGap`);
    return {
      questionId,
      status: item.status as ResearchQuestionEvaluation['status'],
      outcome: item.outcome as ResearchQuestionEvaluation['outcome'],
      ...(findingSummary ? { findingSummary } : {}),
      ...(remainingGap ? { remainingGap } : {}),
    };
  });
}

function parseRegistrations(
  value: unknown,
  questionIds: ReadonlySet<string>,
  ctx: SupervisorValidationContext,
): EvidenceRegistration[] {
  if (!Array.isArray(value)) fail('evidenceRegistrations must be an array');
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const item = record(raw, `evidenceRegistrations[${index}]`);
    const questionId = str(item.questionId, `evidenceRegistrations[${index}].questionId`);
    if (!questionIds.has(questionId)) fail(`evidence targets unknown question ${questionId}`);
    const resultRef = str(item.resultRef, `evidenceRegistrations[${index}].resultRef`);
    if (!ctx.knownResultRefs.has(resultRef)) fail(`unknown resultRef ${resultRef}`);
    if (!ctx.citableResultRefs.has(resultRef)) fail(`resultRef ${resultRef} is not citable`);
    const key = `${questionId}|${resultRef}`;
    if (seen.has(key)) fail(`duplicate evidence registration ${key}`);
    seen.add(key);
    if (!['supports', 'contradicts'].includes(String(item.relation))) {
      fail(`invalid relation for ${resultRef}`);
    }
    return {
      questionId,
      resultRef,
      claim: str(item.claim, `evidenceRegistrations[${index}].claim`),
      relation: item.relation as EvidenceRegistration['relation'],
    };
  });
}

export interface ValidatedSupervisorDecision {
  decision: ResearchSupervisorDecision;
  /** 应用 planPatch 后的完整问题列表，主循环直接采用 */
  questions: ResearchPlanQuestion[];
}

export function validateSupervisorDecision(
  raw: unknown,
  ctx: SupervisorValidationContext,
): ValidatedSupervisorDecision {
  const decision = record(raw, 'decision');
  const kind = String(decision.kind);
  if (!['continue', 'complete', 'blocked', 'needs_clarification'].includes(kind)) {
    fail('invalid kind');
  }

  const knownIds = new Set(ctx.questions.map(q => q.questionId));
  const evaluations = parseEvaluations(decision.questionEvaluations, knownIds);
  const evaluated = new Set(evaluations.map(e => e.questionId));
  const unevaluated = ctx.batchQuestionIds.filter(id => !evaluated.has(id));
  if (unevaluated.length > 0) {
    fail(`missing evaluation for questions in this batch: ${unevaluated.join(', ')}`);
  }
  const registrations = parseRegistrations(decision.evidenceRegistrations, knownIds, ctx);

  const patch = decision.planPatch === undefined || decision.planPatch === null
    ? undefined
    : validateResearchPlanPatch(decision.planPatch, ctx.plan, ctx.questions);
  const questions = patch ? [...ctx.questions, ...patch.addQuestions] : ctx.questions;

  const resolved = new Set(ctx.resolvedQuestionIds);
  const blocked = new Set(ctx.blockedQuestionIds);
  evaluations.forEach(e => {
    if (e.status === 'resolved') resolved.add(e.questionId);
    if (e.status === 'blocked') blocked.add(e.questionId);
  });
  const ready = new Set(
    [...readyQuestionIds(questions, resolved)].filter(id => !resolved.has(id) && !blocked.has(id)),
  );
  const nextActions = parseSearchActions(
    decision.nextActions,
    ctx.plan,
    questions,
    ready,
    'nextActions',
  );

  const blockedReason = optionalStr(decision.blockedReason, 'blockedReason');
  const message = optionalStr(decision.message, 'message');

  // 出口自洽：continue 不给动作会让循环空转一轮，complete 还带动作说明模型自己没想清楚
  if (kind === 'continue' && nextActions.length === 0) fail('continue requires at least one next action');
  if (kind !== 'continue' && nextActions.length > 0) fail(`${kind} must not schedule further actions`);
  if (kind === 'blocked') {
    if (!['source_unavailable', 'required_material_missing'].includes(String(blockedReason))) {
      fail('blocked requires blockedReason of source_unavailable or required_material_missing');
    }
    if (!message) fail('blocked requires a message');
  }
  if (kind === 'needs_clarification' && !message) {
    fail('needs_clarification requires the question to ask the user');
  }

  return {
    decision: {
      // 同 ResearchPlan：schemaVersion 由代码持有，模型不必也不该输出
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: kind as ResearchSupervisorDecision['kind'],
      questionEvaluations: evaluations,
      evidenceRegistrations: registrations,
      nextActions,
      ...(patch ? { planPatch: patch } : {}),
      ...(kind === 'blocked'
        ? { blockedReason: blockedReason as ResearchSupervisorDecision['blockedReason'] }
        : {}),
      ...(message ? { message } : {}),
    },
    questions,
  };
}
