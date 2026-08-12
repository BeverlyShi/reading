/**
 * context/summaryProjection.ts — 滚动摘要按本轮范围的投影（方案 §4.2）
 *
 * 摘要条目带稳定 scope（topicId/bookId）之后，「这条记忆跟现在聊的是不是一回事」不再靠
 * 展示名去猜，而是拿本轮 taskScope 求交。本模块是这件事的纯逻辑：进来一份 state，
 * 出去一段可注入的正文 + 一份被筛掉条目的清单（清单归 Manifest，见兜底规则四）。
 *
 * 全篇只有一条原则：**错只许朝「啰嗦」倒，不许朝「遗忘」倒**。多注入一条无关摘要，代价是
 * 几十个 token；少注入一条相关摘要，是用户完全察觉不到的静默失忆——他只会觉得「你怎么把
 * 刚才说的忘了」。所以每一处判不准的地方都往「注入」那边倒：
 *
 *  1. 没有 scope 的条目（含全部存量条目）永远注入 —— 会话全局桶；
 *  2. 有 scope 的条目与本轮范围任一命中即注入（topic 一侧或 book 一侧）；
 *  3. taskScope.mode === 'library'（没有范围指代 / 解析降级）一条都不筛；
 *  4. 条目的主题已被删除且没有 bookId 兜底 → 就地降级进全局桶，照常注入，不丢弃。
 */

import {
  isValidatedExplicitConversationConstraint,
  isValidatedPriorAnswer,
  type MemoryScope,
  type RetrievalGrant,
  type RollingSummaryState,
  type TaskScope,
} from '../protocol';

export interface SummaryProjectionInput {
  state: RollingSummaryState;
  /** 本轮环境与摘要生成时的环境不同（切了主题/换了书） */
  envChanged: boolean;
  taskScope: TaskScope;
  /** 检索沙箱：主题展开后的成员书，投影时并进 taskScope 的书集合一起比（见 matcherFor） */
  retrievalGrant: RetrievalGrant;
  /** 现存主题 id；条目的主题不在其中即视为已删除（规则四） */
  knownTopicIds: readonly string[];
}

/** 被 scope 筛掉的一条记忆，Provider 据此产 ExcludedSection 记进 Manifest */
export interface FilteredMemory {
  /** 片段标识，形如 `summary:priorAnswer:<sourceMessageId>` */
  id: string;
  /** 出处（来源消息 id），Manifest 靠它追回原材料 */
  sourceId: string;
  reason: string;
  /** 条目序列化后的文本：既是 token 估算的依据，也是「到底筛掉了什么」的原样留档 */
  serialized: string;
}

export interface SummaryProjection {
  /** 投影后的摘要正文（JSON）；投影完所有桶都空时缺省——不往 prompt 里塞一个 `{}` */
  digest?: string;
  filtered: FilteredMemory[];
}

type Verdict = { keep: true } | { keep: false; reason: string };

function labelOf(scope: MemoryScope): string {
  return [
    ...scope.topicIds.map(id => `topic:${id}`),
    ...scope.bookIds.map(id => `book:${id}`),
  ].join(' / ');
}

/**
 * 造本轮的判定器。
 *
 * 求交时 taskScope 一侧的书集合要**并上 retrievalGrant.allowedBookIds**：用户点了主题 A
 * （taskScope.topicIds=[A]、bookIds 为空），而当初那条记忆是在读 A 里某本书时记下的
 * （scope.bookIds=[b7]、topicIds 为空）——只比 topicIds 两边一个字都对不上，可这条记忆
 * 明明就是 A 的。沙箱正好是「主题展开后的成员书」，拿它当 taskScope 的书面展开即可。
 */
function matcherFor(input: SummaryProjectionInput): (scope: MemoryScope | undefined) => Verdict {
  const keep: Verdict = { keep: true };
  // 规则三：没有范围指代或解析降级时不筛。绝不因为「匹配不到」注入空集
  if (input.taskScope.mode === 'library') return () => keep;

  const topics = new Set(input.taskScope.topicIds);
  const books = new Set([...input.taskScope.bookIds, ...input.retrievalGrant.allowedBookIds]);
  const known = new Set(input.knownTopicIds);

  return (scope) => {
    // 规则一：没有 scope = 会话全局桶（存量条目全在这里），每轮必注入
    if (!scope) return keep;
    // 规则四：主题被删掉了，又没有 bookId 可兜底 —— 就地降级进全局桶，而不是让它跟着消失
    if (scope.bookIds.length === 0 && !scope.topicIds.some(id => known.has(id))) return keep;
    // 规则二：任一命中即注入（书被移到别的主题后，topic 侧失配 book 侧仍能召回）
    if (scope.topicIds.some(id => topics.has(id))) return keep;
    if (scope.bookIds.some(id => books.has(id))) return keep;
    return { keep: false, reason: `scope 未命中本轮范围（${labelOf(scope)}）` };
  };
}

/** 一类记忆的取值口径：片段 id 前缀、范围字段在哪、来源消息 id 在哪 */
interface MemoryKind<T> {
  /** 片段 id 前缀，如 `summary:decision` */
  prefix: string;
  scopeOf: (item: T) => MemoryScope | undefined;
  sourceOf: (item: T) => string;
}

/** 逐条判定：留下的进正文，筛掉的进清单（一条都不许静默消失） */
function sift<T>(
  items: readonly T[],
  kind: MemoryKind<T>,
  match: (scope: MemoryScope | undefined) => Verdict,
  filtered: FilteredMemory[],
): T[] {
  const kept: T[] = [];
  for (const item of items) {
    const verdict = match(kind.scopeOf(item));
    if (verdict.keep) {
      kept.push(item);
      continue;
    }
    filtered.push({
      id: `${kind.prefix}:${kind.sourceOf(item)}`,
      sourceId: kind.sourceOf(item),
      reason: verdict.reason,
      serialized: JSON.stringify(item),
    });
  }
  return kept;
}

/**
 * 摘要的安全投影：版本 / 哈希 / 覆盖指针不外泄，activeGoal 明确改名 historicalGoal
 * （不能与本轮问题争夺「当前目标」），约束与旧回答只出已验证条目。指代索引 referents
 * 一并带上——「第二点」「那本书」正是靠它落到具体对象。
 *
 * envChanged（本轮环境与摘要生成时的环境不同）时剥掉 historicalGoal 与 referents：这两项
 * 是把指代拉向旧对象的力量本身，用户已经换到新主题时它们只会让「这个主题」继续落回旧书；
 * 事实性的 priorAnswers 保留（换主题不会让「上次答过什么」变成假的）。
 *
 * scope 投影与上面这层 envChanged 剥离**叠加生效**，互不替代：前者管「这条记忆属于哪些
 * 资料」，后者管「换了环境之后哪些指代不能再用」，是两件事。
 */
export function projectSummary(input: SummaryProjectionInput): SummaryProjection {
  const match = matcherFor(input);
  const filtered: FilteredMemory[] = [];
  const state = input.state;

  const userProvidedContext = sift(state.userProvidedContext, {
    prefix: 'summary:userContext', scopeOf: x => x.scope, sourceOf: x => x.sourceMessageId,
  }, match, filtered);
  const decisions = sift(state.decisions, {
    prefix: 'summary:decision', scopeOf: x => x.scope, sourceOf: x => x.sourceMessageId,
  }, match, filtered);
  const openThreads = sift(state.openThreads, {
    prefix: 'summary:openThread', scopeOf: x => x.scope, sourceOf: x => x.sourceMessageId,
  }, match, filtered);
  // corrections 没有范围位：纠正说的是「之前那句话错了」，它跟着被纠正的对象走，不跟资料走
  const corrections = state.corrections;
  const referents = input.envChanged ? [] : sift(state.referents, {
    prefix: 'summary:referent', scopeOf: x => x.scope, sourceOf: x => x.lastMentionMessageId,
  }, match, filtered);
  const constraints = sift(
    state.constraints.filter(isValidatedExplicitConversationConstraint),
    { prefix: 'summary:constraint', scopeOf: x => x.memoryScope, sourceOf: x => x.sourceMessageId },
    match,
    filtered,
  );
  const priorAnswers = sift(
    state.priorAnswers.filter(isValidatedPriorAnswer),
    { prefix: 'summary:priorAnswer', scopeOf: x => x.scope, sourceOf: x => x.messageRef },
    match,
    filtered,
  );
  // 历史目标是标量，走不了 sift 那条数组路子，但判定与记账口径完全一致
  const goal = input.envChanged ? undefined : state.activeGoal;
  const goalVerdict = goal ? match(goal.scope) : undefined;
  const historicalGoal = goal && goalVerdict?.keep ? goal : undefined;
  if (goal && goalVerdict && !goalVerdict.keep) {
    filtered.push({
      id: `summary:goal:${goal.sourceMessageId}`,
      sourceId: goal.sourceMessageId,
      reason: goalVerdict.reason,
      serialized: JSON.stringify(goal),
    });
  }

  const empty = !historicalGoal
    && userProvidedContext.length === 0 && decisions.length === 0 && openThreads.length === 0
    && corrections.length === 0 && referents.length === 0
    && constraints.length === 0 && priorAnswers.length === 0;
  // 规则七：投影完一条都不剩就不产片段（塞一个空壳只会让模型以为「我们什么都没聊过」
  // 这件事本身是条信息），但被筛掉的条目照样进清单
  if (empty) return { filtered };

  return {
    digest: JSON.stringify({
      userProvidedContext,
      decisions,
      openThreads,
      corrections,
      ...(input.envChanged ? {} : { referents }),
      ...(historicalGoal ? { historicalGoal } : {}),
      constraints,
      priorAnswers: priorAnswers.map(answer => ({
        messageRef: answer.messageRef,
        summary: answer.summary,
        evidenceIds: answer.evidenceIds,
        limitations: answer.limitations,
      })),
    }),
    filtered,
  };
}
