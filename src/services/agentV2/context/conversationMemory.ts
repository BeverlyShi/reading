import {
  SUMMARY_SCHEMA_VERSION,
  type ConversationTurn,
  type RollingSummary,
} from '../protocol';
import { estimateTurnTokens } from '../tokens';

/** 从最新往回保留近期原文，累计估算不超上限；返回按时间升序。 */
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
