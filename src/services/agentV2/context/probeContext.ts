/**
 * context/probeContext.ts — 探测上下文纯函数组装（BEV-362）
 *
 * 纯函数：入参是已加载的会话记忆数据（不查库、不含副作用），由调用层（workflow actor）
 * 先从仓库取数据再调用，便于独立单测。组装规则见 Linear BEV-362 §4：
 *  - task：本轮原始问题 + 有效会话级约束；解 clarify/restricted 时附冻结原问题 + 本次决定。
 *  - focus：发送时冻结，只含当前选区/书/章/主题 + 本轮点名资源；不注入完整工作区目录。
 *  - memory：近期原文软上限 recentMax；滚动摘要仅 current 时注入；recalledTurns 仅远距离指代时最多 3。
 * 明确不注入：书籍索引状态、完整应用能力、ResearchPlan/State、SearchResult、Evidence、工具结果。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  SUMMARY_SCHEMA_VERSION,
  type AnswerRequirement,
  type ConversationTurn,
  type FrozenTask,
  type ProbeContext,
  type ProbeContextDecision,
  type ProbeContextFocus,
  type RecalledTurn,
  type RollingSummary,
  type SourceConstraint,
  isValidatedExplicitConversationConstraint,
} from '../protocol';
import { TOKEN_BUDGET, estimateTurnTokens } from '../tokens';

export interface BuildProbeContextInput {
  task: FrozenTask;
  recentTurns: ConversationTurn[];
  rollingSummary?: RollingSummary | null;
  focus?: ProbeContextFocus;
  recalledTurns?: RecalledTurn[];
  /** 解除 clarify/restricted 时附带的冻结原问题 + 用户本次决定（含候选 label） */
  pendingDecision?: ProbeContextDecision;
  /** BEV-361：用户在 restricted 卡片上「允许本次检索」，仅对本任务有效 */
  retrievalGrant?: 'allow_once';
  /** 近期原文软上限（估算口径），默认 TOKEN_BUDGET.recentMax */
  recentMaxTokens?: number;
  /** BEV-380：焦点里书目类 ref 涉及的书 → 正文语言（bookId 为键），供 available_refs 语言标注 */
  bookLanguages?: Record<string, 'zh' | 'en'>;
}

interface SessionConstraints {
  sourceConstraint?: SourceConstraint;
  answerRequirements: AnswerRequirement[];
}

const SOURCE_MODES: SourceConstraint['mode'][] = [
  'none',
  'book_only',
  'web_required',
  'no_retrieval',
];

const REQUIREMENT_TYPES: AnswerRequirement['type'][] = ['language', 'format', 'length', 'depth'];

/**
 * BEV-361：从滚动摘要派生「有效会话级约束」。
 * 只取 validated + explicit_user + conversation + active 的——历史**单轮**约束、摘要模型
 * 自行归纳的约束与缺 provenance/validation 的旧行都不得延续（需求 §3）。
 * 摘要不可用时返回空：这是已文档化的降级，不猜。
 */
export function deriveSessionConstraints(
  summary: RollingSummary | undefined,
): SessionConstraints {
  const result: SessionConstraints = { answerRequirements: [] };
  if (!summary) return result;
  for (const constraint of summary.state.constraints) {
    if (!isValidatedExplicitConversationConstraint(constraint)) continue;
    if (constraint.type === 'source') {
      const mode = SOURCE_MODES.find(m => m === constraint.value);
      // 摘要里的来源约束是模型写的自由文本，只认写成合法 mode 的；
      // 认不出就丢弃，不猜——猜错方向会让用户「只看本书」变成联网检索。
      if (mode && mode !== 'none') result.sourceConstraint = { mode };
      continue;
    }
    const type = REQUIREMENT_TYPES.find(t => t === constraint.type);
    if (type) result.answerRequirements.push({ type, value: constraint.value });
  }
  return result;
}

/** 按 type+value 去重合并（任务契约里的约束优先保留原顺序） */
function mergeRequirements(
  contract: AnswerRequirement[],
  session: AnswerRequirement[],
): AnswerRequirement[] {
  const merged = [...contract];
  for (const requirement of session) {
    if (!merged.some(m => m.type === requirement.type && m.value === requirement.value)) {
      merged.push(requirement);
    }
  }
  return merged;
}

/** 从最新往回保留近期原文，累计估算不超上限；返回按时间升序 */
export function trimRecentTurns(
  turns: ConversationTurn[],
  maxTokens: number,
): ConversationTurn[] {
  const kept: ConversationTurn[] = [];
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const cost = estimateTurnTokens(turns[i]);
    if (kept.length > 0 && total + cost > maxTokens) break;
    kept.push(turns[i]);
    total += cost;
  }
  return kept.reverse();
}

/**
 * 摘要是否可注入。三道闸：状态为 current、schema 版本与当前一致、state 结构完整。
 * 第三道很关键——DB 列默认值 '{}' 能通过 JSON 解析，却让各数组为 undefined，
 * 注入后会在后续 applySummaryPatch 处炸成 "not iterable"，且离坏行很远。
 */
export function isSummaryUsable(
  summary: RollingSummary | null | undefined,
): summary is RollingSummary {
  if (!summary || summary.status !== 'current') return false;
  if (summary.schemaVersion !== SUMMARY_SCHEMA_VERSION) return false;
  const s = summary.state;
  return Boolean(s)
    && Array.isArray(s.constraints)
    && Array.isArray(s.referents)
    && Array.isArray(s.priorAnswers)
    && Array.isArray(s.openThreads)
    && Array.isArray(s.corrections)
    && Array.isArray(s.decisions)
    && Array.isArray(s.userProvidedContext);
}

export function buildProbeContext(input: BuildProbeContextInput): ProbeContext {
  const { task } = input;
  const recentMax = input.recentMaxTokens ?? TOKEN_BUDGET.recentMax;

  // 滚动摘要仅在 current 且 schema 匹配、结构完整时注入；
  // stale/rebuilding/failed/旧 schema/结构残缺 → 降级为仅近期原文（不猜远距离指代）。
  const rollingSummary = isSummaryUsable(input.rollingSummary)
    ? input.rollingSummary
    : undefined;

  // [BEV-361 停用] 旧取值只看任务契约，而契约里的 answerRequirements 至今没有写入方，
  // 会话级约束（「以后都用中文回答」）因此永远传不到模型。改为「契约 + 摘要派生」合并。
  // 原文已归档至 BEV-361 评论区（BEV-366 清理）。
  const session = deriveSessionConstraints(rollingSummary);
  const requirements = mergeRequirements(
    task.contract.answerRequirements,
    session.answerRequirements,
  );
  const activeConstraints = requirements.length > 0 ? requirements : undefined;

  const recalledTurns = input.recalledTurns && input.recalledTurns.length > 0
    ? input.recalledTurns.slice(0, 3)
    : undefined;

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    task: {
      userMessage: task.request.userMessage,
      activeConstraints,
      // 冻结任务的检索约束必须可达：模型每次都要产出 sourceConstraint，
      // 看不到既有约束就会把 book_only 降级成 none，做用户明确禁止的联网检索。
      sourceConstraint: task.contract.sourceConstraint,
      // 会话级有效约束单独给一格：合并优先级「本轮 > 会话级 > none」由 probe/normalize 执行，
      // 混成一个字段就分不清模型这轮到底有没有提出新要求。
      sessionSourceConstraint: session.sourceConstraint,
      retrievalGrant: input.retrievalGrant,
      pendingDecision: input.pendingDecision,
    },
    focus: input.focus ?? {},
    memory: {
      recentTurns: trimRecentTurns(input.recentTurns, recentMax),
      rollingSummary,
      recalledTurns,
    },
    // 键都不存在时省略——保持「结构上只含 task/focus/memory」的既有形状不变
    ...(input.bookLanguages && Object.keys(input.bookLanguages).length > 0
      ? { bookLanguages: input.bookLanguages }
      : {}),
  };
}
