/**
 * protocol/context.ts — Agent V2 上下文层协议（BEV-362）
 *
 * 定位：本文件只定义「上下文与持久化基础」用到的类型，不含任何模型调用逻辑
 * （探测/研究/作答的推理归 BEV-361 / BEV-363）。原则见 Linear BEV-362：
 *  - 完整保存 ≠ 全量注入；原始数据与模型派生数据分开。
 *  - 阶段上下文按需组装，不长期保存完整 Prompt。
 *  - 会话用独立 conversationId；每次研究用独立 researchSessionId。
 *
 * 与既有协议的关系：
 *  - ResearchOutput（research.ts）是研究「冻结产出」；本文件的 ResearchState 是研究「过程态」。
 *  - RollingSummary.referents 内嵌于此（本阶段不单独建指代索引表）。
 */

import type {
  AgentSchemaVersion,
  AnswerRequirement,
  ProbeContextFocus,
  ScopeTarget,
  SourceConstraint,
} from './shared';
import type { Evidence } from './research';

/** 滚动摘要自身的 schema 版本（独立于协议 AGENT_V2_SCHEMA_VERSION，随摘要结构演进） */
export const SUMMARY_SCHEMA_VERSION = 1 as const;

// ───────────────────────── 会话记忆原语 ─────────────────────────

export interface ConversationTurn {
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

/** 远距离指代召回：仅在需要时生成，最多 2~3 条，携带真实 message ref */
export interface RecalledTurn {
  ref: string;
  role: 'user' | 'assistant';
  excerpt: string;
}

// [BEV-361 停用] RefLabel / RefPreview 上移到 protocol/shared.ts —— AgentRequest 需要引用
// 焦点类型（发送时冻结），而 context.ts 已 import shared.ts，不上移就得写类型循环 import。
// 此处改为 re-export，既有 import 路径不变。
// export interface RefLabel {
//   ref: string;
//   label: string;
// }
//
// export interface RefPreview {
//   ref: string;
//   label: string;
//   preview: string;
// }
export type { RefLabel, RefPreview, ProbeContextFocus } from './shared';

// ───────────────────────── 滚动摘要（需求 §3）─────────────────────────

export type RollingSummaryStatus = 'current' | 'stale' | 'rebuilding' | 'failed';

export interface SummaryConstraint {
  type: 'source' | 'scope' | 'time' | 'format' | 'language' | 'depth';
  value: string;
  scope: 'turn' | 'conversation';
  sourceMessageId: string;
  status: 'active' | 'superseded';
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
// 原因见上）。此处已在文件顶部 re-export。
// export interface ProbeContextFocus {
//   selection?: RefPreview;
//   currentBook?: RefLabel;
//   currentChapter?: RefLabel;
//   currentTopic?: RefLabel;
//   mentionedResources?: RefLabel[];
// }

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
}

// ───────────────────────── 研究上下文（需求 §5）─────────────────────────

export type ResearchAttemptOutcome = 'useful' | 'empty' | 'irrelevant' | 'failed';

export interface ResearchAttempt {
  direction: string;
  outcome: ResearchAttemptOutcome;
}

export type ResearchQuestionStatus = 'pending' | 'in_progress' | 'resolved' | 'blocked';

export interface ResearchQuestionState {
  questionId: string;
  status: ResearchQuestionStatus;
  attemptHistory: ResearchAttempt[];
  evidenceIds: string[];
}

/** 研究「过程态」——ResearchState 是研究过程的唯一事实来源（区别于冻结产出 ResearchOutput） */
export interface ResearchState {
  schemaVersion: AgentSchemaVersion;
  researchSessionId: string;
  status: 'active' | 'complete' | 'blocked' | 'cancelled';
  questions: ResearchQuestionState[];
}

export interface ResourceDescriptor {
  ref: string;
  label: string;
  kind: 'book' | 'chapter' | 'web' | 'topic';
  availability: 'available' | 'unindexed' | 'unavailable';
  preview?: string;
}

export interface ResearchBudget {
  searchCalls: number;
  readCalls: number;
  timeMs: number;
}

/** 研究共享基础：任务边界 + 范围内资源 + 工具与预算。Planner 只收这个 */
export interface ResearchBaseContext {
  schemaVersion: AgentSchemaVersion;
  task: {
    resolvedQuestion: string;
    resolvedScope: ScopeTarget[];
    /**
     * scope 语义，不能只看 resolvedScope 是否为空：
     *  'none'     = 未限定范围（全域检索）
     *  'resolved' = 已限定；confidence='low' 表示是推测，研究环应在 limitations 中说明
     * 两者若都压成空数组，Planner 无法区分「全域搜」与「范围内无资源」。
     */
    scopeStatus: 'none' | 'resolved';
    scopeConfidence?: 'high' | 'low';
    sourceConstraint: SourceConstraint;
    answerRequirements: AnswerRequirement[];
  };
  resources: ResourceDescriptor[];
  tools: string[];
  budget: ResearchBudget;
}

export type PlannerContext = ResearchBaseContext;

/** Supervisor 增量：共享基础 + 计划/状态/当前问题证据/尝试史/剩余预算，每轮重建 */
export interface SupervisorContext {
  schemaVersion: AgentSchemaVersion;
  base: ResearchBaseContext;
  plan: ResearchPlan;
  researchState: ResearchState;
  currentQuestionId: string;
  relevantEvidence: Evidence[];
  attemptHistory: ResearchAttempt[];
  remainingBudget: ResearchBudget;
}

// ── 研究计划 / Supervisor 决策：本阶段先定最小 shape，推理逻辑归 BEV-363 ──

export interface ResearchPlanQuestion {
  questionId: string;
  question: string;
  dependsOn: string[];
}

export interface ResearchPlan {
  schemaVersion: AgentSchemaVersion;
  researchSessionId: string;
  questions: ResearchPlanQuestion[];
}

export type ResearchSupervisorDecision =
  | { schemaVersion: AgentSchemaVersion; kind: 'continue'; nextQuestionId: string }
  | { schemaVersion: AgentSchemaVersion; kind: 'complete' }
  | { schemaVersion: AgentSchemaVersion; kind: 'blocked'; reason: string };
