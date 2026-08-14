/**
 * protocol/context.ts — Agent V2 上下文层协议：会话记忆 / 滚动摘要 / 探测上下文（BEV-362）
 *
 * 定位：本文件只定义「上下文与持久化基础」用到的类型，不含任何模型调用逻辑
 * （探测/研究/作答的推理归 BEV-361 / BEV-363）。原则见 Linear BEV-362：
 *  - 完整保存 ≠ 全量注入；原始数据与模型派生数据分开。
 *  - 阶段上下文按需组装，不长期保存完整 Prompt。
 *  - 会话用独立 conversationId；每次研究用独立 researchSessionId。
 *
 * 与既有协议的关系：
 *  - 研究段（计划/动作/过程态/督导决策）在 researchProcess.ts，BEV-363 从本文件拆出。
 *  - RollingSummary.referents 内嵌于此（本阶段不单独建指代索引表）。
 */

/**
 * 滚动摘要自身的 schema 版本（独立于协议 AGENT_V2_SCHEMA_VERSION，随摘要结构演进）。
 *
 * 加 scope（§4.2）刻意**不 bump**：bump 会让存量摘要全部被读成 stale，等于一次集体失忆，
 * 正好违反「错只许朝啰嗦倒，不许朝遗忘倒」。scope 是纯可选字段，旧 state 少这一位时
 * 就是「会话全局桶、每轮必注入」——向后兼容且零遗忘，不需要版本位来区分。
 */
export const SUMMARY_SCHEMA_VERSION = 1 as const;

// ───────────────────────── 会话记忆原语 ─────────────────────────

export interface ConversationTurn {
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /**
   * 发问时的浏览环境串（`topic:主题名` / `book:书名` / `shelf`，见 conversationEnv.ts）。
   * 迁移 v69 之前的旧消息没有留痕，缺省即「不知道当时在哪」。
   */
  env?: string;
}

/** 远距离指代召回：仅在需要时生成，最多 2~3 条，携带真实 message ref */
export interface RecalledTurn {
  ref: string;
  role: 'user' | 'assistant';
  excerpt: string;
}

// [BEV-361 停用] RefLabel / RefPreview 上移到 protocol/shared.ts —— AgentRequest 需要引用
// 焦点类型（发送时冻结），而 context.ts 已 import shared.ts，不上移就得写类型循环 import。
// 此处改为 re-export，既有 import 路径不变。原文已归档至 BEV-361 评论区（BEV-366 清理）。
export type { AgentFocus, RefLabel, RefPreview } from './shared';

// ───────────────────────── 滚动摘要（需求 §3）─────────────────────────

export type RollingSummaryStatus = 'current' | 'stale' | 'rebuilding' | 'failed';

/**
 * 摘要记忆的可信来源与校验状态。字段均可选以兼容旧 JSON；缺失时必须按
 * provenance='model_summary'、validation='unvalidated' 安全降级，绝不能乐观补成可信。
 */
export type SummaryMemoryProvenance = 'explicit_user' | 'assistant_message' | 'model_summary';
export type SummaryMemoryValidation = 'validated' | 'unvalidated';

/**
 * 摘要条目的归属范围（上下文架构方案 §4.2）：注入时按本轮 taskScope 投影，
 * 不再靠展示名猜「这条记忆跟现在聊的是不是一回事」。
 *
 * 两个 id 都打，召回时**任一命中即注入**：书被移到别的主题后 topicId 那一侧失配，
 * bookId 仍能把它捞回来。
 *
 * **它是可选项，不是必填项**（兜底规则一）：摘要更新器拿不准归属的条目一律留空，
 * 留空即「会话全局桶」，每轮必注入。打错标签的代价不对称——多注入一条无关摘要最多啰嗦，
 * 少注入一条相关摘要是用户察觉不到的静默失忆。
 */
export interface MemoryScope {
  /** ⚠️ 与 TaskScope.topicIds 同一个 id 空间：研究主题（projects.id），不是书架分类标签 topics.id */
  topicIds: string[];
  bookIds: string[];
}

/** scope 是否「什么都没指向」——两侧都空的标签等于没打标签，一律走全局桶 */
export function isEmptyScope(scope: MemoryScope | undefined): boolean {
  return !scope || (scope.topicIds.length === 0 && scope.bookIds.length === 0);
}

/**
 * 桶的归并键：两侧 id 各自排序后拼串（`t:A,B|b:x,y`）。写入侧靠它找桶、投影侧靠它排查，
 * 全仓只有这一份实现——两份各自演进的键会让同一个范围写进两个桶，那正是分桶要解决的问题。
 *
 * 注意 key 相等是**严格相等**：显式问 A+B 时 key 是 `t:A,B|b:`，与只讨论 A 的 `t:A|b:`
 * 不是同一个桶。这是对的——在 A+B 语境下定的目标不该覆盖只讨论 A 时定的目标；召回时靠
 * 「桶的 scope 与本轮 taskScope 求交」把它捞回来，不靠 key 相等。
 */
export function scopeKey(scope: MemoryScope): string {
  const topics = [...scope.topicIds].sort().join(',');
  const books = [...scope.bookIds].sort().join(',');
  return `t:${topics}|b:${books}`;
}

/** 历史目标条目：会话全局桶与各 scope 桶共用同一形状 */
export interface SummaryGoal {
  text: string;
  sourceMessageId: string;
  /** 归属范围（可选，缺省即全局桶，见 MemoryScope）；在桶里时与桶的 scope 一致 */
  scope?: MemoryScope;
}

/** 用户在对话里补充的背景事实。scope 语义见 MemoryScope（可选，缺省即全局桶） */
export interface SummaryUserContext {
  text: string;
  sourceMessageId: string;
  scope?: MemoryScope;
}

export interface SummaryConstraint {
  type: 'source' | 'scope' | 'time' | 'format' | 'language' | 'depth';
  value: string;
  /** 约束的**生效范围**（一轮 / 整个会话），与下面表示资料归属的 scope 字段无关 */
  scope: 'turn' | 'conversation';
  sourceMessageId: string;
  status: 'active' | 'superseded';
  provenance?: SummaryMemoryProvenance;
  validation?: SummaryMemoryValidation;
  /**
   * 资料归属范围（可选，缺省即全局桶，见 MemoryScope）。
   * 别的条目类型上这个字段都叫 `scope`，只有这里叫 `memoryScope`——上面那个表示生效范围的
   * `scope` 是既有持久化字段，改名会让存量摘要读不出来，让位的只能是新来的这个。
   */
  memoryScope?: MemoryScope;
}

export interface SummaryDecision {
  text: string;
  sourceMessageId: string;
  relatedRefs: string[];
  /** 归属范围（可选，缺省即全局桶，见 MemoryScope） */
  scope?: MemoryScope;
}

/** 指代索引项：派生数据，非权威。targetRef/lastMentionMessageId 必须真实存在，否则整份摘要标 stale */
export interface SummaryReferent {
  expression: string;
  targetRef: string;
  label: string;
  lastMentionMessageId: string;
  /** 归属范围（可选，缺省即全局桶，见 MemoryScope） */
  scope?: MemoryScope;
}

export interface SummaryPriorAnswer {
  messageRef: string;
  /**
   * 当时问的原问题（可信写入侧从 resolvedQuestion 取，与 taskIdentityKey 同源）。可选：
   * 存量摘要没有这个字段，而 schemaVersion 一动整份摘要就判不可用（见 conversationMemory），
   * 记忆宁可缺一个字段也不能整份丢。
   */
  question?: string;
  summary: string;
  evidenceIds: string[];
  limitations: string[];
  provenance?: SummaryMemoryProvenance;
  validation?: SummaryMemoryValidation;
  /** 仅可信代码写入；旧摘要缺省时不可参与 exact-duplicate 复用。 */
  taskIdentityKey?: string;
  sourceTaskId?: string;
  outputRef?: string;
  /** 归属范围（可选，缺省即全局桶，见 MemoryScope） */
  scope?: MemoryScope;
}

/** 只有经可信代码确认的用户显式会话约束才能跨任务生效。旧行缺字段时恒为 false。 */
export function isValidatedExplicitConversationConstraint(constraint: SummaryConstraint): boolean {
  return constraint.scope === 'conversation'
    && constraint.status === 'active'
    && constraint.provenance === 'explicit_user'
    && constraint.validation === 'validated';
}

/** 旧回答只有经过校验才可作为可信历史结论注入/优先保留。旧行缺字段时恒为 false。 */
export function isValidatedPriorAnswer(answer: SummaryPriorAnswer): boolean {
  return answer.provenance === 'assistant_message'
    && answer.validation === 'validated';
}

export interface SummaryOpenThread {
  text: string;
  sourceMessageId: string;
  status: 'open' | 'resolved' | 'abandoned';
  /** 归属范围（可选，缺省即全局桶，见 MemoryScope） */
  scope?: MemoryScope;
}

export interface SummaryCorrection {
  sourceMessageId: string;
  supersededRef: string;
  correction: string;
}

/**
 * 一个范围下的独立记忆桶（方案 §4.2）。桶内各字段的更新互不影响别的桶——这是分桶与
 * 「逐条贴 scope」的本质区别：**标签只管读，桶才管写**。
 *
 * 逐条贴标签解决的是「这条要不要注入」，解决不了「写入和裁剪时互不覆盖」：activeGoal 是
 * 标量，主题 C 定了目标就把主题 A 的目标原地覆盖掉了，事后再精确的投影也救不回一个已经
 * 不存在的值；referents 按 expression upsert，A 和 B 各自的「第二点」后者盖前者；共享
 * token 预算下聊得久的主题会把别的主题整个挤出去。桶把这三件事各自关进自己的范围里。
 *
 * 桶内条目仍然带着自己的 scope 章（与桶的 scope 同值）：投影记账与线上排查都要看它，
 * 而且条目从桶里被读出来合并进 digest 之后，那一份 scope 就是它唯一的出身证明。
 */
export interface ScopedSessionMemory {
  scope: MemoryScope;
  activeGoal?: SummaryGoal;
  userProvidedContext: SummaryUserContext[];
  decisions: SummaryDecision[];
  referents: SummaryReferent[];
  priorAnswers: SummaryPriorAnswer[];
  openThreads: SummaryOpenThread[];
}

/**
 * 滚动摘要的状态。
 *
 * **扁平数组 = 会话全局桶**，装着全部存量记忆与所有「拿不准归属」的新记忆；
 * `scopedMemories` 是按范围分开的桶，只装拿到了非空 scope 的新记忆。
 *
 * 两者并存不是过渡态，是长期形态：存量数据永不迁移、永不搬家（搬家需要为每条历史记忆
 * 重新判定归属，判错就是静默失忆），而「不确定归属的记忆本就该进全局桶每轮必注入」。
 * 因此这里没有「等分桶铺开了就把扁平数组删掉」的路线图——它是全局桶的物理形态。
 *
 * constraints / corrections **只在全局桶**：约束与纠正是会话级的（「以后都用中文回答」
 * 不属于某个主题，「刚才那句说错了」跟着被纠正的对象走而不是跟着资料走），分桶只会让它们
 * 在别的主题下失效。
 */
export interface RollingSummaryState {
  /** 持久化兼容名；注入 agent 时投影为 historicalGoal，绝不是当前任务目标。 */
  activeGoal?: SummaryGoal;
  userProvidedContext: SummaryUserContext[];
  constraints: SummaryConstraint[];
  decisions: SummaryDecision[];
  referents: SummaryReferent[];
  priorAnswers: SummaryPriorAnswer[];
  openThreads: SummaryOpenThread[];
  corrections: SummaryCorrection[];
  /** 按范围分开的记忆桶；旧摘要没有这一位完全合法（缺省即「只有全局桶」） */
  scopedMemories?: ScopedSessionMemory[];
}

/**
 * 滚动摘要 = 可重建的「对话状态索引」，服务 agent 的跨轮记忆。
 * schemaVersion 为摘要自身结构版本（= SUMMARY_SCHEMA_VERSION），随结构演进而 bump。
 */
export interface RollingSummary {
  conversationId: string;
  version: number;
  schemaVersion: number;
  summarizerVersion: string;
  status: RollingSummaryStatus;
  coveredThroughMessageId: string;
  /**
   * 链式血统打点（FNV-1a：上一版 sourceHash + 本次挤出段），不是失效检测指纹——
   * 摘要覆盖范围只增不减，早期原文迟早滑出加载窗口，任何「重算全量 hash 再比对」的
   * 判据在长会话上必然误判。失效的唯一通道是 status='stale'（写侧编辑消息 / schema 降级）。
   */
  sourceHash: string;
  state: RollingSummaryState;
}

/**
 * SummaryPatch — 摘要模型（deepseek flash, json）唯一输出物，严格 Schema。
 * 模型不得生成资源 ID；版本/去重/引用校验/覆盖关系/原子写全由代码负责（见 summary/）。
 */
export interface SummaryPatch {
  summarizerVersion: string;
  coveredThroughMessageId: string;
  setActiveGoal?: { text: string; sourceMessageId: string } | null;
  addUserProvidedContext?: Array<{ text: string; sourceMessageId: string }>;
  addConstraints?: SummaryConstraint[];
  /** 需被标记为 superseded 的既有约束，按 sourceMessageId 匹配 */
  supersedeConstraintSourceIds?: string[];
  addDecisions?: SummaryDecision[];
  upsertReferents?: SummaryReferent[];
  addPriorAnswers?: SummaryPriorAnswer[];
  upsertOpenThreads?: SummaryOpenThread[];
  /**
   * A3-c：按 sourceMessageId 把未决线程置为 resolved。
   *
   * 与 upsertOpenThreads 并存而非取代它：新增线程仍走 upsert，这里只解决「关闭」这件事
   * ——旧路子要求模型逐字复现当初那句 text 才能匹配上，实际上关不掉。SummaryPatch 是
   * 模型的瞬时产物、不落库，state 结构未变，故不 bump SUMMARY_SCHEMA_VERSION。
   */
  resolveThreadSourceIds?: string[];
  addCorrections?: SummaryCorrection[];
}
