/**
 * probe/normalize.ts — 首轮工具调用 → ProbeDecision（BEV-369）
 *
 * ⚠️ 不变量（沿自 BEV-361）：normalize 的结果就是**落库值**（operation.result）。恢复重放从
 * agent_operations.result 读回时只过 assertProbeDecision（纯外形），**不会再过 normalize**，
 * 因此 ref 真值校验与各项改判必须在 ProbeService 返回前完成。
 *
 * BEV-369：首轮从「模型输出自定义 JSON」改为「原生 function-calling」——模型必须恰好调用
 * 一个路由工具（answer_direct / request_clarification / report_restricted / begin_research），
 * begin_research 独立完成任务登记并承载初始 Evidence Assessment；首条搜索由 Researcher 下一轮执行。
 *
 * 顺序：单路由工具裁决 → 前置钉死 → 初始清单校验 → 来源约束合并 → scope 真值校验
 * → 组装 → assertProbeDecision。
 *
 * #10「Probe 入口契约」：begin_research 对模型暴露的参数扁平化为 refs / sourceMode，内部协议
 * 仍是 resolvedScope / sourceConstraint——翻译发生在本文件（见 beginResearchInput），
 * TaskContract、研究会话、持久化与恢复协议一概不动。
 *
 * 方案 4c：begin_research 的 initialQuery 是 Runtime 首搜的唯一 query 来源
 * （loopDriver.bootstrapSearchCalls，不再回退 resolvedQuestion 原文），契约上恒必填；
 * queryLanguage 仍只在目标资源语言唯一可确定时给出（见 initialQueryOf/uniqueResourceLanguageOf）。
 * 「必填」由 prompt 与工具 schema 约束模型，本层不硬校验——legacy 落库数据没有这两个字段，
 * 恢复重放要能原样通过。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  assertProbeDecision,
  type AnswerRequirement,
  type EvidenceGoal,
  type EvidenceAssessment,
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
const SOURCE_MODES = ['none', 'book_only', 'web_required', 'no_retrieval'] as const;
/** #10：begin_research 对模型暴露的合法来源模式——no_retrieval 只能由 report_restricted 表达 */
const BEGIN_RESEARCH_SOURCE_MODES = ['none', 'book_only', 'web_required'] as const;
const REQUIREMENT_TYPES = ['language', 'format', 'length', 'depth', 'structure', 'source', 'time'] as const;
const ROUTING_TOOLS = ['answer_direct', 'request_clarification', 'report_restricted', 'begin_research'] as const;
/** 模型可自报的 direct basis：evidence_boundary 只由代码在 keep_restricted 钉死时设置 */
const MODEL_DIRECT_BASIS = ['conversation', 'transformation', 'provided_text', 'creative', 'system_context'] as const;
const EVIDENCE_GOALS = ['coverage', 'relevance'] as const;
const QUESTION_COMPLEXITIES = ['single_point', 'multi_part'] as const;

type Raw = Record<string, unknown>;
type DirectBasis = Extract<ProbeDecision, { kind: 'direct' }>['basis'];
type RoutingTool = typeof ROUTING_TOOLS[number];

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

export interface NormalizeFirstTurnInput {
  toolCalls: ParsedToolCall[];
  context: ProbeContext;
  onRefRejected?: RefRejectionListener;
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

const QUERY_LANGUAGE_PATTERN = /^[a-z]{2}$/;

/**
 * P2-2：范围内目标资源（书/章节类 ScopeTarget）的语言是否唯一——与 research/sufficiencyCheckpoint.
 * resourceLanguageOf 同一口径（任一目标语言未知就判不出，不猜），数据源换成 Probe 阶段已有的
 * RefIndexEntry.language（章节从不作为 ScopeTarget 出现，见 refIndex.ts typeFromRef 注释，
 * 故这里只需处理 current_book/named_book）。范围为空或存在未知语言书目时返回 undefined。
 */
function uniqueResourceLanguageOf(
  targets: ScopeTarget[],
  index: Map<string, RefIndexEntry>,
): 'zh' | 'en' | undefined {
  const languages = new Set<'zh' | 'en'>();
  for (const target of targets) {
    if (target.type !== 'current_book' && target.type !== 'named_book') continue;
    const language = index.get(target.ref)?.language;
    if (!language) return undefined;
    languages.add(language);
  }
  return languages.size === 1 ? [...languages][0] : undefined;
}

/**
 * 方案 4c：initialQuery 与 queryLanguage 不再是「成对提供」的一对——initialQuery 恒必填、
 * queryLanguage 只在目标资源语言唯一可确定时给出，所以「只给 initialQuery」是合法形状
 * （Runtime 回退到 resourceLanguageOf 补语言）。
 *
 * 仍然打回重试的两种半成品：只给 queryLanguage 不给 initialQuery（语言标注没有标注对象），
 * 以及 queryLanguage 格式不对——静默丢弃会让「模型以为已提交目标语言首搜」与「Runtime 实际
 * 拿到什么」两边认知不一致，而这里的错误完全可观测、修复成本低（同 evidenceGoalOf 的取舍）。
 *
 * initialQuery 缺失本身不在这里报错：契约必填由 prompt 与工具 schema 约束模型，本层收紧会
 * 连带炸掉 legacy 落库数据的恢复重放（见文件头注释）。
 */
function initialQueryOf(raw: Raw): { initialQuery?: string; queryLanguage?: string } {
  const initialQuery = text(raw.initialQuery);
  if (initialQuery === null && raw.queryLanguage === undefined) return {};
  const queryLanguage = typeof raw.queryLanguage === 'string' ? raw.queryLanguage : null;
  if (raw.queryLanguage === undefined && initialQuery) return { initialQuery };
  if (!initialQuery || !queryLanguage || !QUERY_LANGUAGE_PATTERN.test(queryLanguage)) {
    throw new ProtocolValidationError(
      PROTOCOL,
      'begin_research 的 queryLanguage 只能与非空 initialQuery 一起提供，且必须是 ISO 639-1 '
        + '两位小写语言代码（如 en、zh）；目标资源语言不唯一或无法确定时只给 initialQuery，'
        + '不要给 queryLanguage',
    );
  }
  return { initialQuery, queryLanguage };
}

/** begin_research 的清单是新任务入口契约，不能按可选增强字段宽容丢弃。 */
function initialAssessmentOf(value: unknown): EvidenceAssessment {
  const raw = record(value, 'assessment');
  if (!Array.isArray(raw.answerDimensions) || raw.answerDimensions.length === 0) {
    throw new ProtocolValidationError(PROTOCOL, 'begin_research 的 assessment.answerDimensions 必须是非空数组');
  }
  const seenIds = new Set<string>();
  let requiredCount = 0;
  const answerDimensions: EvidenceAssessment['answerDimensions'] = raw.answerDimensions.map((value, index) => {
    const dimension = record(value, `assessment.answerDimensions[${index}]`);
    const id = text(dimension.id);
    const label = text(dimension.label);
    if (!id || !label) {
      throw new ProtocolValidationError(PROTOCOL, '初始清单每个维度都必须有非空 id 和 label');
    }
    if (seenIds.has(id)) {
      throw new ProtocolValidationError(PROTOCOL, `初始清单的维度 id 重复：${id}`);
    }
    seenIds.add(id);
    const necessity = dimension.necessity;
    if (necessity !== 'required' && necessity !== 'optional') {
      throw new ProtocolValidationError(PROTOCOL, `初始清单维度 ${id} 的 necessity 不合法`);
    }
    if (necessity === 'required') requiredCount += 1;
    if (dimension.status !== 'missing') {
      throw new ProtocolValidationError(PROTOCOL, `初始清单维度 ${id} 的 status 必须为 missing`);
    }
    if (!Array.isArray(dimension.supportingAliases) || dimension.supportingAliases.length !== 0) {
      throw new ProtocolValidationError(PROTOCOL, `初始清单维度 ${id} 的 supportingAliases 必须为空数组`);
    }
    return {
      id,
      label,
      necessity: necessity as 'required' | 'optional',
      status: 'missing' as const,
      supportingAliases: [],
    };
  });
  if (requiredCount === 0) {
    throw new ProtocolValidationError(PROTOCOL, '初始清单至少需要一个 required 维度');
  }
  if (raw.verdict !== 'insufficient') {
    throw new ProtocolValidationError(PROTOCOL, '初始清单 verdict 必须为 insufficient');
  }
  return { answerDimensions, verdict: 'insufficient' };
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
  const { context, toolCalls, onRefRejected } = input;
  const index = buildRefIndex(context);
  const pinned = pinnedBy(context);

  const routingCalls = toolCalls.filter(isRoutingCall);
  // V2：Probe 每轮只能产生一个调用，且它必须是四个路由工具之一。
  if (routingCalls.length !== 1 || toolCalls.length !== 1) {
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

  const evidenceGoal = routing.name === 'begin_research'
    ? evidenceGoalOf(raw.evidenceGoal)
    : 'relevance';
  // coverage 任务忽略 complexity（既有覆盖优先，见 research/loopGuard.ts effectiveLimits）；
  // 未传或非法值一律落 undefined，消费方按 multi_part 解释（不收紧预算）。
  const complexity = routing.name === 'begin_research' && evidenceGoal !== 'coverage'
    ? complexityOf(raw.complexity)
    : undefined;
  const initialAssessment = routing.name === 'begin_research'
    ? initialAssessmentOf(raw.assessment)
    : undefined;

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
          initialAssessment!,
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
  initialAssessment: EvidenceAssessment,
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

  const answerRequirements = requirementsOf(raw.answerRequirements);
  assertEntryConsistency(evidenceGoal, scope, answerRequirements);

  // P2-2：queryLanguage 与范围内唯一可确定的目标资源语言不一致时打回重试——不静默改写成
  // 目标语言（那会让落库的 initialQuery 与模型实际给出的文本对不上）、也不静默丢弃（见
  // initialQueryOf 头注释）。queryLanguage 缺省（语言不唯一/无法确定）时不做该项校验，
  // Runtime 用 resourceLanguageOf 补。
  const { initialQuery, queryLanguage } = initialQueryOf(raw);
  if (queryLanguage) {
    const uniqueLanguage = uniqueResourceLanguageOf(scope.status === 'resolved' ? scope.targets : [], index);
    if (uniqueLanguage && queryLanguage !== uniqueLanguage) {
      throw new ProtocolValidationError(
        PROTOCOL,
        `begin_research 的 queryLanguage（${queryLanguage}）与范围内目标资源语言（${uniqueLanguage}）不一致——`
          + 'initialQuery 必须使用该资源的正文语言',
      );
    }
  }

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion,
    resolvedScope: scope,
    sourceConstraint: constraint,
    evidenceGoal,
    initialAssessment,
    ...(complexity ? { complexity } : {}),
    ...(answerRequirements.length > 0 ? { answerRequirements } : {}),
    ...(initialQuery ? { initialQuery, ...(queryLanguage ? { queryLanguage } : {}) } : {}),
  };
}

/**
 * 阶段 5（方案 §3.7 末段第 1 条）：evidenceGoal 缺失或非法一律**协议错误**，不再静默降级成
 * relevance。它不是可选增强字段——研究环的整条判定链（Coverage Policy Gate、预算硬闸、
 * bootstrap 形态）都按它分叉，猜错的代价是「该遍历全书的问题只搜了一次」，而这种错误在
 * 下游完全不可观测。begin_research 的 Tool Definition 早已把它列进 required
 * （research/toolDefinitions.ts），这里只是把契约真正执行起来：打回一次修复重试
 * （probe/probeService.ts 的既有链路），模型补齐即可。
 */
function evidenceGoalOf(value: unknown): EvidenceGoal {
  const goal = EVIDENCE_GOALS.find(item => item === value);
  if (!goal) {
    throw new ProtocolValidationError(
      PROTOCOL,
      `begin_research 的 evidenceGoal 不合法：${String(value)}——`
        + '必须显式给出 coverage（要检查完整来源范围才能回答，如整本书/整个部分的概述、逐章遍历）'
        + '或 relevance（只需找到与问题直接相关的证据）',
    );
  }
  return goal;
}

/**
 * 「完整遍历」类作答要求的词面判据（§3.7 末段第 2 条）。刻意保持机械与保守：只认明确表达
 * 「逐一/全部/完整覆盖」的措辞，不做语义猜测——宁可漏拦一个该 coverage 的任务（后果是现状），
 * 也不误拦一个正常的 relevance 任务（后果是白白多打回一次探测）。
 */
const EXHAUSTIVE_REQUIREMENT_PATTERN =
  /(逐章|逐一|逐个|每一?章|每个章节|全部章节|所有章节|整本书|全书|通篇|完整(?:遍历|覆盖|梳理)|无遗漏)|\b(exhaustive|every chapter|all chapters|entire book|whole book|chapter by chapter)\b/i;

/**
 * 入口一致性校验（§3.7 末段第 2-3 条）：evidenceGoal 与 answerRequirements / resolvedScope
 * 必须自洽，不自洽即打回重试（probeService 的既有一次修复链路），不静默继续。
 *
 * 两条方向相反的规则：
 *  - 作答要求明确要「完整遍历」且范围已解析到具体书/章节，却报 relevance —— 拒绝；
 *  - 报 coverage 却没有任何可解析范围 —— 拒绝（coverage 的遍历单元由范围展开而来，
 *    没有范围就没有可判定的遍历政策，见 research/coveragePolicy.ts）。
 */
function assertEntryConsistency(
  evidenceGoal: EvidenceGoal,
  scope: UnambiguousScope,
  answerRequirements: AnswerRequirement[],
): void {
  const resolvedTargets = scope.status === 'resolved' ? scope.targets : [];
  if (evidenceGoal === 'relevance'
    && resolvedTargets.length > 0
    && answerRequirements.some(requirement => EXHAUSTIVE_REQUIREMENT_PATTERN.test(requirement.value))) {
    throw new ProtocolValidationError(
      PROTOCOL,
      'answerRequirements 要求完整遍历给定范围，evidenceGoal 不能是 relevance——'
        + '需要检查完整来源范围才能回答时必须使用 coverage',
    );
  }
  if (evidenceGoal === 'coverage' && resolvedTargets.length === 0) {
    throw new ProtocolValidationError(
      PROTOCOL,
      'evidenceGoal=coverage 必须给出可解析的 refs（要遍历哪本书/哪些章节）——'
        + '确实没有明确范围时改用 evidenceGoal=relevance，不要用 coverage 表达"尽量全面"',
    );
  }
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
