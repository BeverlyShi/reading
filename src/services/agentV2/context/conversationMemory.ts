import {
  SUMMARY_SCHEMA_VERSION,
  type ConversationTurn,
  type RollingSummary,
} from '../protocol';
import { estimateTurnTokens } from '../tokens';

/** 最近一个完整问答对的起点；没有成对历史时退化为最后一条（窗口恒不为空） */
function lastQaPairStart(turns: ConversationTurn[]): number {
  for (let i = turns.length - 1; i > 0; i--) {
    if (turns[i].role === 'assistant' && turns[i - 1].role === 'user') return i - 1;
  }
  return turns.length - 1;
}

/**
 * 把按预算切出的窗口起点对齐到问答对边界。
 *
 * 窗口头是 assistant 意味着这一刀正好切在一对问答中间：只回灌答案不回灌提问，模型看到的
 * 是一段没有出处的结论，「上面那个方案」指向空气。故把紧邻的 user 提问一并拉回来——为半条
 * 消息小幅超预算，比留下半对问答划算；提问压根不存在（开头孤立的答案）则连它一起砍掉。
 */
function alignToQaPair(turns: ConversationTurn[], start: number): number {
  let aligned = start;
  if (turns[aligned].role === 'assistant') {
    aligned = aligned > 0 && turns[aligned - 1].role === 'user' ? aligned - 1 : aligned + 1;
  }
  // 底线：最近一个完整问答对恒在窗口内——单条巨型消息不该把窗口压成半对
  return Math.min(aligned, lastQaPairStart(turns));
}

/**
 * 从最新往回保留近期原文，累计估算不超上限；返回按时间升序。
 * 裁剪边界对齐到问答对（alignToQaPair），故实际保留量可能小幅超出 maxTokens。
 */
export function trimRecentTurns(
  turns: ConversationTurn[],
  maxTokens: number,
): ConversationTurn[] {
  if (turns.length === 0) return [];
  let start = turns.length - 1;
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const cost = estimateTurnTokens(turns[i]);
    // 最后一条无条件保留：本轮问的就是它，砍掉等于交白卷
    if (i < turns.length - 1 && total + cost > maxTokens) break;
    start = i;
    total += cost;
  }
  return turns.slice(alignToQaPair(turns, start));
}

/** 只注入 current、版本匹配且结构完整的滚动摘要。 */
export function isSummaryUsable(
  summary: RollingSummary | null | undefined,
): summary is RollingSummary {
  if (!summary || summary.status !== 'current') return false;
  if (summary.schemaVersion !== SUMMARY_SCHEMA_VERSION) return false;
  const state = summary.state;
  return Boolean(state)
    && Array.isArray(state.constraints)
    && Array.isArray(state.referents)
    && Array.isArray(state.priorAnswers)
    && Array.isArray(state.openThreads)
    && Array.isArray(state.corrections)
    && Array.isArray(state.decisions)
    && Array.isArray(state.userProvidedContext);
}
