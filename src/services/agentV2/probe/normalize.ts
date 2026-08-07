/**
 * probe/normalize.ts — 首轮工具调用 → ProbeDecision（BEV-369）
 *
 * ⚠️ 不变量（沿自 BEV-361）：normalize 的结果就是**落库值**（operation.result）。恢复重放从
 * agent_operations.result 读回时只过 assertProbeDecision（纯外形），**不会再过 normalize**，
 * 因此 ref 真值校验与各项改判必须在 ProbeService 返回前完成。
 *
 * BEV-369：首轮从「模型输出自定义 JSON」改为「原生 function-calling」——模型必须恰好调用
 * 一个路由工具（answer_direct / request_clarification / report_restricted / begin_research），
 * begin_research 必须同轮附带 1~3 个检索调用（search_books / search_web）——0 个直接打回（BEV-380）。
 *
 * 顺序：路由工具数量裁决（§2.2-1）→ 前置钉死 → 检索同轮裁决（§2.2-2/3/4，含 begin_research
 * 零检索打回）→ 来源约束合并 → scope 真值校验 → 组装 → assertProbeDecision。
 *
 * #10「Probe 入口契约」：begin_research 对模型暴露的参数扁平化为 refs / sourceMode，内部协议
 * 仍是 resolvedScope / sourceConstraint——翻译发生在本文件（见 beginResearchInput），
 * TaskContract、研究会话、持久化与恢复协议一概不动。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertProbeDecision,
  type AnswerRequirement,
  type EvidenceGoal,
  type ProbeContext,
  type ProbeDecision,
  type QuestionComplexity,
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
const MAX_INITIAL_SEARCH_CALLS = 3;
const SOURCE_MODES = ['none', 'book_only', 'web_required', 'no_retrieval'] as const;
/** #10：begin_research 对模型暴露的合法来源模式——no_retrieval 只能由 report_restricted 表达 */
const BEGIN_RESEARCH_SOURCE_MODES = ['none', 'book_only', 'web_required'] as const;
const REQUIREMENT_TYPES = ['language', 'format', 'length', 'depth', 'structure', 'source', 'time'] as const;
const ROUTING_TOOLS = ['answer_direct', 'request_clarification', 'report_restricted', 'begin_research'] as const;
const SEARCH_TOOLS = ['search_books', 'search_web'] as const;
/** 模型可自报的 direct basis：evidence_boundary 只由代码在 keep_restricted 钉死时设置 */
const MODEL_DIRECT_BASIS = ['conversation', 'transformation', 'provided_text', 'creative', 'system_context'] as const;
const EVIDENCE_GOALS = ['coverage', 'relevance'] as const;
const QUESTION_COMPLEXITIES = ['single_point', 'multi_part'] as const;

type Raw = Record<string, unknown>;
type DirectBasis = Extract<ProbeDecision, { kind: 'direct' }>['basis'];
type RoutingTool = typeof ROUTING_TOOLS[number];
type SearchTool = typeof SEARCH_TOOLS[number];

export type RefRejectionListener = (rejection: RefRejection) => void;

/** 首轮模型的一次工具调用；arguments 已由调用方（probeService）经 parseJsonLoose 解析为对象 */
export interface ParsedToolCall {
  toolUseId: string;
  name: string;
  input: Raw;
}

interface RoutingCall extends ParsedToolCall {
  name: RoutingTool;
}

interface SearchCall extends ParsedToolCall {
  name: SearchTool;
}

/** §2.2 裁决 3/4：需要外发计量的两种「取交集/截断」违规 */
export type FirstTurnViolation =
  | { kind: 'routing_with_search_dropped'; dropped: number }
  | { kind: 'search_calls_truncated'; dropped: number };

export interface NormalizeFirstTurnInput {
  toolCalls: ParsedToolCall[];
  context: ProbeContext;
  onRefRejected?: RefRejectionListener;
  onViolation?: (violation: FirstTurnViolation) => void;
}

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

/**
 * #10「Probe 入口契约」的边界适配：模型侧的 begin_research 已扁平化为 `refs` / `sourceMode`，
 * 内部协议（TaskContract / ResolvedScope / SourceConstraint）一概不变——这里把模型给的扁平
 * 字段翻译成内部形状，翻译失败就打回让模型重来，绝不静默回落。
 *
 * 迁移期同时接受旧候选工具的 `resolvedScope.refs` / `sourceConstraint.mode`（Prompt Lab 要拿
 * 新旧两版 Tool Definition 对同一输入做 A/B），判据是「新字段一个都没出现、旧字段出现了至少
 * 一个」；旧外形沿用此前的宽容语义（非法值降 none、缺省当空 refs），新外形一律严格。
 */
function beginResearchInput(raw: Raw): { refs: string[]; mode: SourceConstraint['mode'] } {
  const hasNew = raw.refs !== undefined || raw.sourceMode !== undefined;
  const hasLegacy = raw.resolvedScope !== undefined || raw.sourceConstraint !== undefined;
  if (!hasNew && hasLegacy) {
    const scopeRaw = record(raw.resolvedScope ?? { refs: [] }, 'resolvedScope');
    return {
      refs: stringsOf(scopeRaw.refs),
      mode: sourceMode(raw.sourceConstraint) ?? 'none',
    };
  }
  if (!Array.isArray(raw.refs)) {
    throw new ProtocolValidationError(
      PROTOCOL,
      'begin_research 缺少 refs：限定研究范围的资源 ref 数组，不限定范围时给空数组 []',
    );
  }
  const mode = BEGIN_RESEARCH_SOURCE_MODES.find(m => m === raw.sourceMode);
  if (!mode) {
    throw new ProtocolValidationError(
      PROTOCOL,
      `begin_research 的 sourceMode 不合法：${String(raw.sourceMode)}——`
        + '只能是 none（用户未提出来源限制）/ book_only（只根据书内）/ web_required（必须联网）；'
        + '用户禁止检索时不要调用 begin_research，改用 report_restricted',
    );
  }
  return { refs: stringsOf(raw.refs), mode };
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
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
 * 只有 begin_research 工具携带来源限制参数（#10 起是扁平的 sourceMode）；其余路由工具没有
 * 该参数，turnMode 恒为 null，直接落到会话级/none。
 */
function mergeSourceConstraint(turnMode: SourceConstraint['mode'] | null, context: ProbeContext): SourceConstraint {
  if (turnMode && turnMode !== 'none') return { mode: turnMode };
  const session = context.task.sessionSourceConstraint;
  if (session && session.mode !== 'none') return session;
  return { mode: 'none' };
}

/**
 * ref 字符串 → ScopeTarget：type 直接取索引真值（v2 工具参数只传 ref 字符串，不传 type），
 * 避免因为不知道「模型认为的 type」而制造出虚假的 type_mismatch 计量。
 */
function targetsFromRefs(refs: string[], index: Map<string, RefIndexEntry>): ScopeTarget[] {
  return refs.map(ref => {
    const entry = index.get(ref);
    return { type: entry?.type ?? 'named_book', ref, label: entry?.label ?? ref };
  });
}

/**
 * scope 没有可用 ref（或分支本身不携带 ref 参数）时的兜底——一律降 none 是错的：
 * 那等于把用户明确的「只看这本书」变成全域检索，正好违背用户的显式约束。
 */
type UnambiguousScope = Exclude<ResolvedScope, { status: 'ambiguous' }>;

function fallbackScope(
  context: ProbeContext,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
): UnambiguousScope {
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
    `refs 中没有一个合法 ref；可引用的资源只有：${describeRefIndex(index)}`,
  );
}

function isRoutingCall(call: ParsedToolCall): call is RoutingCall {
  return (ROUTING_TOOLS as readonly string[]).includes(call.name);
}

function isSearchCall(call: ParsedToolCall): call is SearchCall {
  return (SEARCH_TOOLS as readonly string[]).includes(call.name);
}

function describeCombination(toolCalls: ParsedToolCall[]): string {
  if (toolCalls.length === 0) {
    return '首轮必须恰好调用一个路由工具（answer_direct/request_clarification/report_restricted/'
      + 'begin_research 之一），实际未调用任何工具';
  }
  const names = toolCalls.map(c => c.name).join('、');
  return '首轮必须恰好调用一个路由工具（answer_direct/request_clarification/report_restricted/'
    + `begin_research 之一），实际调用：${names}`;
}

export function normalizeFirstTurn(input: NormalizeFirstTurnInput): ProbeDecision {
  const { context, toolCalls, onRefRejected, onViolation } = input;
  const index = buildRefIndex(context);
  const pinned = pinnedBy(context);

  const routingCalls = toolCalls.filter(isRoutingCall);
  const searchCalls = toolCalls.filter(isSearchCall);

  // §2.2-1：零个或 ≥2 个路由工具同轮 → 打回，错误消息列出实际调用组合
  if (routingCalls.length !== 1) {
    throw new ProtocolValidationError(PROTOCOL, describeCombination(toolCalls));
  }
  const routing = routingCalls[0];
  const raw = routing.input;

  // 钉死：用户已选择保持不检索，仅 answer_direct 合法
  if (pinned === 'keep_restricted' && routing.name !== 'answer_direct') {
    throw new ProtocolValidationError(
      PROTOCOL,
      `用户已在决策卡选择保持不检索，本轮只能调用 answer_direct，实际调用：${routing.name}`,
    );
  }
  // 钉死：用户已授权本次检索，report_restricted 不再合法。
  // v1 会把这种情况改判 investigate，但 v2 的 report_restricted 不携带 question/scope 参数，
  // 无法诚实改判出一个 investigate 决策——只能打回重试，让模型重新给出完整消解。
  if (pinned === 'allow_once' && routing.name === 'report_restricted') {
    throw new ProtocolValidationError(
      PROTOCOL,
      '用户已授权本次检索，不得调用 report_restricted，请改用 begin_research 或 answer_direct',
    );
  }

  // §2.2-2/3/4：检索同轮裁决
  let effectiveSearchCalls: SearchCall[] = searchCalls;
  if (routing.name === 'answer_direct' && searchCalls.length > 0) {
    throw new ProtocolValidationError(
      PROTOCOL,
      `answer_direct 不得与检索工具同轮调用，实际同轮调用：${searchCalls.map(c => c.name).join('、')}`,
    );
  }
  if (
    (routing.name === 'request_clarification' || routing.name === 'report_restricted')
    && searchCalls.length > 0
  ) {
    onViolation?.({ kind: 'routing_with_search_dropped', dropped: searchCalls.length });
    effectiveSearchCalls = [];
  }
  if (routing.name === 'begin_research' && searchCalls.length > MAX_INITIAL_SEARCH_CALLS) {
    onViolation?.({ kind: 'search_calls_truncated', dropped: searchCalls.length - MAX_INITIAL_SEARCH_CALLS });
    effectiveSearchCalls = searchCalls.slice(0, MAX_INITIAL_SEARCH_CALLS);
  }
  const evidenceGoal = routing.name === 'begin_research'
    ? evidenceGoalOf(raw.evidenceGoal)
    : 'relevance';
  // coverage 任务忽略 complexity（既有覆盖优先，见 research/loopGuard.ts effectiveLimits）；
  // 未传或非法值一律落 undefined，消费方按 multi_part 解释（不收紧预算）。
  const complexity = routing.name === 'begin_research' && evidenceGoal !== 'coverage'
    ? complexityOf(raw.complexity)
    : undefined;
  if (routing.name === 'begin_research' && evidenceGoal === 'relevance' && searchCalls.length === 0) {
    throw new ProtocolValidationError(
      PROTOCOL,
      'begin_research 必须同轮附带 1~3 个检索调用（search_books / search_web）：'
        + '判定需要研究就必然存在首个证据缺口，请把该缺口写成检索调用与 begin_research 一并发出',
    );
  }
  if (routing.name === 'begin_research' && evidenceGoal === 'coverage' && searchCalls.length > 0) {
    throw new ProtocolValidationError(
      PROTOCOL,
      'coverage 任务的首批结构读取由代码执行；本轮不得提前生成 search_books/search_web query',
    );
  }

  // 只有 begin_research 携带显式来源限制参数（新外形 sourceMode / 旧外形 sourceConstraint.mode）；
  // report_restricted 没有参数，但调用它这个动作本身就是「本轮判定为 no_retrieval」——不需要
  // （也无处）再让模型自报一遍。answer_direct / request_clarification 不表达本轮来源限制，
  // 落到会话级/none。
  const beginInput = routing.name === 'begin_research' ? beginResearchInput(raw) : null;
  const turnMode: SourceConstraint['mode'] | null = beginInput
    ? beginInput.mode
    : routing.name === 'report_restricted'
      ? 'no_retrieval'
      : null;

  const constraint: SourceConstraint = pinned === 'keep_restricted'
    ? { mode: 'no_retrieval' }
    : pinned === 'allow_once'
      ? { mode: 'none' }
      : mergeSourceConstraint(turnMode, context);

  const decision = (() => {
    switch (routing.name) {
      case 'answer_direct':
        return buildDirect(raw, context, constraint, index, pinned);
      case 'request_clarification':
        return buildClarify(raw, constraint, index, onRefRejected);
      case 'report_restricted':
        return buildRestricted(context, constraint, index);
      case 'begin_research':
        return buildInvestigate(
          raw,
          beginInput?.refs ?? [],
          context,
          constraint,
          index,
          effectiveSearchCalls,
          evidenceGoal,
          complexity,
          onRefRejected,
        );
      default:
        // 穷尽 RoutingTool 的四个字面量，理论不可达
        throw new ProtocolValidationError(PROTOCOL, `未知路由工具：${String(routing.name)}`);
    }
  })();
  assertProbeDecision(decision);
  return decision;
}

function buildDirect(
  raw: Raw,
  context: ProbeContext,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
  pinned: 'allow_once' | 'keep_restricted' | undefined,
): ProbeDecision {
  const answerDraft = text(raw.answerDraft);
  if (!answerDraft) throw new ProtocolValidationError(PROTOCOL, 'answer_direct 缺少 answerDraft');

  let basis: DirectBasis;
  if (pinned === 'keep_restricted') {
    basis = 'evidence_boundary';
  } else {
    const value = String(raw.basis);
    if (!(MODEL_DIRECT_BASIS as readonly string[]).includes(value)) {
      throw new ProtocolValidationError(PROTOCOL, `answer_direct 的 basis 不合法：${value}`);
    }
    basis = value as DirectBasis;
  }

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'direct',
    // v2 的 answer_direct 工具不再单独输出 resolvedQuestion 参数（旧 JSON 协议才有）：
    // direct 分支的实际答案由 answerDraft 承载，resolvedQuestion 只作记录，取用户原始问题。
    resolvedQuestion: context.task.userMessage,
    resolvedScope: fallbackScope(context, constraint, index),
    sourceConstraint: constraint,
    basis,
    answerDraft,
  };
}

function buildClarify(
  raw: Raw,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
  onRefRejected?: RefRejectionListener,
): ProbeDecision {
  const question = text(raw.question);
  if (!question) throw new ProtocolValidationError(PROTOCOL, 'request_clarification 缺少 question');

  const candidateRefs = Array.isArray(raw.candidateRefs)
    ? raw.candidateRefs.filter((r): r is string => typeof r === 'string')
    : [];
  const { kept, rejections } = validateTargets(targetsFromRefs(candidateRefs, index), index);
  rejections.forEach(rejection => onRefRejected?.(rejection));

  // 候选 <2 说明没有实质歧义可澄清 → 打回重试，附上可引用清单让模型重新给出合法候选
  if (kept.length < 2) {
    throw new ProtocolValidationError(
      PROTOCOL,
      `request_clarification 的 candidateRefs 至少需要 2 个合法候选；可引用的资源只有：${describeRefIndex(index)}`,
    );
  }

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'clarify',
    resolvedQuestion: null,
    resolvedScope: { status: 'ambiguous', candidates: kept.slice(0, MAX_CANDIDATES) },
    sourceConstraint: constraint,
    clarificationQuestion: question,
  };
}

function buildRestricted(
  context: ProbeContext,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
): ProbeDecision {
  // 防御性检查：report_restricted 分支的 constraint 恒为 no_retrieval（调用它这个动作本身
  // 就隐含 turnMode='no_retrieval'，见上方 turnMode 推导），这里保留判断只为防将来改动破坏该前提。
  if (constraint.mode !== 'no_retrieval') {
    throw new ProtocolValidationError(PROTOCOL, 'report_restricted 要求合并后的 sourceConstraint 为 no_retrieval');
  }
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'restricted',
    // v2 的 report_restricted 工具无参数：resolvedQuestion 取用户原始问题；
    // 恢复语义不受影响——授权后（allow_once）重进首轮由模型在 begin_research/answer_direct 重新消解。
    resolvedQuestion: context.task.userMessage,
    resolvedScope: fallbackScope(context, constraint, index),
    sourceConstraint: { mode: 'no_retrieval' },
    reason: 'evidence_required_but_retrieval_forbidden',
  };
}

function buildInvestigate(
  raw: Raw,
  refs: string[],
  context: ProbeContext,
  constraint: SourceConstraint,
  index: Map<string, RefIndexEntry>,
  searchCalls: SearchCall[],
  evidenceGoal: EvidenceGoal,
  complexity: QuestionComplexity | undefined,
  onRefRejected?: RefRejectionListener,
): ProbeDecision {
  const resolvedQuestion = text(raw.resolvedQuestion);
  if (!resolvedQuestion) throw new ProtocolValidationError(PROTOCOL, 'begin_research 缺少 resolvedQuestion');

  const { kept, rejections } = validateTargets(targetsFromRefs(refs, index), index);
  rejections.forEach(rejection => onRefRejected?.(rejection));

  // 合法 refs → resolved/high；refs 本就为空（不限定范围）→ none；
  // refs 非空但全部非法 → 沿用 fallbackScope（有约束时回落 current_book，否则抛错重试）。
  const scope: UnambiguousScope = kept.length > 0
    ? { status: 'resolved', confidence: 'high', targets: kept }
    : refs.length === 0
      ? { status: 'none' }
      : fallbackScope(context, constraint, index);

  const initialSearchCalls = searchCalls.length > 0
    ? searchCalls.map(call => ({ toolUseId: call.toolUseId, tool: call.name, input: call.input }))
    : undefined;

  const answerRequirements = requirementsOf(raw.answerRequirements);

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion,
    resolvedScope: scope,
    sourceConstraint: constraint,
    evidenceGoal,
    ...(complexity ? { complexity } : {}),
    ...(initialSearchCalls ? { initialSearchCalls } : {}),
    ...(answerRequirements.length > 0 ? { answerRequirements } : {}),
  };
}

function evidenceGoalOf(value: unknown): EvidenceGoal {
  return EVIDENCE_GOALS.find(goal => goal === value) ?? 'relevance';
}

/** 宽容解析：非法/缺省值一律 undefined，消费方按 multi_part 解释（同 evidenceGoalOf 的容错哲学，但不强行落一个默认字符串——undefined 更如实反映"模型未表态"）。 */
function complexityOf(value: unknown): QuestionComplexity | undefined {
  return QUESTION_COMPLEXITIES.find(c => c === value);
}

/**
 * BEV-360：begin_research 的 answerRequirements 参数宽容解析——形状不对的条目静默丢弃
 * （同 parseJsonLoose 的容错哲学：可选增强字段的外形瑕疵不该让整轮探测失败），
 * 合法条目按 REQUIREMENT_TYPES 过滤 type、trim 后非空 value 才保留。
 */
function requirementsOf(value: unknown): AnswerRequirement[] {
  if (!Array.isArray(value)) return [];
  const requirements: AnswerRequirement[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const raw = item as Raw;
    const type = REQUIREMENT_TYPES.find(t => t === raw.type);
    const requirementValue = typeof raw.value === 'string' ? raw.value.trim() : '';
    if (!type || requirementValue === '') continue;
    requirements.push({ type, value: requirementValue });
  }
  return requirements;
}
