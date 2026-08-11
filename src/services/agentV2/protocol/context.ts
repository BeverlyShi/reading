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

import type {
  AgentSchemaVersion,
  AnswerRequirement,
  ProbeContextFocus,
  SourceConstraint,
} from './shared';

/** 滚动摘要自身的 schema 版本（独立于协议 AGENT_V2_SCHEMA_VERSION，随摘要结构演进） */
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
export type { RefLabel, RefPreview, ProbeContextFocus } from './shared';

// ───────────────────────── 滚动摘要（需求 §3）─────────────────────────

export type RollingSummaryStatus = 'current' | 'stale' | 'rebuilding' | 'failed';

/**
 * 摘要记忆的可信来源与校验状态。字段均可选以兼容旧 JSON；缺失时必须按
 * provenance='model_summary'、validation='unvalidated' 安全降级，绝不能乐观补成可信。
 */
export type SummaryMemoryProvenance = 'explicit_user' | 'assistant_message' | 'model_summary';
export type SummaryMemoryValidation = 'validated' | 'unvalidated';

export interface SummaryConstraint {
  type: 'source' | 'scope' | 'time' | 'format' | 'language' | 'depth';
  value: string;
  scope: 'turn' | 'conversation';
  sourceMessageId: string;
  status: 'active' | 'superseded';
  provenance?: SummaryMemoryProvenance;
  validation?: SummaryMemoryValidation;
}

export interface SummaryDecision {
  text: string;
  sourceMessageId: string;
  relatedRefs: string[];
}

/** 指代索引项：派生数据，非权威。targetRef/lastMentionMessageId 必须真实存在，否则整份摘要标 stale */
export interface SummaryReferent {
  expression: string;
  targetRef: string;
  label: string;
  lastMentionMessageId: string;
}

export interface SummaryPriorAnswer {
  messageRef: string;
  summary: string;
  evidenceIds: string[];
  limitations: string[];
  provenance?: SummaryMemoryProvenance;
  validation?: SummaryMemoryValidation;
  /** 仅可信代码写入；旧摘要缺省时不可参与 exact-duplicate 复用。 */
  taskIdentityKey?: string;
  sourceTaskId?: string;
  outputRef?: string;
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
}

export interface SummaryCorrection {
  sourceMessageId: string;
  supersededRef: string;
  correction: string;
}

export interface RollingSummaryState {
  /** 持久化兼容名；Probe payload 中只能投影为 historicalGoal，绝不是当前任务目标。 */
  activeGoal?: { text: string; sourceMessageId: string };
  userProvidedContext: Array<{ text: string; sourceMessageId: string }>;
  constraints: SummaryConstraint[];
  decisions: SummaryDecision[];
  referents: SummaryReferent[];
  priorAnswers: SummaryPriorAnswer[];
  openThreads: SummaryOpenThread[];
  corrections: SummaryCorrection[];
  pendingDecisionRef?: string;
}

/**
 * 滚动摘要 = 可重建的「对话状态索引」，只服务探测环。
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
  setPendingDecisionRef?: string | null;
}

// ───────────────────────── 探测上下文（需求 §4）─────────────────────────

/**
 * 解除 clarify / restricted 时回传给模型的决议。
 * 必须携带 selectedOption（含 label 与 targetRefs）——只给 optionId 时模型无从还原
 * 用户选的是哪个候选，既拼不出合法 ScopeTarget（label 必填），也会陷入重复澄清。
 */
export interface ProbeContextDecision {
  originalQuestion: string;
  /** 用户自由文本（可能为空）；与 selectedOption 至少其一有值 */
  freeText?: string;
  selectedOption?: {
    id: string;
    label: string;
    targetRefs?: string[];
  };
}

export interface ProbeContextTask {
  userMessage: string;
  activeConstraints?: AnswerRequirement[];
  /** 冻结任务的检索约束（book_only / web_required / no_retrieval），模型据此决定分流 */
  sourceConstraint?: SourceConstraint;
  /**
   * BEV-361：从滚动摘要派生的「有效会话级来源约束」。与上面 per-task 的 sourceConstraint
   * 分开：优先级为「本轮明确要求 > 有效会话级 > none」，合并由 probe/normalize 执行。
   */
  sessionSourceConstraint?: SourceConstraint;
  /** BEV-361：用户在 restricted 卡片上「允许本次检索」。仅对本任务有效，不改全局设置 */
  retrievalGrant?: 'allow_once';
  pendingDecision?: ProbeContextDecision;
}

// [BEV-361 停用] ProbeContextFocus 上移到 protocol/shared.ts（同 RefLabel/RefPreview，
// 原因见上）。此处已在文件顶部 re-export。原文已归档至 BEV-361 评论区（BEV-366 清理）。

export interface ProbeContextMemory {
  recentTurns: ConversationTurn[];
  rollingSummary?: RollingSummary;
  recalledTurns?: RecalledTurn[];
}

/** 探测阶段模型输入。由调用层（workflow actor）用纯 Builder 组装，ProbeService 直接消费 */
export interface ProbeContext {
  schemaVersion: AgentSchemaVersion;
  task: ProbeContextTask;
  focus: ProbeContextFocus;
  memory: ProbeContextMemory;
  /**
   * BEV-380：焦点里书目类 ref（bookRef 生成的 book:<id>）→ 正文语言，供可引用资源清单
   * 渲染时加语言标注（如「《The Window Has Closed》[英文]」），引导 search_books 的 query
   * 语言与书籍正文对齐。ProbeContext 每次探测都重新组装、不落库，故这里追加字段不触碰
   * 任何冻结契约的形状/前缀稳定性——与 AgentRequest.focus 用的 RefLabel 类型无关，
   * 键为 bookId 而非 ref，不会被 ScopeTarget/RefLabel 等落库协议字段透传出去。
   */
  bookLanguages?: Record<string, 'zh' | 'en'>;
}
