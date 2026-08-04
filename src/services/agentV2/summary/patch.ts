/**
 * summary/patch.ts — SummaryPatch 校验与应用（BEV-362，纯逻辑）
 *
 * 模型只输出严格 Schema 的 SummaryPatch；代码负责版本、去重、引用校验、覆盖关系、原子写与裁剪。
 * 本文件是滚动摘要的可测核心，不含 IO 与模型调用。规则见 Linear BEV-362 §3。
 */

import {
  SUMMARY_SCHEMA_VERSION,
  messageRef,
  parseRef,
  type RollingSummary,
  type RollingSummaryState,
  type SummaryConstraint,
  type SummaryOpenThread,
  type SummaryPatch,
  type SummaryReferent,
} from '../protocol';
import { TOKEN_BUDGET, estimateStateTokens } from '../tokens';

export class SummaryPatchError extends Error {
  constructor(detail: string) {
    super(`Invalid SummaryPatch: ${detail}`);
    this.name = 'SummaryPatchError';
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** 严格校验模型输出的 SummaryPatch 外形（不校验 ref 真值——真值校验在 applySummaryPatch） */
export function assertSummaryPatch(value: unknown): asserts value is SummaryPatch {
  if (!isRecord(value)) throw new SummaryPatchError('expected an object');
  if (!nonEmptyString(value.summarizerVersion)) {
    throw new SummaryPatchError('summarizerVersion must be a non-empty string');
  }
  if (typeof value.coveredThroughMessageId !== 'string') {
    throw new SummaryPatchError('coveredThroughMessageId must be a string');
  }
  const arrays: Array<keyof SummaryPatch> = [
    'addUserProvidedContext', 'addConstraints', 'supersedeConstraintSourceIds',
    'addDecisions', 'upsertReferents', 'addPriorAnswers', 'upsertOpenThreads', 'addCorrections',
  ];
  for (const key of arrays) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined && !Array.isArray(v)) {
      throw new SummaryPatchError(`${String(key)} must be an array when present`);
    }
  }
}

// ───────────────────────── 元素级校验（A3-a）─────────────────────────
//
// assertSummaryPatch 只看外形（顶层字段类型、数组是不是数组），数组「里面」是什么一概不看：
// 模型吐一条 `{ value: '只看书' }` 缺 sourceMessageId 的约束，或者 `type: '来源'` 这种
// 越界枚举，都会被原样 push 进 state 一直躺到探测环。方向是**拒收防污染**：单条元素非法
// 就丢这一条并计数，不因此让整份 patch 降级（模型抄错一个字段不该让整轮摘要白跑）。

const CONSTRAINT_TYPES = new Set(['source', 'scope', 'time', 'format', 'language', 'depth']);
const CONSTRAINT_SCOPES = new Set(['turn', 'conversation']);
const CONSTRAINT_STATUSES = new Set(['active', 'superseded']);
const THREAD_STATUSES = new Set(['open', 'resolved', 'abandoned']);

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(x => typeof x === 'string');
}

/**
 * 逐元素过滤：非 object 或校验器返回 null 的元素单条拒收并计数。
 * items 为 undefined 时原样返回 undefined（「字段没给」与「字段给了空数组」语义不同）。
 */
function sanitizeArray<T>(
  items: unknown[] | undefined,
  validate: (item: Record<string, unknown>) => T | null,
  reject: () => void,
): T[] | undefined {
  if (items === undefined) return undefined;
  const out: T[] = [];
  for (const raw of items) {
    const v = isRecord(raw) ? validate(raw) : null;
    if (v === null) {
      reject();
      continue;
    }
    out.push(v);
  }
  return out;
}

export interface SanitizedSummaryPatch {
  patch: SummaryPatch;
  /** 元素级校验拒收的元素条数（缺必填 / 枚举越界 / 数组元素类型不符） */
  rejectedByShape: number;
}

/**
 * 元素级校验：在 assertSummaryPatch 的顶层外形校验之后，逐个数组元素查必填与枚举，
 * 非法元素单条剔除并计数，返回「只剩合法元素」的新 patch（不改入参）。
 *
 * 唯一的宽进口子是 constraint.status 缺省回填 'active'——模型经常省略它，而这个缺省值
 * 是确定的（新加的约束当然是生效中）；其余字段一律缺什么拒什么，不猜。
 */
export function sanitizeSummaryPatch(patch: SummaryPatch): SanitizedSummaryPatch {
  let rejectedByShape = 0;
  const reject = () => { rejectedByShape += 1; };

  const addUserProvidedContext = sanitizeArray(patch.addUserProvidedContext, (item) => (
    nonEmptyString(item.text) && nonEmptyString(item.sourceMessageId)
      ? { text: item.text, sourceMessageId: item.sourceMessageId }
      : null
  ), reject);

  const addConstraints = sanitizeArray(patch.addConstraints, (item) => {
    // status 缺省回填 'active'（唯一宽进口径，见函数头注释）
    const status = item.status === undefined ? 'active' : item.status;
    if (
      typeof item.type !== 'string' || !CONSTRAINT_TYPES.has(item.type)
      || !nonEmptyString(item.value)
      || typeof item.scope !== 'string' || !CONSTRAINT_SCOPES.has(item.scope)
      || !nonEmptyString(item.sourceMessageId)
      || typeof status !== 'string' || !CONSTRAINT_STATUSES.has(status)
    ) return null;
    return {
      type: item.type as SummaryConstraint['type'],
      value: item.value,
      scope: item.scope as SummaryConstraint['scope'],
      sourceMessageId: item.sourceMessageId,
      status: status as SummaryConstraint['status'],
    };
  }, reject);

  const addDecisions = sanitizeArray(patch.addDecisions, (item) => (
    nonEmptyString(item.text) && nonEmptyString(item.sourceMessageId) && isStringArray(item.relatedRefs)
      ? { text: item.text, sourceMessageId: item.sourceMessageId, relatedRefs: item.relatedRefs }
      : null
  ), reject);

  const upsertReferents = sanitizeArray(patch.upsertReferents, (item) => (
    nonEmptyString(item.expression) && nonEmptyString(item.targetRef)
      && nonEmptyString(item.label) && nonEmptyString(item.lastMentionMessageId)
      ? {
        expression: item.expression, targetRef: item.targetRef,
        label: item.label, lastMentionMessageId: item.lastMentionMessageId,
      }
      : null
  ), reject);

  const addPriorAnswers = sanitizeArray(patch.addPriorAnswers, (item) => (
    nonEmptyString(item.messageRef) && nonEmptyString(item.summary)
      && isStringArray(item.evidenceIds) && isStringArray(item.limitations)
      ? {
        messageRef: item.messageRef, summary: item.summary,
        evidenceIds: item.evidenceIds, limitations: item.limitations,
      }
      : null
  ), reject);

  const upsertOpenThreads = sanitizeArray(patch.upsertOpenThreads, (item) => (
    nonEmptyString(item.text) && nonEmptyString(item.sourceMessageId)
      && typeof item.status === 'string' && THREAD_STATUSES.has(item.status)
      ? {
        text: item.text, sourceMessageId: item.sourceMessageId,
        status: item.status as SummaryOpenThread['status'],
      }
      : null
  ), reject);

  const addCorrections = sanitizeArray(patch.addCorrections, (item) => (
    nonEmptyString(item.sourceMessageId) && nonEmptyString(item.supersededRef)
      && nonEmptyString(item.correction)
      ? {
        sourceMessageId: item.sourceMessageId, supersededRef: item.supersededRef,
        correction: item.correction,
      }
      : null
  ), reject);

  // 裸字符串数组：非字符串/空串同样单条拒收（拿它去匹配 sourceMessageId 只会是空转）
  const supersedeConstraintSourceIds = patch.supersedeConstraintSourceIds === undefined
    ? undefined
    : patch.supersedeConstraintSourceIds.filter((v) => {
      if (nonEmptyString(v)) return true;
      reject();
      return false;
    });

  // setActiveGoal：null 是「清空目标」的合法语义，保留；非法对象整体丢弃并计数
  let setActiveGoal = patch.setActiveGoal;
  if (setActiveGoal !== undefined && setActiveGoal !== null) {
    const goal: Record<string, unknown> = setActiveGoal;
    if (!nonEmptyString(goal.text) || !nonEmptyString(goal.sourceMessageId)) {
      setActiveGoal = undefined;
      reject();
    }
  }

  return {
    patch: {
      ...patch,
      setActiveGoal,
      addUserProvidedContext,
      addConstraints,
      supersedeConstraintSourceIds,
      addDecisions,
      upsertReferents,
      addPriorAnswers,
      upsertOpenThreads,
      addCorrections,
    },
    rejectedByShape,
  };
}

/** 空 state 的唯一定义（persistence 的解析兜底也复用它，避免两份字面量各自演进） */
export function emptyState(): RollingSummaryState {
  return {
    userProvidedContext: [],
    constraints: [],
    decisions: [],
    referents: [],
    priorAnswers: [],
    openThreads: [],
    corrections: [],
  };
}

/** 深拷贝 state：后续会改写元素对象（supersede / 线程状态），浅拷贝会污染调用方的 prev */
function cloneState(state: RollingSummaryState): RollingSummaryState {
  return structuredClone(state);
}

/**
 * 确定性裁剪：超出软上限时依次移除已解决/放弃线程、被覆盖约束、最旧历史回答。
 * 当前目标、有效约束、纠正、挂起决定绝不静默丢弃。
 */
function trimState(state: RollingSummaryState): RollingSummaryState {
  if (estimateStateTokens(state) <= TOKEN_BUDGET.summaryMax) return state;

  const trimmed: RollingSummaryState = {
    ...state,
    openThreads: state.openThreads.filter(t => t.status === 'open'),
    constraints: state.constraints.filter(c => c.status === 'active'),
  };
  // 仍超限：从最旧开始丢历史回答，保留当前目标/约束/纠正/挂起决定
  while (
    trimmed.priorAnswers.length > 0
    && estimateStateTokens(trimmed) > TOKEN_BUDGET.summaryMax
  ) {
    trimmed.priorAnswers = trimmed.priorAnswers.slice(1);
  }
  return trimmed;
}

/** 一次 patch 应用的质量计数（A3-a；A3-d 落 trace，用于观测模型输出质量） */
export interface SummaryPatchStats {
  /**
   * 各字段「命中」条数——通过全部校验、进入应用逻辑的元素数。
   * 内容去重（如同值约束）被跳过的仍计命中：这里量的是模型产出质量，不是 state 增量。
   */
  fieldCounts: {
    userProvidedContext: number;
    constraints: number;
    supersededConstraintSourceIds: number;
    decisions: number;
    referents: number;
    priorAnswers: number;
    openThreads: number;
    corrections: number;
  };
  /** 元素级外形校验拒收数（缺必填 / 枚举越界 / 类型不符） */
  rejectedByShape: number;
  /** ref 真值校验拒收数（模型编造的 messageId），含 referents */
  rejectedByRef: number;
}

export interface ApplyPatchResult {
  summary: RollingSummary;
  /** 因引用失效被拒绝的 referent expression（引用真值约束，见 §3） */
  rejectedReferents: string[];
  /** 本次应用的命中/拒收计数（A3-a） */
  stats: SummaryPatchStats;
}

export interface ApplySummaryPatchParams {
  prev: RollingSummary | null;
  patch: SummaryPatch;
  conversationId: string;
  sourceHash: string;
  /** 权威覆盖游标：由维护流程从本次挤出段末条派生，不采信模型输出 */
  coveredThroughMessageId: string;
  /** 权威摘要器版本：代码侧常量传入（避免 patch.ts 反向依赖 summarizer.ts） */
  summarizerVersion: string;
  /**
   * 判定 ref 是否真实存在于已知消息/资源引用集；referent 的 targetRef 与
   * lastMentionMessageId 必须都通过校验，否则该 referent 被拒绝（不入摘要，收集到 rejected）。
   */
  refValidator: (ref: string) => boolean;
}

/**
 * 应用 patch 得到新版摘要（纯函数）。
 *
 * 覆盖游标与摘要器版本一律以调用方给的权威值落库：这两个字段是代码可确定性推导的事实
 * （挤出段末条 / 代码常量），让模型输出决定它们等于把「摘要覆盖到哪」的账本交给模型编造。
 * 模型仍须输出这两字段（assertSummaryPatch 不放松），但只做一致性打点——不一致时 warn，
 * 不拒绝整份 patch（模型抄错一个 id 不该让整轮摘要降级）。
 *
 * A3-a：元素级校验（sanitizeSummaryPatch）在此内联执行，而不是只挂在生成流程上——
 * 保证「任何进 state 的元素都过了必填/枚举校验」这条不变式没有旁路（测试与未来调用点
 * 都走同一个门），stats.rejectedByShape 也因此与 rejectedByRef 出自同一次应用。
 */
export function applySummaryPatch(params: ApplySummaryPatchParams): ApplyPatchResult {
  const {
    prev, conversationId, sourceHash,
    coveredThroughMessageId, summarizerVersion, refValidator,
  } = params;
  const { patch, rejectedByShape } = sanitizeSummaryPatch(params.patch);
  const fieldCounts: SummaryPatchStats['fieldCounts'] = {
    userProvidedContext: 0, constraints: 0, supersededConstraintSourceIds: 0,
    decisions: 0, referents: 0, priorAnswers: 0, openThreads: 0, corrections: 0,
  };
  let rejectedByRef = 0;

  if (
    patch.coveredThroughMessageId !== coveredThroughMessageId
    || patch.summarizerVersion !== summarizerVersion
  ) {
    console.warn('[agentV2] SummaryPatch 打点字段与代码权威值不一致', {
      conversationId,
      patchCoveredThroughMessageId: patch.coveredThroughMessageId,
      authoritativeCoveredThroughMessageId: coveredThroughMessageId,
      patchSummarizerVersion: patch.summarizerVersion,
      authoritativeSummarizerVersion: summarizerVersion,
    });
  }

  // 深拷贝而非展开：下面会就地改写 constraint.status / openThread.status，
  // 浅拷贝只复制数组、元素仍与 prev 共享，patch 被丢弃时会留下已损坏的 prev。
  const state = cloneState(prev?.state ?? emptyState());

  if (patch.setActiveGoal !== undefined) {
    state.activeGoal = patch.setActiveGoal ?? undefined;
  }
  for (const item of patch.addUserProvidedContext ?? []) {
    fieldCounts.userProvidedContext += 1;
    if (!state.userProvidedContext.some(x => x.text === item.text && x.sourceMessageId === item.sourceMessageId)) {
      state.userProvidedContext.push(item);
    }
  }
  for (const sid of patch.supersedeConstraintSourceIds ?? []) {
    fieldCounts.supersededConstraintSourceIds += 1;
    for (const c of state.constraints) {
      if (c.sourceMessageId === sid) c.status = 'superseded';
    }
  }
  // ref 真值校验推广（A3-a）：约束的 sourceMessageId 也必须是真实消息 id——编造来源的
  // 约束一旦入库就是「谁也追不回来源、却一直生效」的幽灵规则，比不记录更糟。
  for (const c of patch.addConstraints ?? []) {
    if (!refValidator(c.sourceMessageId)) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.constraints += 1;
    if (!state.constraints.some(x => x.value === c.value && x.sourceMessageId === c.sourceMessageId)) {
      state.constraints.push(c);
    }
  }
  for (const d of patch.addDecisions ?? []) {
    fieldCounts.decisions += 1;
    if (!state.decisions.some(x => x.text === d.text && x.sourceMessageId === d.sourceMessageId)) {
      state.decisions.push(d);
    }
  }

  const rejectedReferents: string[] = [];
  for (const r of patch.upsertReferents ?? []) {
    if (!refValidator(r.targetRef) || !refValidator(r.lastMentionMessageId)) {
      rejectedReferents.push(r.expression);
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.referents += 1;
    // 落库形态恒为 message:<id> 前缀（约定，见 normalizeTargetRef）：模型可能直接输出裸
    // messageId，也可能输出已加前缀的 ref；写侧在此统一归一，probe/recall.ts 的
    // parseRef 消费时才有稳定的单一格式，无需读侧再猜测两种写法。
    upsertReferent(state.referents, { ...r, targetRef: normalizeTargetRef(r.targetRef) });
  }

  for (const a of patch.addPriorAnswers ?? []) {
    if (!refValidator(a.messageRef)) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.priorAnswers += 1;
    if (!state.priorAnswers.some(x => x.messageRef === a.messageRef)) state.priorAnswers.push(a);
  }
  for (const t of patch.upsertOpenThreads ?? []) {
    fieldCounts.openThreads += 1;
    const existing = state.openThreads.find(x => x.text === t.text);
    if (existing) existing.status = t.status;
    else state.openThreads.push(t);
  }
  // 纠正项两个 ref 都要真：sourceMessageId 是「纠正发生在哪」，supersededRef 是「纠正了谁」，
  // 任一编造都让这条纠正无从追溯（supersededRef 走 refValidator 既有的 extractMessageId
  // 宽容口径，裸 id 与 message:<id> 两种写法都认）。
  for (const c of patch.addCorrections ?? []) {
    if (!refValidator(c.sourceMessageId) || !refValidator(c.supersededRef)) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.corrections += 1;
    state.corrections.push(c);
  }
  if (patch.setPendingDecisionRef !== undefined) {
    state.pendingDecisionRef = patch.setPendingDecisionRef ?? undefined;
  }

  const summary: RollingSummary = {
    conversationId,
    version: (prev?.version ?? 0) + 1,
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion,
    status: 'current',
    coveredThroughMessageId,
    sourceHash,
    state: trimState(state),
  };
  return { summary, rejectedReferents, stats: { fieldCounts, rejectedByShape, rejectedByRef } };
}

function upsertReferent(referents: SummaryReferent[], r: SummaryReferent): void {
  const idx = referents.findIndex(x => x.expression === r.expression);
  if (idx >= 0) referents[idx] = r;
  else referents.push(r);
}

/**
 * referent.targetRef 落库形态归一化：约定恒为已知 ref 前缀形态（message:<id> / book:<id> / …）。
 * 模型可能按 summarizer 提示词直接输出裸 messageId，也可能输出已带前缀的 ref——
 * 已能被 parseRef 识别的（任意 kind）原样保留；否则视为「裸 messageId」，补 message: 前缀。
 * 只在 refValidator 通过后调用，故此时 ref 已确认真实存在，归一化不改变其指向。
 */
function normalizeTargetRef(ref: string): string {
  return parseRef(ref) ? ref : messageRef(ref);
}
