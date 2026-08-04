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

export interface ApplyPatchResult {
  summary: RollingSummary;
  /** 因引用失效被拒绝的 referent expression（引用真值约束，见 §3） */
  rejectedReferents: string[];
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
 */
export function applySummaryPatch(params: ApplySummaryPatchParams): ApplyPatchResult {
  const {
    prev, patch, conversationId, sourceHash,
    coveredThroughMessageId, summarizerVersion, refValidator,
  } = params;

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
    if (!state.userProvidedContext.some(x => x.text === item.text && x.sourceMessageId === item.sourceMessageId)) {
      state.userProvidedContext.push(item);
    }
  }
  for (const sid of patch.supersedeConstraintSourceIds ?? []) {
    for (const c of state.constraints) {
      if (c.sourceMessageId === sid) c.status = 'superseded';
    }
  }
  for (const c of patch.addConstraints ?? []) {
    if (!state.constraints.some(x => x.value === c.value && x.sourceMessageId === c.sourceMessageId)) {
      state.constraints.push(c);
    }
  }
  for (const d of patch.addDecisions ?? []) {
    if (!state.decisions.some(x => x.text === d.text && x.sourceMessageId === d.sourceMessageId)) {
      state.decisions.push(d);
    }
  }

  const rejectedReferents: string[] = [];
  for (const r of patch.upsertReferents ?? []) {
    if (!refValidator(r.targetRef) || !refValidator(r.lastMentionMessageId)) {
      rejectedReferents.push(r.expression);
      continue;
    }
    // 落库形态恒为 message:<id> 前缀（约定，见 normalizeTargetRef）：模型可能直接输出裸
    // messageId，也可能输出已加前缀的 ref；写侧在此统一归一，probe/recall.ts 的
    // parseRef 消费时才有稳定的单一格式，无需读侧再猜测两种写法。
    upsertReferent(state.referents, { ...r, targetRef: normalizeTargetRef(r.targetRef) });
  }

  for (const a of patch.addPriorAnswers ?? []) {
    if (!state.priorAnswers.some(x => x.messageRef === a.messageRef)) state.priorAnswers.push(a);
  }
  for (const t of patch.upsertOpenThreads ?? []) {
    const existing = state.openThreads.find(x => x.text === t.text);
    if (existing) existing.status = t.status;
    else state.openThreads.push(t);
  }
  for (const c of patch.addCorrections ?? []) {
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
  return { summary, rejectedReferents };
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
