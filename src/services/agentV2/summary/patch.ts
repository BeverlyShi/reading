/**
 * summary/patch.ts — SummaryPatch 校验与应用（BEV-362，纯逻辑）
 *
 * 模型只输出严格 Schema 的 SummaryPatch；代码负责版本、去重、引用校验、覆盖关系、原子写与裁剪。
 * 本文件是滚动摘要的可测核心，不含 IO 与模型调用。规则见 Linear BEV-362 §3。
 */

import {
  SUMMARY_SCHEMA_VERSION,
  messageRef,
  parseRef,
  type MemoryScope,
  type RollingSummary,
  type RollingSummaryState,
  type SummaryConstraint,
  type SummaryOpenThread,
  type SummaryPatch,
  isValidatedExplicitConversationConstraint,
  isValidatedPriorAnswer,
} from '../protocol';
import { TOKEN_BUDGET, estimateStateTokens, estimateTokens } from '../tokens';
import {
  allBuckets,
  cloneScopedMemories,
  createMemoryRouter,
  hasThreadSource,
  resolveThreads,
  trimScopedMemories,
  upsertOpenThread,
  upsertReferent,
} from './scopedBuckets';

/**
 * state 各集合的条数上界（A3-c；A3-e 降级为「token 超限后的第一档」）。
 *
 * 为什么要有条数上界：能被软上限裁掉的只有「已解决线程 / 被覆盖约束 / 最旧历史回答」三类，
 * corrections、referents、decisions、userProvidedContext 四类只增不减，长会话下无声长到
 * 几千 token，把注入预算挤爆。
 *
 * 但它**不再无条件执行**（A3-e）：无条件裁意味着 state 才 400 token（离 summaryMax 还
 * 差得远）也会因为「纠正攒到第 21 条」而丢掉最旧那条——白白损失记忆换不来任何预算收益。
 * 现在的分档是：token 未超限一律不动；超限了先按本上界裁（确定性、与估算无关），再走软
 * 上限裁剪，最后才是硬兜底。裁掉的条数记进 stats.droppedByLimit，别让它继续零遥测。
 */
const STATE_LIMITS = {
  /** 纠正项：同一「来源+被纠正对象」只留最新一条，再按条数保留最近 20 */
  corrections: 20,
  /** 指代索引：LRU，命中即移到尾部（见 upsertReferent），超限从头部裁 */
  referents: 30,
  decisions: 30,
  userProvidedContext: 20,
} as const;

/** state 里可被裁剪的数组字段（activeGoal 是标量，不入裁剪序） */
type TrimmableField =
  | 'priorAnswers' | 'corrections' | 'decisions'
  | 'userProvidedContext' | 'referents' | 'openThreads' | 'constraints';

/**
 * 硬兜底裁剪顺序（阶段 2B）：先丢易重建的 referents/openThreads，再处理其它派生记忆。
 * validated priorAnswers 与 validated explicit conversation constraints 在 dropOldestTrimmable
 * 内受保护，仅当所有非可信记忆都裁光后才进入最后兜底。
 */
const HARD_TRIM_ORDER: TrimmableField[] = [
  'referents', 'openThreads', 'userProvidedContext',
  'decisions', 'corrections', 'priorAnswers', 'constraints',
];

export class SummaryPatchError extends Error {
  constructor(detail: string) {
    super(`Invalid SummaryPatch: ${detail}`);
    this.name = 'SummaryPatchError';
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** 严格校验模型输出的 SummaryPatch 外形（不校验 ref 真值——真值校验在 applySummaryPatch） */
export function assertSummaryPatch(value: unknown): asserts value is SummaryPatch {
  if (!isRecord(value)) throw new SummaryPatchError('expected an object');
  if (!nonEmptyString(value.summarizerVersion)) {
    throw new SummaryPatchError('summarizerVersion must be a non-empty string');
  }
  if (typeof value.coveredThroughMessageId !== 'string') {
    throw new SummaryPatchError('coveredThroughMessageId must be a string');
  }
  const arrays: Array<keyof SummaryPatch> = [
    'addUserProvidedContext', 'addConstraints', 'supersedeConstraintSourceIds',
    'addDecisions', 'upsertReferents', 'addPriorAnswers', 'upsertOpenThreads',
    'resolveThreadSourceIds', 'addCorrections',
  ];
  for (const key of arrays) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined && !Array.isArray(v)) {
      throw new SummaryPatchError(`${String(key)} must be an array when present`);
    }
  }
}

// ───────────────────────── 元素级校验（A3-a）─────────────────────────
//
// assertSummaryPatch 只看外形（顶层字段类型、数组是不是数组），数组「里面」是什么一概不看：
// 模型吐一条 `{ value: '只看书' }` 缺 sourceMessageId 的约束，或者 `type: '来源'` 这种
// 越界枚举，都会被原样 push 进 state 一直躺到探测环。方向是**拒收防污染**：单条元素非法
// 就丢这一条并计数，不因此让整份 patch 降级（模型抄错一个字段不该让整轮摘要白跑）。

const CONSTRAINT_TYPES = new Set(['source', 'scope', 'time', 'format', 'language', 'depth']);
const CONSTRAINT_SCOPES = new Set(['turn', 'conversation']);
const CONSTRAINT_STATUSES = new Set(['active', 'superseded']);
const THREAD_STATUSES = new Set(['open', 'resolved', 'abandoned']);

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(x => typeof x === 'string');
}

/**
 * 逐元素过滤：非 object 或校验器返回 null 的元素单条拒收并计数。
 * items 为 undefined 时原样返回 undefined（「字段没给」与「字段给了空数组」语义不同）。
 */
function sanitizeArray<T>(
  items: unknown[] | undefined,
  validate: (item: Record<string, unknown>) => T | null,
  reject: () => void,
): T[] | undefined {
  if (items === undefined) return undefined;
  const out: T[] = [];
  for (const raw of items) {
    const v = isRecord(raw) ? validate(raw) : null;
    if (v === null) {
      reject();
      continue;
    }
    out.push(v);
  }
  return out;
}

export interface SanitizedSummaryPatch {
  patch: SummaryPatch;
  /** 元素级校验拒收的元素条数（缺必填 / 枚举越界 / 数组元素类型不符） */
  rejectedByShape: number;
  /** 模型自己塞了 scope 的元素条数（字段被丢弃，元素本身照常入库，见 dropModelScope） */
  rejectedScopes: number;
}

/**
 * 模型不得产范围标签（同「模型不得生成资源 ID」的既有纪律）：scope 由代码按 sourceMessageId
 * 回查消息上的留痕盖章（applySummaryPatch.scopeOf），模型编一个 topic id 出来只会让条目
 * 投影到错误的轮次上，而这类错误是静默的。
 *
 * 处置是**丢字段不丢元素**：内容本身没问题，没必要因为多了个字段就整条拒收。各校验器本就
 * 逐字段重建元素对象，字段自然被丢掉，这里只负责数一笔——丢弃计数单独记，不混进
 * rejectedByShape（那是「元素没进来」的口径）。
 *
 * key 随类型变：SummaryConstraint 的 `scope` 是它自己的生效范围（turn/conversation），
 * 资料归属范围在它上面叫 memoryScope，拿错 key 会把合法字段当成模型幻觉。
 */
function noteModelScope(
  item: Record<string, unknown>,
  key: 'scope' | 'memoryScope',
  note: () => void,
): void {
  if (item[key] !== undefined) note();
}

/**
 * 元素级校验：在 assertSummaryPatch 的顶层外形校验之后，逐个数组元素查必填与枚举，
 * 非法元素单条剔除并计数，返回「只剩合法元素」的新 patch（不改入参）。
 *
 * 唯一的宽进口子是 constraint.status 缺省回填 'active'——模型经常省略它，而这个缺省值
 * 是确定的（新加的约束当然是生效中）；其余字段一律缺什么拒什么，不猜。
 */
export function sanitizeSummaryPatch(patch: SummaryPatch): SanitizedSummaryPatch {
  let rejectedByShape = 0;
  let rejectedScopes = 0;
  const reject = () => { rejectedByShape += 1; };
  const noteScope = () => { rejectedScopes += 1; };

  const addUserProvidedContext = sanitizeArray(patch.addUserProvidedContext, (item) => {
    noteModelScope(item, 'scope', noteScope);
    return nonEmptyString(item.text) && nonEmptyString(item.sourceMessageId)
      ? { text: item.text, sourceMessageId: item.sourceMessageId }
      : null;
  }, reject);

  const addConstraints = sanitizeArray(patch.addConstraints, (item) => {
    noteModelScope(item, 'memoryScope', noteScope);
    // status 缺省回填 'active'（唯一宽进口径，见函数头注释）
    const status = item.status === undefined ? 'active' : item.status;
    if (
      typeof item.type !== 'string' || !CONSTRAINT_TYPES.has(item.type)
      || !nonEmptyString(item.value)
      || typeof item.scope !== 'string' || !CONSTRAINT_SCOPES.has(item.scope)
      || !nonEmptyString(item.sourceMessageId)
      || typeof status !== 'string' || !CONSTRAINT_STATUSES.has(status)
    ) return null;
    return {
      type: item.type as SummaryConstraint['type'],
      value: item.value,
      scope: item.scope as SummaryConstraint['scope'],
      sourceMessageId: item.sourceMessageId,
      status: status as SummaryConstraint['status'],
    };
  }, reject);

  const addDecisions = sanitizeArray(patch.addDecisions, (item) => {
    noteModelScope(item, 'scope', noteScope);
    return nonEmptyString(item.text) && nonEmptyString(item.sourceMessageId) && isStringArray(item.relatedRefs)
      ? { text: item.text, sourceMessageId: item.sourceMessageId, relatedRefs: item.relatedRefs }
      : null;
  }, reject);

  const upsertReferents = sanitizeArray(patch.upsertReferents, (item) => {
    noteModelScope(item, 'scope', noteScope);
    return nonEmptyString(item.expression) && nonEmptyString(item.targetRef)
      && nonEmptyString(item.label) && nonEmptyString(item.lastMentionMessageId)
      ? {
        expression: item.expression, targetRef: item.targetRef,
        label: item.label, lastMentionMessageId: item.lastMentionMessageId,
      }
      : null;
  }, reject);

  const addPriorAnswers = sanitizeArray(patch.addPriorAnswers, (item) => {
    noteModelScope(item, 'scope', noteScope);
    return nonEmptyString(item.messageRef) && nonEmptyString(item.summary)
      && isStringArray(item.evidenceIds) && isStringArray(item.limitations)
      ? {
        messageRef: item.messageRef, summary: item.summary,
        evidenceIds: item.evidenceIds, limitations: item.limitations,
      }
      : null;
  }, reject);

  const upsertOpenThreads = sanitizeArray(patch.upsertOpenThreads, (item) => {
    noteModelScope(item, 'scope', noteScope);
    return nonEmptyString(item.text) && nonEmptyString(item.sourceMessageId)
      && typeof item.status === 'string' && THREAD_STATUSES.has(item.status)
      ? {
        text: item.text, sourceMessageId: item.sourceMessageId,
        status: item.status as SummaryOpenThread['status'],
      }
      : null;
  }, reject);

  const addCorrections = sanitizeArray(patch.addCorrections, (item) => (
    nonEmptyString(item.sourceMessageId) && nonEmptyString(item.supersededRef)
      && nonEmptyString(item.correction)
      ? {
        sourceMessageId: item.sourceMessageId, supersededRef: item.supersededRef,
        correction: item.correction,
      }
      : null
  ), reject);

  // 裸字符串数组：非字符串/空串同样单条拒收（拿它去匹配 sourceMessageId 只会是空转）
  const sanitizeIds = (ids: string[] | undefined) => (ids === undefined ? undefined : ids.filter((v) => {
    if (nonEmptyString(v)) return true;
    reject();
    return false;
  }));
  const supersedeConstraintSourceIds = sanitizeIds(patch.supersedeConstraintSourceIds);
  const resolveThreadSourceIds = sanitizeIds(patch.resolveThreadSourceIds);

  // setActiveGoal：null 是「清空目标」的合法语义，保留；非法对象整体丢弃并计数。
  // 合法时逐字段重建（而非原样透传）——这是模型唯一能把 scope 夹带进 state 的对象字段。
  let setActiveGoal = patch.setActiveGoal;
  if (setActiveGoal !== undefined && setActiveGoal !== null) {
    const goal: Record<string, unknown> = setActiveGoal;
    noteModelScope(goal, 'scope', noteScope);
    if (!nonEmptyString(goal.text) || !nonEmptyString(goal.sourceMessageId)) {
      setActiveGoal = undefined;
      reject();
    } else {
      setActiveGoal = { text: goal.text, sourceMessageId: goal.sourceMessageId };
    }
  }

  return {
    patch: {
      ...patch,
      setActiveGoal,
      addUserProvidedContext,
      addConstraints,
      supersedeConstraintSourceIds,
      addDecisions,
      upsertReferents,
      addPriorAnswers,
      upsertOpenThreads,
      resolveThreadSourceIds,
      addCorrections,
    },
    rejectedByShape,
    rejectedScopes,
  };
}

/** 空 state 的唯一定义（persistence 的解析兜底也复用它，避免两份字面量各自演进） */
export function emptyState(): RollingSummaryState {
  return {
    userProvidedContext: [],
    constraints: [],
    decisions: [],
    referents: [],
    priorAnswers: [],
    openThreads: [],
    corrections: [],
  };
}

/** 深拷贝 state：后续会改写元素对象（supersede / 线程状态），浅拷贝会污染调用方的 prev */
function cloneState(state: RollingSummaryState): RollingSummaryState {
  return structuredClone(state);
}

/** 按 key 去重保最新（保持原有相对顺序，重复项以最后一条为准） */
function dedupeKeepLatest<T>(items: T[], keyOf: (item: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) byKey.set(keyOf(item), item);
  return [...byKey.values()];
}

/**
 * 条数上界档：四类只增不减的集合各保留最近若干条，返回丢弃条数。
 *
 * 各 scope 桶按同一套上界、同一个触发条件（token 超限才走到这一档）各裁各的：桶内原先只有
 * token 保底约束，一个桶被大量短条目写爆时条数无上界，保底额度又拦不住它。openThreads /
 * priorAnswers 两类不设条数上界，与全局桶口径一致（前者能被软上限裁、后者是可信记忆）。
 */
function applyCountLimits(state: RollingSummaryState): number {
  let dropped = 0;
  const cap = <T>(items: T[], limit: number): T[] => {
    if (items.length <= limit) return items;
    dropped += items.length - limit;
    return items.slice(-limit);
  };
  state.corrections = cap(state.corrections, STATE_LIMITS.corrections);
  state.referents = cap(state.referents, STATE_LIMITS.referents);
  state.decisions = cap(state.decisions, STATE_LIMITS.decisions);
  state.userProvidedContext = cap(state.userProvidedContext, STATE_LIMITS.userProvidedContext);
  for (const bucket of state.scopedMemories ?? []) {
    bucket.referents = cap(bucket.referents, STATE_LIMITS.referents);
    bucket.decisions = cap(bucket.decisions, STATE_LIMITS.decisions);
    bucket.userProvidedContext = cap(bucket.userProvidedContext, STATE_LIMITS.userProvidedContext);
  }
  return dropped;
}

/**
 * 从裁剪序里挑第一个非空集合，删掉它最旧的一条，返回「本次至少省下多少 token」的下界估值。
 *
 * 为什么返回下界而不是精确值（A3-e）：老实现每删一条就 `JSON.stringify(state)` 全量重估，
 * n 条元素就是 O(n²) 次序列化——极端 state（几十 KB）下这是纯浪费。改成「删一条减一次」
 * 的增量记账后必须保证不会**少裁**，故这里刻意取下界：单条自身的序列化估值减 1
 * （estimateTokens 对非 CJK 段做 ceil，拆分求和最多比整体估算多算 1 token）。
 * 记账值恒 ≥ 真实估值 ⇒ 记账值降到阈值以下时真实值必然也在阈值以下，不需要终态复核。
 */
function dropOldestTrimmable(state: RollingSummaryState): number | null {
  for (const field of HARD_TRIM_ORDER) {
    const items: unknown[] = state[field];
    const removableIndex = items.findIndex((item) => {
      if (field === 'priorAnswers') return !isValidatedPriorAnswer(item as RollingSummaryState['priorAnswers'][number]);
      if (field === 'constraints') {
        return !isValidatedExplicitConversationConstraint(item as RollingSummaryState['constraints'][number]);
      }
      return true;
    });
    if (removableIndex < 0) continue;
    const [oldest] = items.splice(removableIndex, 1);
    return Math.max(0, estimateTokens(JSON.stringify(oldest)) - 1);
  }
  // 极端超限才动可信记忆；它们仍必须服从“落库 state 不得撑爆预算”的最终不变式。
  for (const field of ['priorAnswers', 'constraints'] as const) {
    const items = state[field];
    if (items.length === 0) continue;
    const [oldest] = items.splice(0, 1);
    return Math.max(0, estimateTokens(JSON.stringify(oldest)) - 1);
  }
  // 所有可裁集合都空了还超限（activeGoal 自身巨大，异常数据）——
  // 无可再裁，返回 null 让调用方跳出而不是死循环；这两项本就不该出现在裁剪序里。
  return null;
}

export interface TrimStateResult {
  state: RollingSummaryState;
  /** 被 STATE_LIMITS 条数上界丢弃的元素条数（A3-e 遥测） */
  droppedByLimit: number;
}

/**
 * 确定性裁剪（A3-c 重写，A3-e 调档）：token 未超限一律不动，超限后四段式。
 *
 *  0. **无条件去重**：corrections 按「sourceMessageId+supersededRef」保最新（同一处被
 *     反复纠正只留最后一次）。这是语义正确性，不是省预算，故不受 token 门槛约束。
 *  1. **条数上界**：四类只增不减的集合各按 STATE_LIMITS 保留最近若干条（A3-e 之前这档
 *     是无条件的，见 STATE_LIMITS 注释）；各 scope 桶按同一套上界同时裁，见 applyCountLimits。
 *  2. **软上限裁剪**（既有口径保留）：移除已解决/放弃线程、被覆盖约束。
 *  3. **分桶保底**（§4.2）：各 scope 桶先各自裁到保底额度，见 trimScopedMemories。
 *     它必须排在硬兜底之前——否则「越旧越先裁」会把最早那个主题的桶整个裁光，而那正是
 *     用户过一会儿要回去接着聊的那个。
 *  4. **硬兜底**：按 HARD_TRIM_ORDER 从最旧裁（referents/openThreads 先动，validated
 *     prior answers / explicit constraints 最后动），直到 ≤ summaryMax。增量记账，见
 *     dropOldestTrimmable。
 *
 * 与旧注释「当前目标、有效约束、纠正、挂起决定绝不静默丢弃」的冲突是**有意取舍**：
 * 旧口径在极端 state 下会把超预算的摘要原样落库，注入后挤掉逐字上下文——那是确定会
 * 发生的劣化；硬兜底裁掉一条 active 约束是低概率事件，且拿遥测（A3-d 的 stateTokens）
 * 可观测。宁可少记一条，不可让摘要撑爆预算。
 */
function trimState(state: RollingSummaryState): TrimStateResult {
  // 后续各档就地改写数组，故先把每个集合复制一份，绝不改到调用方手里的 state
  const trimmed: RollingSummaryState = {
    ...state,
    corrections: dedupeKeepLatest(state.corrections, c => `${c.sourceMessageId} ${c.supersededRef}`),
    referents: [...state.referents],
    decisions: [...state.decisions],
    userProvidedContext: [...state.userProvidedContext],
    priorAnswers: [...state.priorAnswers],
    openThreads: [...state.openThreads],
    constraints: [...state.constraints],
    scopedMemories: cloneScopedMemories(state.scopedMemories),
  };
  let tokens = estimateStateTokens(trimmed);
  if (tokens <= TOKEN_BUDGET.summaryMax) return { state: trimmed, droppedByLimit: 0 };

  let droppedByLimit = applyCountLimits(trimmed);
  tokens = estimateStateTokens(trimmed);
  if (tokens <= TOKEN_BUDGET.summaryMax) return { state: trimmed, droppedByLimit };

  trimmed.openThreads = trimmed.openThreads.filter(t => t.status === 'open');
  trimmed.constraints = trimmed.constraints.filter(c => c.status === 'active');
  tokens = estimateStateTokens(trimmed);

  const scopedTrim = trimScopedMemories(trimmed, tokens, TOKEN_BUDGET.summaryMax);
  tokens = scopedTrim.tokens;
  droppedByLimit += scopedTrim.dropped;

  // 硬兜底：绝不超限落库。记账式递减，全程只在进出各估一次全量
  while (tokens > TOKEN_BUDGET.summaryMax) {
    const saved = dropOldestTrimmable(trimmed);
    if (saved === null) break;
    tokens -= saved;
  }
  return { state: trimmed, droppedByLimit };
}

/** 一次 patch 应用的质量计数（A3-a；A3-d 落 trace，用于观测模型输出质量） */
export interface SummaryPatchStats {
  /**
   * 各字段「命中」条数——通过全部校验、进入应用逻辑的元素数。
   * 内容去重（如同值约束）被跳过的仍计命中：这里量的是模型产出质量，不是 state 增量。
   */
  fieldCounts: {
    userProvidedContext: number;
    constraints: number;
    supersededConstraintSourceIds: number;
    decisions: number;
    referents: number;
    priorAnswers: number;
    openThreads: number;
    resolvedThreadSourceIds: number;
    corrections: number;
  };
  /** 元素级外形校验拒收数（缺必填 / 枚举越界 / 类型不符） */
  rejectedByShape: number;
  /** 模型自产 scope 被丢弃的元素数（元素本身照常入库，见 noteModelScope） */
  rejectedScopes: number;
  /** ref 真值校验拒收数（模型编造的 messageId），含 referents */
  rejectedByRef: number;
  /**
   * 被 trimState 条数上界与分桶保底裁剪丢弃的元素条数（A3-e；§4.2 起含桶内条目）。
   * 与 rejected* 的区别：那两项是「没进来」，这项是「进来过又被挤出去」——长期非 0
   * 说明 STATE_LIMITS 定得太紧或长会话确实在丢记忆，是调参的唯一依据。
   */
  droppedByLimit: number;
}

export interface ApplyPatchResult {
  summary: RollingSummary;
  /** 因引用失效被拒绝的 referent expression（引用真值约束，见 §3） */
  rejectedReferents: string[];
  /** 本次应用的命中/拒收计数（A3-a） */
  stats: SummaryPatchStats;
}

export interface ApplySummaryPatchParams {
  prev: RollingSummary | null;
  patch: SummaryPatch;
  conversationId: string;
  sourceHash: string;
  /** 权威覆盖游标：由维护流程从本次挤出段末条派生，不采信模型输出 */
  coveredThroughMessageId: string;
  /** 权威摘要器版本：代码侧常量传入（避免 patch.ts 反向依赖 summarizer.ts） */
  summarizerVersion: string;
  /**
   * 判定 ref 是否真实存在于已知消息/资源引用集；referent 的 targetRef 与
   * lastMentionMessageId 必须都通过校验，否则该 referent 被拒绝（不入摘要，收集到 rejected）。
   */
  refValidator: (ref: string) => boolean;
  /**
   * 按来源消息回查本条记忆的归属范围（§4.2）：**模型不产 scope，代码盖章**。
   *
   * 只盖在本次**新增**的条目上，已存在的条目一律不回填、不改动——那些条目当初记下时的
   * 范围只有当初的消息知道，事后拿另一轮的范围盖上去是伪造。查不到就不加这个字段，
   * 条目落进会话全局桶每轮必注入（兜底规则一）。
   */
  scopeOf?: (sourceMessageId: string) => MemoryScope | undefined;
}

/**
 * 应用 patch 得到新版摘要（纯函数）。
 *
 * 覆盖游标与摘要器版本一律以调用方给的权威值落库：这两个字段是代码可确定性推导的事实
 * （挤出段末条 / 代码常量），让模型输出决定它们等于把「摘要覆盖到哪」的账本交给模型编造。
 * 模型仍须输出这两字段（assertSummaryPatch 不放松），但只做一致性打点——不一致时 warn，
 * 不拒绝整份 patch（模型抄错一个 id 不该让整轮摘要降级）。
 *
 * A3-a：元素级校验（sanitizeSummaryPatch）在此内联执行，而不是只挂在生成流程上——
 * 保证「任何进 state 的元素都过了必填/枚举校验」这条不变式没有旁路（测试与未来调用点
 * 都走同一个门），stats.rejectedByShape 也因此与 rejectedByRef 出自同一次应用。
 */
export function applySummaryPatch(params: ApplySummaryPatchParams): ApplyPatchResult {
  const {
    prev, conversationId, sourceHash,
    coveredThroughMessageId, summarizerVersion, refValidator,
  } = params;
  const { patch, rejectedByShape, rejectedScopes } = sanitizeSummaryPatch(params.patch);
  const fieldCounts: SummaryPatchStats['fieldCounts'] = {
    userProvidedContext: 0, constraints: 0, supersededConstraintSourceIds: 0,
    decisions: 0, referents: 0, priorAnswers: 0, openThreads: 0,
    resolvedThreadSourceIds: 0, corrections: 0,
  };
  let rejectedByRef = 0;

  if (
    patch.coveredThroughMessageId !== coveredThroughMessageId
    || patch.summarizerVersion !== summarizerVersion
  ) {
    console.warn('[agentV2] SummaryPatch 打点字段与代码权威值不一致', {
      conversationId,
      patchCoveredThroughMessageId: patch.coveredThroughMessageId,
      authoritativeCoveredThroughMessageId: coveredThroughMessageId,
      patchSummarizerVersion: patch.summarizerVersion,
      authoritativeSummarizerVersion: summarizerVersion,
    });
  }

  // 深拷贝而非展开：下面会就地改写 constraint.status / openThread.status，
  // 浅拷贝只复制数组、元素仍与 prev 共享，patch 被丢弃时会留下已损坏的 prev。
  const state = cloneState(prev?.state ?? emptyState());
  // 记忆路由器（§4.2）：按来源消息定出「这条落哪个桶 + 盖什么章」，桶内去重/覆盖语义与扁平
  // 数组逐字相同、只是作用域缩到桶内（标签只管读、桶才管写，见 scopedBuckets.ts）。来源先过
  // refKey——priorAnswers 那一路给的是 messageRef，可能带 `message:` 前缀，库里的键是裸 id。
  const route = createMemoryRouter(state, id => params.scopeOf?.(refKey(id)));

  if (patch.setActiveGoal !== undefined) {
    const goal = patch.setActiveGoal;
    // 清空目标（null）只清全局那个：模型给不出「清哪个范围的」，跨桶连坐等于替用户忘掉别的主题
    if (!goal) state.activeGoal = undefined;
    else {
      const { bucket, stamp } = route(goal.sourceMessageId);
      bucket.activeGoal = stamp(goal);
    }
  }
  for (const item of patch.addUserProvidedContext ?? []) {
    fieldCounts.userProvidedContext += 1;
    const { bucket, stamp } = route(item.sourceMessageId);
    if (!bucket.userProvidedContext.some(x => x.text === item.text && x.sourceMessageId === item.sourceMessageId)) {
      bucket.userProvidedContext.push(stamp(item));
    }
  }
  for (const sid of patch.supersedeConstraintSourceIds ?? []) {
    fieldCounts.supersededConstraintSourceIds += 1;
    for (const c of state.constraints) {
      if (c.sourceMessageId === sid) c.status = 'superseded';
    }
  }
  // ref 真值校验推广（A3-a）：约束的 sourceMessageId 也必须是真实消息 id——编造来源的
  // 约束一旦入库就是「谁也追不回来源、却一直生效」的幽灵规则，比不记录更糟。
  //
  // 约束**不分桶**（§4.2）：它是会话级的规矩（「以后都用中文回答」不属于某个主题），关进
  // 某个桶只会让它在别的主题下悄悄失效。memoryScope 章仍照盖，但它只作出处（这条规矩是在
  // 哪立的），投影不按它过滤——同一个理由，读侧也不许拿本轮范围把约束筛掉。
  for (const c of patch.addConstraints ?? []) {
    if (!refValidator(c.sourceMessageId)) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.constraints += 1;
    if (!state.constraints.some(x => x.value === c.value && x.sourceMessageId === c.sourceMessageId)) {
      state.constraints.push(route(c.sourceMessageId).stamp(c, 'memoryScope'));
    }
  }
  for (const d of patch.addDecisions ?? []) {
    fieldCounts.decisions += 1;
    const { bucket, stamp } = route(d.sourceMessageId);
    if (!bucket.decisions.some(x => x.text === d.text && x.sourceMessageId === d.sourceMessageId)) {
      bucket.decisions.push(stamp(d));
    }
  }

  const rejectedReferents: string[] = [];
  for (const r of patch.upsertReferents ?? []) {
    if (!refValidator(r.targetRef) || !refValidator(r.lastMentionMessageId)) {
      rejectedReferents.push(r.expression);
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.referents += 1;
    // 落库形态恒为 message:<id> 前缀（约定，见 normalizeTargetRef）：模型可能直接输出裸
    // messageId，也可能输出已加前缀的 ref；写侧在此统一归一，probe/recall.ts 的
    // parseRef 消费时才有稳定的单一格式，无需读侧再猜测两种写法。
    const { bucket, stamp } = route(r.lastMentionMessageId);
    upsertReferent(bucket.referents, stamp({ ...r, targetRef: normalizeTargetRef(r.targetRef) }));
  }

  for (const a of patch.addPriorAnswers ?? []) {
    if (!refValidator(a.messageRef)) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.priorAnswers += 1;
    const { bucket, stamp } = route(a.messageRef);
    if (!bucket.priorAnswers.some(x => x.messageRef === a.messageRef)) {
      bucket.priorAnswers.push(stamp(a));
    }
  }
  for (const t of patch.upsertOpenThreads ?? []) {
    fieldCounts.openThreads += 1;
    const { bucket, stamp } = route(t.sourceMessageId);
    upsertOpenThread(state, bucket, stamp(t));
  }
  // 显式关闭线程（A3-c）：模型只要给出「问题是在哪条消息里提出的」就能关，不必逐字复现
  // 当初那句 text（upsertOpenThreads 的老路子）。
  //
  // 校验域豁免（A3-e）：refValidator 的域是「本次加载窗口内的消息」（最近 60 条），而
  // **要关闭的线程按定义是老问题**，它的 sourceMessageId 几乎必然已滑出窗口——一律走窗口
  // 校验等于让线程永远关不掉，openThreads 只增不减直到被裁剪挤掉。故先看 state：id 命中
  // 既有线程就直接放行（它本来就是我们自己写进去的真 id，不是模型现编的），只有既不在
  // state、也不在窗口里的 id 才算编造。
  for (const sid of patch.resolveThreadSourceIds ?? []) {
    if (!hasThreadSource(state, sid) && !refValidator(sid)) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.resolvedThreadSourceIds += 1;
    resolveThreads(state, route(sid).bucket, sid);
  }
  // 纠正项两个 ref 都要真：sourceMessageId 是「纠正发生在哪」（必在本次挤出段里，直接过
  // 窗口校验），supersededRef 是「纠正了谁」——后者不能一律走窗口校验（A3-e）：
  //  · 非 message 类 ref（book:xxx / chapter:… ）经 extractMessageId 原样返回，拿去跟
  //    消息 id 集合比对必然失配，纠正一条书里的错误说法永远记不下来；
  //  · 被纠正的对象往往是很早以前说过的话，早滑出 60 条窗口，同样恒被错杀。
  // 故只在「ref 是 message 类且不在既有 state 引用集里」时才做窗口校验——那才是真正的
  // 「模型现编了一个消息 id」。
  const stateRefs = collectStateRefs(state);
  for (const c of patch.addCorrections ?? []) {
    const needsWindowCheck = isMessageKindRef(c.supersededRef)
      && !stateRefs.has(refKey(c.supersededRef));
    if (!refValidator(c.sourceMessageId) || (needsWindowCheck && !refValidator(c.supersededRef))) {
      rejectedByRef += 1;
      continue;
    }
    fieldCounts.corrections += 1;
    state.corrections.push(c);
  }
  const trimmed = trimState(state);
  const summary: RollingSummary = {
    conversationId,
    version: (prev?.version ?? 0) + 1,
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion,
    // 'current' 只是「这一版本身是完整应用出来的」的默认值；本轮是否真的追平了全部待覆盖
    // 历史，只有维护侧（maintenance.ts）知道——有余料时它会把落库状态改回 stale（A3-e）。
    status: 'current',
    coveredThroughMessageId,
    sourceHash,
    state: trimmed.state,
  };
  return {
    summary,
    rejectedReferents,
    stats: {
      fieldCounts, rejectedByShape, rejectedScopes, rejectedByRef,
      droppedByLimit: trimmed.droppedByLimit,
    },
  };
}

/** ref 归一到「用来比对的键」：message 类取裸 id，其余（book:/chapter:/裸串）原样 */
function refKey(ref: string): string {
  const parsed = parseRef(ref);
  return parsed?.kind === 'message' ? parsed.id : ref;
}

/**
 * ref 是否「本应指向一条消息」：裸串（模型按提示词直接输出 messageId 的老约定）与
 * `message:<id>` 都算；`book:xxx` 这类明确的非消息 ref 不算——拿它去比对消息 id 集合
 * 是范畴错误，不是「编造」。
 */
function isMessageKindRef(ref: string): boolean {
  const parsed = parseRef(ref);
  return parsed === null || parsed.kind === 'message';
}

/**
 * 既有 state 里出现过的全部 ref（归一后）。用途：判定模型给的 ref 是不是「我们自己写进
 * 摘要的真 id」——是的话不必再过窗口校验（窗口只有最近 60 条，早期真 id 一律不在里面）。
 */
function collectStateRefs(state: RollingSummaryState): Set<string> {
  const refs = new Set<string>();
  const add = (ref: string | undefined) => { if (ref) refs.add(refKey(ref)); };
  for (const x of state.constraints) add(x.sourceMessageId);
  for (const x of state.corrections) {
    add(x.sourceMessageId);
    add(x.supersededRef);
  }
  // 全局桶与各 scope 桶同名字段口径一致，一起扫：问的是「这个 ref 我们自己写过没有」，
  // 与它属于哪个桶无关，漏扫桶等于把桶里那些真 id 当成模型编的（§4.2）。
  for (const bucket of allBuckets(state)) {
    add(bucket.activeGoal?.sourceMessageId);
    for (const x of bucket.userProvidedContext) add(x.sourceMessageId);
    for (const x of bucket.decisions) {
      add(x.sourceMessageId);
      for (const r of x.relatedRefs) add(r);
    }
    for (const x of bucket.referents) {
      add(x.targetRef);
      add(x.lastMentionMessageId);
    }
    for (const x of bucket.priorAnswers) add(x.messageRef);
    for (const x of bucket.openThreads) add(x.sourceMessageId);
  }
  return refs;
}

/**
 * referent.targetRef 落库形态归一化：约定恒为已知 ref 前缀形态（message:<id> / book:<id> / …）。
 * 模型可能按 summarizer 提示词直接输出裸 messageId，也可能输出已带前缀的 ref——
 * 已能被 parseRef 识别的（任意 kind）原样保留；否则视为「裸 messageId」，补 message: 前缀。
 * 只在 refValidator 通过后调用，故此时 ref 已确认真实存在，归一化不改变其指向。
 */
function normalizeTargetRef(ref: string): string {
  return parseRef(ref) ? ref : messageRef(ref);
}
