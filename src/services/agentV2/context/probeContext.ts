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
  type ConversationTurn,
  type FrozenTask,
  type ProbeContext,
  type ProbeContextDecision,
  type ProbeContextFocus,
  type RecalledTurn,
  type RollingSummary,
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
  /** 近期原文软上限（估算口径），默认 TOKEN_BUDGET.recentMax */
  recentMaxTokens?: number;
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

  const activeConstraints = task.contract.answerRequirements.length > 0
    ? task.contract.answerRequirements
    : undefined;

  // 滚动摘要仅在 current 且 schema 匹配、结构完整时注入；
  // stale/rebuilding/failed/旧 schema/结构残缺 → 降级为仅近期原文（不猜远距离指代）。
  const rollingSummary = isSummaryUsable(input.rollingSummary)
    ? input.rollingSummary
    : undefined;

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
      pendingDecision: input.pendingDecision,
    },
    focus: input.focus ?? {},
    memory: {
      recentTurns: trimRecentTurns(input.recentTurns, recentMax),
      rollingSummary,
      recalledTurns,
    },
  };
}
