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
 *  4. 条目指向的资料一个都认不出来了（主题被删、书被删或滑出书目窗口）→ 就地降级进全局桶，
 *     照常注入，不丢弃。这条对主题和书**必须对称**：只救主题不救书的话，一条只打了 bookId
 *     的记忆会在那本书被删之后永远消失。
 *
 * 被拿掉的条目一条不落地进清单，且按「谁拿掉的」分档（范围/环境 vs 可信度）——把「信不过」
 * 记成「范围不对」，排查时会把人引去查 scope 标签，而真正的原因在摘要写入侧。
 *
 * state 有两处记忆：扁平数组（会话全局桶，含全部存量）与 scopedMemories（按范围分开的桶）。
 * 全局桶逐条判、桶按桶判，判据都是 matcherFor；命中的桶与全局桶合并成同一份 digest。
 */

import {
  isValidatedExplicitConversationConstraint,
  isValidatedPriorAnswer,
  type MemoryScope,
  type RetrievalGrant,
  type RollingSummaryState,
  type ScopedSessionMemory,
  type SummaryConstraint,
  type SummaryDecision,
  type SummaryGoal,
  type SummaryOpenThread,
  type SummaryPriorAnswer,
  type SummaryReferent,
  type SummaryUserContext,
  type TaskScope,
} from '../protocol';

/** envChanged 剥离的记账理由；与 scope 未命中分开写，排查时一眼看得出是哪条规则拿掉的 */
const ENV_CHANGED_REASON = '环境已切换，指代与历史目标不再可用（与 scope 无关）';
/** 可信度预过滤的记账理由（provenance/validation 没过，不是范围问题） */
const UNVALIDATED_REASON = '未通过可信度校验（provenance/validation）';
/** 多个桶都有历史目标时，落选那些的记账理由（它们没被范围筛掉，只是不如赢家贴题） */
const LESS_SPECIFIC_GOAL_REASON = '另有更贴合本轮范围的目标';

export interface SummaryProjectionInput {
  state: RollingSummaryState;
  /** 本轮环境与摘要生成时的环境不同（切了主题/换了书） */
  envChanged: boolean;
  taskScope: TaskScope;
  /** 检索沙箱：主题展开后的成员书，投影时并进 taskScope 的书集合一起比（见 queryScopeOf） */
  retrievalGrant: RetrievalGrant;
  /** 现存主题 id；条目的主题不在其中即视为已删除（规则四） */
  knownTopicIds: readonly string[];
  /** 现存书 id，同上。书被删/滑出书目窗口时同样要救，否则规则四只救主题不救书（见 matcherFor） */
  knownBookIds: readonly string[];
  /**
   * 主题 id → 成员书 id（范围解析顺带查到的）。查询侧靠它把本轮的书倒查成主题，见
   * queryScopeOf；缺省即不展开，行为与展开前逐字相同（Lab / 单测 / 老冻结包走这条）。
   */
  topicMemberBooks?: Readonly<Record<string, readonly string[]>>;
}

/** 被拿掉的一条记忆，Provider 据此产 ExcludedSection 记进 Manifest */
export interface FilteredMemory {
  /** 片段标识，形如 `summary:priorAnswer:<sourceMessageId>`；同源多条时补 `#2` 起的序号 */
  id: string;
  /** 出处（来源消息 id），Manifest 靠它追回原材料 */
  sourceId: string;
  /** 谁拿掉的：范围/环境，还是可信度校验 */
  status: 'filtered_scope' | 'filtered_untrusted';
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
 * 本轮查询侧的两个集合（判定器与 electGoal 共用一份口径：两处各写一遍展开，改一处漏一处时
 * 「哪些记忆注入」与「谁的目标上场」会各按各的范围算）。
 *
 * 书集合要**并上 retrievalGrant.preferredBookIds**：用户点了主题 A（taskScope.topicIds=[A]、
 * bookIds 为空），而当初那条记忆是在读 A 里某本书时记下的（scope.bookIds=[b7]、topicIds 为空）
 * ——只比 topicIds 两边一个字都对不上，可这条记忆明明就是 A 的。沙箱正好是「主题展开后的
 * 成员书」，拿它当 taskScope 的书面展开即可。
 *
 * 主题集合要**反过来再展开一次**：上面那条只修了「问主题、记忆打的是书」这一个方向，反方向
 * （在主题 A 里聊某本书时记下 scope={topicIds:[A]}，之后从单书入口问那本书）仍然一个字都对不
 * 上——用户明明是在接着刚才那本书的话说，记忆却被筛掉了。拿 topicMemberBooks 的倒排把本轮的
 * 书补成「包含这些书的主题」，两个方向就对称了。代价是单书入口下会捎上同主题的记忆（兄弟主题
 * 共享成员书时还会更多），那是「啰嗦」方向，本文件开篇的纪律允许。
 */
function queryScopeOf(input: SummaryProjectionInput): { topics: Set<string>; books: Set<string> } {
  const topics = new Set(input.taskScope.topicIds);
  // 必须并 preferredBookIds 而不是 allowedBookIds：后者现在恒等于全书架（检索沙箱已与范围
  // 解耦，见 protocol/contextCompiler.ts RetrievalGrant），拿它求交等于每条带 bookId 的记忆
  // 都命中，范围投影会静默失效——而「静默」正是这套投影当初要消灭的失败模式。
  const books = new Set([...input.taskScope.bookIds, ...input.retrievalGrant.preferredBookIds]);
  for (const [topicId, members] of Object.entries(input.topicMemberBooks ?? {})) {
    if (members.some(bookId => books.has(bookId))) topics.add(topicId);
  }
  return { topics, books };
}

/** 造本轮的判定器（查询侧集合口径见 queryScopeOf） */
function matcherFor(input: SummaryProjectionInput): (scope: MemoryScope | undefined) => Verdict {
  const keep: Verdict = { keep: true };
  // 规则三：没有范围指代或解析降级时不筛。绝不因为「匹配不到」注入空集
  if (input.taskScope.mode === 'library') return () => keep;

  const { topics, books } = queryScopeOf(input);
  const knownTopics = new Set(input.knownTopicIds);
  const knownBooks = new Set(input.knownBookIds);

  return (scope) => {
    // 规则一：没有 scope = 会话全局桶（存量条目全在这里），每轮必注入
    if (!scope) return keep;
    // 规则四：条目指向的资料**一个都认不出来了**（主题被删、书被删或滑出书目窗口）——
    // 就地降级进全局桶，而不是让它跟着消失。必须对主题和书对称：只救主题不救书的话，
    // 一条 scope={bookIds:['b7']} 的记忆在 b7 被删之后，会在此后每一个非 library 轮里被
    // 静默筛掉，正是本文件开篇禁止的那种失忆。认不出来就当没打过标签，宁可啰嗦。
    const recognized = scope.topicIds.some(id => knownTopics.has(id))
      || scope.bookIds.some(id => knownBooks.has(id));
    if (!recognized) return keep;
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

function kindOf<T>(
  prefix: string, scopeOf: (item: T) => MemoryScope | undefined, sourceOf: (item: T) => string,
): MemoryKind<T> {
  return { prefix, scopeOf, sourceOf };
}

/** 各类记忆的取值口径。全局桶与 scope 桶共用同一份：前缀分两套的话，同一条决定会因为
 * 「存在哪个桶里」而在 Manifest 里换个名字，排查时得记住两种写法。 */
const KIND = {
  userContext: kindOf<SummaryUserContext>('summary:userContext', x => x.scope, x => x.sourceMessageId),
  decision: kindOf<SummaryDecision>('summary:decision', x => x.scope, x => x.sourceMessageId),
  openThread: kindOf<SummaryOpenThread>('summary:openThread', x => x.scope, x => x.sourceMessageId),
  referent: kindOf<SummaryReferent>('summary:referent', x => x.scope, x => x.lastMentionMessageId),
  constraint: kindOf<SummaryConstraint>('summary:constraint', x => x.memoryScope, x => x.sourceMessageId),
  priorAnswer: kindOf<SummaryPriorAnswer>('summary:priorAnswer', x => x.scope, x => x.messageRef),
  goal: kindOf<SummaryGoal>('summary:goal', x => x.scope, x => x.sourceMessageId),
};

/**
 * 记一条被拿掉的记忆。
 *
 * id 平时就是 `前缀:来源消息`，只有真撞上了才补 `#2`、`#3`——一条消息产出两个 decision
 * 时两边 id 一模一样，Manifest 就说不清「筛掉的是哪一个」，TimelinePanel 那边还会撞
 * React key。补序号只在重复时发生，常见情况下 id 仍然是能一眼看懂的样子。
 */
function record<T>(
  item: T,
  kind: MemoryKind<T>,
  status: FilteredMemory['status'],
  reason: string,
  filtered: FilteredMemory[],
): void {
  const source = kind.sourceOf(item);
  const base = `${kind.prefix}:${source}`;
  let id = base;
  for (let n = 2; filtered.some(entry => entry.id === id); n += 1) id = `${base}#${n}`;
  filtered.push({ id, sourceId: source, status, reason, serialized: JSON.stringify(item) });
}

/** 整批拿掉并逐条记账（envChanged 那种「本轮环境不适用」的剥离走这里） */
function drop<T>(
  items: readonly T[],
  kind: MemoryKind<T>,
  reason: string,
  filtered: FilteredMemory[],
): T[] {
  for (const item of items) record(item, kind, 'filtered_scope', reason, filtered);
  return [];
}

/**
 * 可信度预过滤，但**不静默丢**：没过校验的条目照样记进清单。
 * 原来这一步是裸 `.filter(...)`，被它拿掉的条目在 Manifest 里查无此人——而 Manifest 存在的
 * 全部意义就是「没进 prompt 的都得查得到」，漏记哪一类都等于把那一类的失忆变回静默事故。
 */
function keepAndRecord<T>(
  items: readonly T[],
  isValid: (item: T) => boolean,
  kind: MemoryKind<T>,
  filtered: FilteredMemory[],
): T[] {
  const kept: T[] = [];
  for (const item of items) {
    if (isValid(item)) kept.push(item);
    else record(item, kind, 'filtered_untrusted', UNVALIDATED_REASON, filtered);
  }
  return kept;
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
    record(item, kind, 'filtered_scope', verdict.reason, filtered);
  }
  return kept;
}

/** 命中的桶收割出来的条目，与全局桶的条目并起来进同一份 digest */
interface ScopedHarvest {
  userProvidedContext: SummaryUserContext[];
  decisions: SummaryDecision[];
  openThreads: SummaryOpenThread[];
  referents: SummaryReferent[];
  priorAnswers: SummaryPriorAnswer[];
  goals: Array<{ goal: SummaryGoal; scope: MemoryScope }>;
}

/** 整桶筛掉：桶里每一条都单独记账。只记一句「整桶筛掉了」的话，用户问「你怎么把那条决定
 * 忘了」时 trace 里查不到那条决定——Manifest 的承诺是每一条被拿掉的记忆都查得到。 */
function dropBucket(bucket: ScopedSessionMemory, reason: string, filtered: FilteredMemory[]): void {
  drop(bucket.userProvidedContext, KIND.userContext, reason, filtered);
  drop(bucket.decisions, KIND.decision, reason, filtered);
  drop(bucket.openThreads, KIND.openThread, reason, filtered);
  drop(bucket.referents, KIND.referent, reason, filtered);
  drop(bucket.priorAnswers, KIND.priorAnswer, reason, filtered);
  if (bucket.activeGoal) record(bucket.activeGoal, KIND.goal, 'filtered_scope', reason, filtered);
}

/**
 * 逐桶判定并收割。判据仍是 matcherFor（library 全放行、任一命中即注入、认不出来就降级），
 * 只是拿**桶的** scope 去判——桶里的条目共享同一个范围，逐条判是白跑一遍。
 *
 * envChanged 剥离与可信度预过滤对桶内条目同样生效：桶换的是存放的地方，不是那两条规则。
 */
function harvestBuckets(
  input: SummaryProjectionInput,
  match: (scope: MemoryScope | undefined) => Verdict,
  filtered: FilteredMemory[],
): ScopedHarvest {
  const harvest: ScopedHarvest = {
    userProvidedContext: [], decisions: [], openThreads: [], referents: [], priorAnswers: [], goals: [],
  };
  for (const bucket of input.state.scopedMemories ?? []) {
    const verdict = match(bucket.scope);
    if (!verdict.keep) {
      dropBucket(bucket, verdict.reason, filtered);
      continue;
    }
    harvest.userProvidedContext.push(...bucket.userProvidedContext);
    harvest.decisions.push(...bucket.decisions);
    harvest.openThreads.push(...bucket.openThreads);
    harvest.referents.push(...(input.envChanged
      ? drop(bucket.referents, KIND.referent, ENV_CHANGED_REASON, filtered)
      : bucket.referents));
    harvest.priorAnswers.push(
      ...keepAndRecord(bucket.priorAnswers, isValidatedPriorAnswer, KIND.priorAnswer, filtered),
    );
    if (bucket.activeGoal) harvest.goals.push({ goal: bucket.activeGoal, scope: bucket.scope });
  }
  return harvest;
}

/**
 * 选出唯一的历史目标（digest 里它是标量）。命中的桶里有目标就用桶里的——那是「用户在这个
 * 范围下定的目标」，比会话全局那个更贴题；多个桶都有时取与本轮范围交集最大的，交集一样大
 * 时取范围更窄的那个（更专的桶更贴题，而且这条得是确定规则：不能让用户看到谁的目标取决于
 * 桶的存储顺序）。落选的一律进清单，理由写明「另有更贴合的目标」而不是范围不对——否则排查
 * 的人会去查 scope 标签，而这里根本不是标签的问题。
 */
function electGoal(
  input: SummaryProjectionInput,
  match: (scope: MemoryScope | undefined) => Verdict,
  candidates: ScopedHarvest['goals'],
  filtered: FilteredMemory[],
): SummaryGoal | undefined {
  const global = input.state.activeGoal;
  const losers: Array<{ goal: SummaryGoal; reason: string }> = [];
  // envChanged 时历史目标整类不可用（桶里的也一样：它同样是把指代拉向旧对象的那股力量）
  if (input.envChanged) {
    for (const item of [...candidates.map(c => c.goal), ...(global ? [global] : [])]) {
      record(item, KIND.goal, 'filtered_scope', ENV_CHANGED_REASON, filtered);
    }
    return undefined;
  }
  const { topics, books } = queryScopeOf(input);
  const overlap = (scope: MemoryScope) => scope.topicIds.filter(id => topics.has(id)).length
    + scope.bookIds.filter(id => books.has(id)).length;
  const width = (scope: MemoryScope) => scope.topicIds.length + scope.bookIds.length;
  const ranked = [...candidates].sort(
    (a, b) => overlap(b.scope) - overlap(a.scope) || width(a.scope) - width(b.scope),
  );
  let winner = ranked[0]?.goal;
  for (const rest of ranked.slice(1)) losers.push({ goal: rest.goal, reason: LESS_SPECIFIC_GOAL_REASON });
  if (global) {
    const verdict = match(global.scope);
    if (!verdict.keep) losers.push({ goal: global, reason: verdict.reason });
    else if (winner) losers.push({ goal: global, reason: LESS_SPECIFIC_GOAL_REASON });
    else winner = global;
  }
  for (const loser of losers) record(loser.goal, KIND.goal, 'filtered_scope', loser.reason, filtered);
  return winner;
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
  // 先收桶再判全局：两边的条目最后合成同一份 digest，读侧不该看见记忆是分开存的
  const scoped = harvestBuckets(input, match, filtered);

  const userProvidedContext = [
    ...sift(state.userProvidedContext, KIND.userContext, match, filtered),
    ...scoped.userProvidedContext,
  ];
  const decisions = [...sift(state.decisions, KIND.decision, match, filtered), ...scoped.decisions];
  const openThreads = [...sift(state.openThreads, KIND.openThread, match, filtered), ...scoped.openThreads];
  // corrections 没有范围位、也不分桶：纠正说的是「之前那句话错了」，跟着被纠正的对象走，不跟资料走
  const corrections = state.corrections;
  // envChanged 剥离与可信度预过滤也要记账：Manifest 的承诺是「没进 prompt 的都查得到」，
  // 只记 scope 筛掉的那一批，用户报「你怎么忘了『那本』指的是哪本」时 trace 里照样一片空白
  const referents = [
    ...(input.envChanged
      ? drop(state.referents, KIND.referent, ENV_CHANGED_REASON, filtered)
      : sift(state.referents, KIND.referent, match, filtered)),
    ...scoped.referents,
  ];
  // 约束只在全局桶（会话级规矩，写入侧就没分桶，见 RollingSummaryState 注释），而且
  // **不按 scope 过滤**：「以后都用中文回答」不属于某个主题，拿本轮范围去筛它就是朝遗忘倒——
  // 用户在主题 A 立的规矩，换到主题 B 就悄悄失效，而他完全看不出发生了什么。写入侧照盖的
  // memoryScope 章只作出处（这条规矩是在哪立的），不参与判定。可信度过滤照旧、照记账。
  const constraints = keepAndRecord(
    state.constraints, isValidatedExplicitConversationConstraint, KIND.constraint, filtered,
  );
  const priorAnswers = [
    ...sift(
      keepAndRecord(state.priorAnswers, isValidatedPriorAnswer, KIND.priorAnswer, filtered),
      KIND.priorAnswer,
      match,
      filtered,
    ),
    ...scoped.priorAnswers,
  ];
  // 历史目标是标量，走不了 sift 那条数组路子：谁上场由 electGoal 定，落选的照样记账
  const historicalGoal = electGoal(input, match, scoped.goals, filtered);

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
      // 问题原文必须带出去：只给结论，模型认不出「这题上一轮已经答过」，同一 session 里
      // 用户复述一遍就会被当成新问题重新研究一轮（存量摘要没这个字段，缺省就不带）
      priorAnswers: priorAnswers.map(answer => ({
        messageRef: answer.messageRef,
        ...(answer.question ? { question: answer.question } : {}),
        summary: answer.summary,
        evidenceIds: answer.evidenceIds,
        limitations: answer.limitations,
      })),
    }),
    filtered,
  };
}
