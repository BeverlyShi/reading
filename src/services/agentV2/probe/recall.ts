/**
 * probe/recall.ts — 远距离指代召回（BEV-361）
 *
 * 需求 §3：recalledTurns「仅在出现远距离指代时生成，最多召回 2～3 个带真实 ref 的原始片段」。
 * 实现走确定性路径，不再调一次模型：滚动摘要的 state.referents 已经把「指代表达 → 目标」
 * 索引好了，本轮问题里出现哪个表达就召回哪一条，ref 天然真实。
 *
 * 召回失败一律降级为空——摘要/DB 的问题绝不阻塞用户提问，也不猜远距离指代
 * （沿用 BEV-362 的降级底线）。
 */

import { messageRef, parseRef, type ConversationTurn, type RecalledTurn, type RollingSummary } from '../protocol';
import { TOKEN_BUDGET, estimateTokens } from '../tokens';

/** 需求给的上限是 2~3 条，取 3 */
export const MAX_RECALLED_TURNS = 3;

/** 单条召回片段的估算上限：召回是线索不是原文回灌，别把近期原文的预算挤掉 */
const EXCERPT_MAX_TOKENS = Math.floor(TOKEN_BUDGET.recentMax / 8);

/**
 * 只有指代/省略表达可触发远距召回。摘要里出现的普通领域实体（书名、概念、人名）即使被
 * userMessage 包含也不是“未解析指代”，不能靠 includes 误触发历史回灌。
 */
const REFERENTIAL_EXPRESSION = /^(?:它|他|她|他们|她们|它们|这|那|这个|那个|这些|那些|上述|前者|后者|上(?:一|个|条|点|项|部分|段|轮|次)|前面(?:的)?|刚才(?:的)?|第(?:[一二三四五六七八九十百]+|\d+)(?:个(?:观点|问题|回答|结论)?|点|项|条|种|部分|段|章|观点|问题|回答|结论)|it|they|them|this|that|these|those|the\s+former|the\s+latter|the\s+above|the\s+previous(?:\s+one)?)$/i;

export function isReferentialExpression(expression: string): boolean {
  return REFERENTIAL_EXPRESSION.test(expression.trim());
}

/**
 * 本轮问题命中了哪些远距离指代 → 待召回的 message id（按最后提及倒序，最多 3 条）。
 * 只认 message 类 targetRef：书籍/主题类目标已经在 focus 或摘要里可见，不需要回灌原文。
 */
export function selectRecallMessageIds(
  userMessage: string,
  summary?: RollingSummary | null,
): string[] {
  if (!summary) return [];
  const hits = summary.state.referents.filter(referent =>
    isReferentialExpression(referent.expression) && userMessage.includes(referent.expression.trim()));
  const ids: string[] = [];
  for (const referent of [...hits].reverse()) {
    const parsed = parseRef(referent.targetRef);
    const id = parsed?.kind === 'message' ? parsed.id : null;
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= MAX_RECALLED_TURNS) break;
  }
  return ids;
}

function excerpt(content: string): string {
  if (estimateTokens(content) <= EXCERPT_MAX_TOKENS) return content;
  let chars = Math.max(1, Math.floor(content.length * (EXCERPT_MAX_TOKENS / estimateTokens(content))));
  while (chars > 1 && estimateTokens(content.slice(0, chars)) > EXCERPT_MAX_TOKENS) {
    chars = Math.floor(chars * 0.9);
  }
  return `${content.slice(0, chars)}…`;
}

export function toRecalledTurns(turns: ConversationTurn[]): RecalledTurn[] {
  return turns.map(turn => ({
    ref: messageRef(turn.messageId),
    role: turn.role,
    excerpt: excerpt(turn.content),
  }));
}

/**
 * 召回原始片段。load 由调用层注入（仓库读），失败降级为空。
 * 返回 undefined 而非空数组：ProbeContext.memory.recalledTurns 缺省即「本轮无远距离指代」，
 * 注入空数组会让 payload 里多出一个无意义的空块。
 */
export async function recallTurns(params: {
  userMessage: string;
  summary?: RollingSummary | null;
  load: (ids: string[]) => Promise<ConversationTurn[]>;
}): Promise<RecalledTurn[] | undefined> {
  const ids = selectRecallMessageIds(params.userMessage, params.summary);
  if (ids.length === 0) return undefined;
  try {
    const turns = await params.load(ids);
    return turns.length > 0 ? toRecalledTurns(turns) : undefined;
  } catch (e) {
    console.warn('[agentV2] 远距离召回失败，按无召回继续:', e);
    return undefined;
  }
}
