/**
 * research/planValidation.ts — 研究计划真值校验（BEV-363）
 *
 * 为什么不放进 protocol/validation.ts：那里的断言被 recovery / persistDecision 复用，
 * 拿不到任何上下文，只能校验外形；而计划的要害恰恰是「引用的资源是否真实存在、
 * 要求的来源是否真的可用」——没有上下文就校验不了。先例是 probe/refIndex.ts：
 * 模型编造的 ref 是预期输入，必须由持有真值的一侧拦下。
 *
 * 这里同时承担外形校验（ResearchPlan / ResearchPlanPatch 只有本模块一个消费方，
 * 不必在协议层再摆一份只做形状检查的断言）。校验失败一律抛 ProtocolValidationError，
 * 交给 PlannerService 的「一次修复重试」，绝不静默裁剪成一个我们没读懂的计划。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  type ResearchPlan,
  type ResearchPlanPatch,
  type ResearchPlanQuestion,
  type ResearchSource,
  type SearchAction,
} from '../protocol';
import { MAX_RESEARCH_QUESTIONS } from './limits';
import { fingerprintQuery } from './queryFingerprint';

const PROTOCOL = 'ResearchPlan';

export interface PlanValidationContext {
  researchSessionId: string;
  /** resolvedScope 里的真实资源 ref 全集 */
  allowedRefs: Set<string>;
  /** 'none' = 未限定范围，此时不允许出现任何 targetRefs（没有范围可指） */
  scopeStatus: 'none' | 'resolved';
  /** sourceConstraint 与工具可用性取交后的结果，由 capabilities 算出 */
  allowedSources: ResearchSource[];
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

function strArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    fail(`${field} must be a string array`);
  }
  return value as string[];
}

function checkRefs(refs: string[], ctx: PlanValidationContext, field: string): void {
  if (refs.length === 0) return;
  if (ctx.scopeStatus === 'none') fail(`${field} is not allowed when scope is unrestricted`);
  const unknown = refs.filter(ref => !ctx.allowedRefs.has(ref));
  if (unknown.length > 0) fail(`${field} references refs outside the resolved scope: ${unknown.join(', ')}`);
}

function checkSources(sources: string[], ctx: PlanValidationContext, field: string): ResearchSource[] {
  if (sources.length === 0) fail(`${field} must not be empty`);
  const invalid = sources.filter(s => s !== 'book' && s !== 'web');
  if (invalid.length > 0) fail(`${field} contains an unknown source: ${invalid.join(', ')}`);
  const unavailable = sources.filter(s => !ctx.allowedSources.includes(s as ResearchSource));
  if (unavailable.length > 0) fail(`${field} requires unavailable sources: ${unavailable.join(', ')}`);
  return sources as ResearchSource[];
}

/**
 * 校验问题列表。dependsOn 只允许指向 priorIds 或本列表中更靠前的问题——
 * 「只能向前指」天然排除环，不必再单独跑一遍拓扑检测。
 */
function parseQuestions(
  value: unknown,
  ctx: PlanValidationContext,
  priorIds: string[],
  field: string,
): ResearchPlanQuestion[] {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  if (value.length === 0) fail(`${field} must not be empty`);
  const known = new Set(priorIds);
  return value.map((raw, index) => {
    const item = record(raw, `${field}[${index}]`);
    const questionId = str(item.questionId, `${field}[${index}].questionId`);
    if (known.has(questionId)) fail(`duplicate questionId ${questionId}`);
    const dependsOn = strArray(item.dependsOn, `${field}[${index}].dependsOn`);
    const dangling = dependsOn.filter(id => !known.has(id));
    if (dangling.length > 0) {
      fail(`question ${questionId} depends on unknown or later questions: ${dangling.join(', ')}`);
    }
    const targetRefs = strArray(item.targetRefs, `${field}[${index}].targetRefs`);
    checkRefs(targetRefs, ctx, `question ${questionId} targetRefs`);
    const requiredSources = checkSources(
      strArray(item.requiredSources, `${field}[${index}].requiredSources`),
      ctx,
      `question ${questionId} requiredSources`,
    );
    known.add(questionId);
    return {
      questionId,
      question: str(item.question, `${field}[${index}].question`),
      dependsOn,
      targetRefs,
      requiredSources,
      ...(item.rationale === undefined
        ? {}
        : { rationale: str(item.rationale, `${field}[${index}].rationale`) }),
    };
  });
}

/**
 * 校验一批检索动作。readyIds 是当前可开搜的问题集合——动作打在依赖未满足的问题上，
 * 等于跳过前序结论直接猜方向，必须拦下。
 */
export function parseSearchActions(
  value: unknown,
  ctx: PlanValidationContext,
  questions: ResearchPlanQuestion[],
  readyIds: Set<string>,
  field: string,
): SearchAction[] {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  const byId = new Map(questions.map(q => [q.questionId, q]));
  const actionIds = new Set<string>();
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const item = record(raw, `${field}[${index}]`);
    const actionId = str(item.actionId, `${field}[${index}].actionId`);
    if (actionIds.has(actionId)) fail(`duplicate actionId ${actionId}`);
    actionIds.add(actionId);
    const questionId = str(item.questionId, `${field}[${index}].questionId`);
    const question = byId.get(questionId);
    if (!question) fail(`action ${actionId} targets unknown question ${questionId}`);
    if (!readyIds.has(questionId)) fail(`action ${actionId} targets question ${questionId} whose dependencies are unmet`);
    const [source] = checkSources([str(item.source, `${field}[${index}].source`)], ctx, `action ${actionId} source`);
    if (!question.requiredSources.includes(source)) {
      fail(`action ${actionId} uses ${source}, which question ${questionId} did not require`);
    }
    const query = str(item.query, `${field}[${index}].query`);
    const dupKey = `${questionId}|${source}|${fingerprintQuery(query)}`;
    if (seen.has(dupKey)) fail(`duplicate query for question ${questionId}: ${query}`);
    seen.add(dupKey);
    const targetRefs = item.targetRefs === undefined
      ? undefined
      : strArray(item.targetRefs, `${field}[${index}].targetRefs`);
    if (targetRefs) checkRefs(targetRefs, ctx, `action ${actionId} targetRefs`);
    if (item.freshness !== undefined
      && !['day', 'week', 'month', 'year'].includes(String(item.freshness))) {
      fail(`action ${actionId} has an invalid freshness`);
    }
    return {
      actionId,
      questionId,
      source,
      query,
      ...(targetRefs ? { targetRefs } : {}),
      ...(item.freshness === undefined
        ? {}
        : { freshness: item.freshness as SearchAction['freshness'] }),
    };
  });
}

/** Ready Set：依赖已全部满足的问题（计划刚生成时即 dependsOn 为空者） */
export function readyQuestionIds(
  questions: ResearchPlanQuestion[],
  resolvedIds: ReadonlySet<string> = new Set(),
): Set<string> {
  return new Set(
    questions
      .filter(q => q.dependsOn.every(id => resolvedIds.has(id)))
      .map(q => q.questionId),
  );
}

export function validateResearchPlan(raw: unknown, ctx: PlanValidationContext): ResearchPlan {
  const plan = record(raw, 'plan');
  if (plan.schemaVersion !== AGENT_V2_SCHEMA_VERSION) fail('unsupported schemaVersion');
  if (!['single', 'decomposed'].includes(String(plan.planType))) fail('invalid planType');
  const planType = plan.planType as ResearchPlan['planType'];
  const questions = parseQuestions(plan.questions, ctx, [], 'questions');
  if (questions.length > MAX_RESEARCH_QUESTIONS) {
    fail(`too many questions: ${questions.length} > ${MAX_RESEARCH_QUESTIONS}`);
  }
  if (planType === 'single' && questions.length !== 1) {
    fail('planType "single" must contain exactly one question');
  }
  if (planType === 'decomposed' && questions.length < 2) {
    fail('planType "decomposed" must contain at least two questions');
  }
  const initialActions = parseSearchActions(
    plan.initialActions,
    ctx,
    questions,
    readyQuestionIds(questions),
    'initialActions',
  );
  if (initialActions.length === 0) fail('initialActions must not be empty');
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    // researchSessionId 由代码持有（operationId 派生），模型给什么都不采信
    researchSessionId: ctx.researchSessionId,
    planType,
    reasonCodes: strArray(plan.reasonCodes, 'reasonCodes'),
    questions,
    initialActions,
  };
}

/** 计划增量：新问题的 dependsOn 可以指向既有问题，questionId 不得与既有冲突 */
export function validateResearchPlanPatch(
  raw: unknown,
  ctx: PlanValidationContext,
  existing: ResearchPlanQuestion[],
): ResearchPlanPatch {
  const patch = record(raw, 'planPatch');
  const existingIds = existing.map(q => q.questionId);
  const addQuestions = parseQuestions(patch.addQuestions, ctx, existingIds, 'planPatch.addQuestions');
  if (existing.length + addQuestions.length > MAX_RESEARCH_QUESTIONS) {
    fail(`planPatch would exceed ${MAX_RESEARCH_QUESTIONS} questions`);
  }
  return { addQuestions };
}
