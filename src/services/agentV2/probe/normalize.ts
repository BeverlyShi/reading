/**
 * probe/normalize.ts — 模型原始 JSON → ProbeDecision（BEV-361）
 *
 * ⚠️ 不变量：normalize 的结果就是**落库值**（operation.result）。恢复重放从
 * agent_operations.result 读回时只过 assertProbeDecision（纯外形），**不会再过 normalize**，
 * 因此 ref 真值校验与各项改判必须在 ProbeService 返回前完成。把归一化挪到 actor 侧看起来
 * 更「分层」，实际是给脏数据落库开了口子。
 *
 * 顺序：前置钉死 → 来源约束合并 → scope 真值校验与分级降级 → 组装 → assertProbeDecision。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertProbeDecision,
  type ProbeContext,
  type ProbeDecision,
  type ResolvedScope,
  type ScopeTarget,
  type SourceConstraint,
} from '../protocol';
import {
  buildRefIndex,
  describeRefIndex,
  validateTargets,
  type RefIndexEntry,
  type RefRejection,
} from './refIndex';

const PROTOCOL = 'ProbeDecision';
const MAX_CANDIDATES = 4;
const SOURCE_MODES = ['none', 'book_only', 'web_required', 'no_retrieval'] as const;

type Raw = Record<string, unknown>;
type DirectBasis = Extract<ProbeDecision, { kind: 'direct' }>['basis'];

export type RefRejectionListener = (rejection: RefRejection) => void;

function record(value: unknown, field: string): Raw {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProtocolValidationError(PROTOCOL, `${field} 必须是对象`);
  }
  return value as Raw;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function sourceMode(value: unknown): SourceConstraint['mode'] | null {
  // 容忍 "none" 这类字符串简写：语义无歧义，按 { mode } 等价处理
  // （同 parseJsonLoose 的容错哲学——纯外形瑕疵不该让整轮探测失败）。
  const mode = typeof value === 'string' ? value : record(value ?? {}, 'sourceConstraint').mode;
  const found = SOURCE_MODES.find(m => m === mode);
  return found ?? null;
}

/** 只取外形合法的 target；缺 ref 的条目直接丢弃（没有 ref 就无从校验真值，也无从报告） */
function rawTargets(value: unknown): ScopeTarget[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (typeof item !== 'object' || item === null) return [];
    const t = item as Raw;
    const ref = text(t.ref);
    if (!ref) return [];
    return [{
      type: String(t.type) as ScopeTarget['type'],
      ref,
      label: text(t.label) ?? ref,
    }];
  });
}

/**
 * 用户在决策卡上的选择是**事实**，不是给模型的提示：kind 在调模型前就由代码钉死。
 * 「Prompt 建议 + 兜底改判」是两次都可能错；前置钉死是结构上不可能错。
 */
function pinnedBy(context: ProbeContext): 'allow_once' | 'keep_restricted' | undefined {
  const id = context.task.pendingDecision?.selectedOption?.id;
  if (id === 'allow_once' || context.task.retrievalGrant === 'allow_once') return 'allow_once';
  if (id === 'keep_restricted') return 'keep_restricted';
  return undefined;
}

/**
 * 来源约束优先级（需求 §3）：本轮明确要求 > 有效会话级约束 > none。
 * 历史单轮约束不参与（它压根不进 sessionSourceConstraint，见 context/probeContext.ts）。
 */
function mergeSourceConstraint(raw: unknown, context: ProbeContext): SourceConstraint {
  const turn = sourceMode(raw);
  if (turn && turn !== 'none') return { mode: turn };
  const session = context.task.sessionSourceConstraint;
  if (session && session.mode !== 'none') return session;
  return { mode: 'none' };
}

interface ScopeOutcome {
  scope: ResolvedScope;
  /** 因范围降级而必须改判的 kind（例如候选不足以澄清） */
  forcedKind?: 'investigate';
}

/**
 * scope 全部失效后的降级——一律降 none 是错的：那等于把用户明确的「只看这本书」
 * 变成全域检索，正好违背用户的显式约束。
 */
function fallbackScope(
  context: ProbeContext,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
): ResolvedScope {
  if (constraint.mode === 'none') return { status: 'none' };
  const book = context.focus?.currentBook;
  if (book) {
    return {
      status: 'resolved',
      confidence: 'low',
      targets: [{ type: 'current_book', ref: book.ref, label: book.label }],
    };
  }
  // 有来源约束、又没有任何合法范围可回落：不自造范围，交给一次修复重试
  throw new ProtocolValidationError(
    PROTOCOL,
    `resolvedScope 中没有一个合法 ref；可引用的资源只有：${describeRefIndex(index)}`,
  );
}

function resolveScope(
  raw: unknown,
  context: ProbeContext,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
  onRefRejected?: RefRejectionListener,
): ScopeOutcome {
  const scope = record(raw ?? { status: 'none' }, 'resolvedScope');
  const status = String(scope.status);
  if (status === 'none') return { scope: { status: 'none' } };

  const ambiguous = status === 'ambiguous';
  const { kept, rejections } = validateTargets(
    rawTargets(ambiguous ? scope.candidates : scope.targets),
    index,
  );
  rejections.forEach(rejection => onRefRejected?.(rejection));

  if (ambiguous) {
    // 候选 ≥2 才谈得上澄清；超过 4 个截断（需求 §6「2～4 个」）
    if (kept.length >= 2) {
      return { scope: { status: 'ambiguous', candidates: kept.slice(0, MAX_CANDIDATES) } };
    }
    if (kept.length === 1) {
      // 只剩一个合法候选 → 没有歧义可澄清，直接按低置信度范围继续
      return {
        scope: { status: 'resolved', confidence: 'low', targets: kept },
        forcedKind: 'investigate',
      };
    }
    return { scope: fallbackScope(context, constraint, index), forcedKind: 'investigate' };
  }

  if (kept.length === 0) return { scope: fallbackScope(context, constraint, index) };
  const confidence = scope.confidence === 'high' ? 'high' : 'low';
  return { scope: { status: 'resolved', confidence, targets: kept } };
}

function requireQuestion(raw: unknown, hint: string): string {
  const question = text(raw);
  if (!question) throw new ProtocolValidationError(PROTOCOL, `${hint}缺少 resolvedQuestion`);
  return question;
}

export interface NormalizeProbeDecisionInput {
  raw: unknown;
  context: ProbeContext;
  onRefRejected?: RefRejectionListener;
}

export function normalizeProbeDecision(input: NormalizeProbeDecisionInput): ProbeDecision {
  const { context } = input;
  const raw = record(input.raw, '模型输出');
  const index = buildRefIndex(context);
  const pinned = pinnedBy(context);

  // 保持不检索：约束仍在，形态钉死为「说明证据边界」，不再回到 restricted 死循环
  const constraint: SourceConstraint = pinned === 'keep_restricted'
    ? { mode: 'no_retrieval' }
    : pinned === 'allow_once'
      ? { mode: 'none' }
      : mergeSourceConstraint(raw.sourceConstraint, context);

  const outcome = resolveScope(raw.resolvedScope, context, constraint, index, input.onRefRejected);

  let kind = String(raw.kind);
  if (pinned === 'keep_restricted') kind = 'direct';
  if (pinned === 'allow_once' && kind === 'restricted') {
    console.warn('[agentV2] 用户已授权本次检索，模型仍输出 restricted，已改判 investigate');
    kind = 'investigate';
  }
  if (outcome.forcedKind && kind === 'clarify') kind = outcome.forcedKind;
  if (kind === 'clarify' && outcome.scope.status !== 'ambiguous') kind = 'investigate';

  const decision = buildDecision(kind, raw, constraint, outcome.scope, pinned);
  assertProbeDecision(decision);
  return decision;
}

function buildDecision(
  kind: string,
  raw: Raw,
  sourceConstraint: SourceConstraint,
  scope: ResolvedScope,
  pinned?: 'allow_once' | 'keep_restricted',
): ProbeDecision {
  const schemaVersion = AGENT_V2_SCHEMA_VERSION;
  if (kind === 'clarify') {
    if (scope.status !== 'ambiguous') {
      throw new ProtocolValidationError(PROTOCOL, 'clarify 需要 ambiguous 范围');
    }
    const question = text(raw.clarificationQuestion);
    if (!question) throw new ProtocolValidationError(PROTOCOL, 'clarify 缺少 clarificationQuestion');
    return {
      schemaVersion,
      kind: 'clarify',
      resolvedQuestion: null,
      resolvedScope: scope,
      sourceConstraint,
      clarificationQuestion: question,
    };
  }

  if (scope.status === 'ambiguous') {
    throw new ProtocolValidationError(PROTOCOL, '非 clarify 分支不得携带 ambiguous 范围');
  }

  if (kind === 'restricted') {
    // 不替用户「补」一条禁检索约束：restricted 的前提是用户明确禁止检索，
    // 合并后的约束不是 no_retrieval 说明模型判断与约束自相矛盾 → 交修复重试。
    if (sourceConstraint.mode !== 'no_retrieval') {
      throw new ProtocolValidationError(PROTOCOL, 'restricted 要求 sourceConstraint 为 no_retrieval');
    }
    return {
      schemaVersion,
      kind: 'restricted',
      resolvedQuestion: requireQuestion(raw.resolvedQuestion, 'restricted '),
      resolvedScope: scope,
      sourceConstraint: { mode: 'no_retrieval' },
      reason: 'evidence_required_but_retrieval_forbidden',
    };
  }

  if (kind === 'direct') {
    const basis: DirectBasis = pinned === 'keep_restricted'
      ? 'evidence_boundary'
      : (raw.basis as DirectBasis);
    return {
      schemaVersion,
      kind: 'direct',
      // 由 clarify 改判而来时模型没给问题（clarify 分支恒为 null）→ 抛错走一次修复重试，
      // 不自造问题文本：自造等于替用户决定他问的是什么。
      resolvedQuestion: requireQuestion(raw.resolvedQuestion, 'direct '),
      resolvedScope: scope,
      sourceConstraint,
      basis,
    };
  }

  return {
    schemaVersion,
    kind: 'investigate',
    resolvedQuestion: requireQuestion(raw.resolvedQuestion, 'investigate '),
    resolvedScope: scope,
    sourceConstraint,
  };
}
