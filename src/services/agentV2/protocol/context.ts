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
import type { Evidence, ResearchBlockedReason } from './research';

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
  /** BEV-363：走的哪条检索路径。缺省兼容 BEV-362 写下的旧记录 */
  source?: ResearchSource;
  /**
   * BEV-363：归一化后的 query 指纹（小写 + 折叠空白）。Supervisor 据此看出
   * 「同一方向已经搜过且没收获」，而不是换个措辞把同一次空搜再烧一遍预算。
   */
  queryFingerprint?: string;
}

export type ResearchQuestionStatus = 'pending' | 'in_progress' | 'resolved' | 'blocked';

export interface ResearchQuestionState {
  questionId: string;
  status: ResearchQuestionStatus;
  attemptHistory: ResearchAttempt[];
  evidenceIds: string[];
  /** BEV-363：Supervisor 对本问题的阶段结论，供 ResearchOutput.findings 汇总 */
  findingSummary?: string;
  /** BEV-363：仍缺什么。问题最终未 resolved 时进 coverage.gaps */
  remainingGap?: string;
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

/**
 * Supervisor 增量：共享基础 + 计划/状态/本批结果/相关证据/尝试史/剩余预算，每轮重建。
 *
 * [BEV-363] BEV-362 定的是单问题形状（currentQuestionId）。改批次形状的原因：
 * Supervisor 要决定的 complete / blocked / needs_clarification 是整轮研究的出口，
 * 单问题视野下根本判不了；而一批本就可能同时覆盖 Ready Set 里的多个问题，
 * 逐问题各调一次模型只是把同一份判断拆开重复付费。
 */
export interface SupervisorContext {
  schemaVersion: AgentSchemaVersion;
  base: ResearchBaseContext;
  plan: ResearchPlan;
  researchState: ResearchState;
  /** 本批覆盖的问题 */
  currentQuestionIds: string[];
  /** 本批检索的执行结果。模型只看到 snippet 与 resultRef，看不到整段原文 */
  batch: SearchActionOutcome[];
  relevantEvidence: Evidence[];
  attemptHistory: ResearchAttempt[];
  remainingBudget: ResearchBudget;
}

// ── 研究计划 / 检索动作 / Supervisor 决策（BEV-362 留最小 shape，BEV-363 定形）──

/** 检索路径。研究环只有这两条腿：书内语义检索 与 联网检索 */
export type ResearchSource = 'book' | 'web';

/**
 * 检索动作 —— 模型唯一能发出的「动作」。
 * 刻意不提供「读原文」动作：引文与 CFI 一律由代码从命中结果直接取（BEV-363 决策一），
 * 模型既不写引文也不给定位，从根上断掉「看起来像原文的编造」。
 */
export interface SearchAction {
  actionId: string;
  questionId: string;
  source: ResearchSource;
  query: string;
  /** 书内检索的限定范围；留空表示在 resolvedScope 全集内搜。必须是真实资源 ref */
  targetRefs?: string[];
  /** 仅 web：时效窗口 */
  freshness?: 'day' | 'week' | 'month' | 'year';
}

export interface ResearchPlanQuestion {
  questionId: string;
  question: string;
  /** 依赖的前序问题；空数组即 Ready Set 成员，可立即开搜 */
  dependsOn: string[];
  targetRefs: string[];
  requiredSources: ResearchSource[];
  rationale?: string;
}

export interface ResearchPlan {
  schemaVersion: AgentSchemaVersion;
  researchSessionId: string;
  /** single = 一个问题直接搜；decomposed = 拆成有依赖关系的子问题 */
  planType: 'single' | 'decomposed';
  /** 为什么这么拆（或为什么不拆），供追溯与评测，不参与控制流 */
  reasonCodes: string[];
  questions: ResearchPlanQuestion[];
  /** 首批要执行的动作，只能落在 Ready Set 上 */
  initialActions: SearchAction[];
}

/**
 * 计划增量 —— 只允许追加问题。
 * 不给「改写/删除既有问题」的口子：已产生证据的问题被就地改写后，
 * 证据与问题的对应关系会静默失真，而重新提一个问题的代价本来就很低。
 */
export interface ResearchPlanPatch {
  addQuestions: ResearchPlanQuestion[];
}

// ── 归一化检索结果：工具层产出，代码持有原文，模型只见摘要与 resultRef ──

export interface NormalizedBookResult {
  bookRef: string;
  bookTitle: string;
  chapterTitle?: string;
  chunkId: string;
  /** 整段 chunk 原文，将原样成为 BookEvidence.quote（BEV-363 决策二） */
  text: string;
  cfiStart?: string;
  cfiEnd?: string;
}

export interface NormalizedWebResult {
  url: string;
  publisher?: string;
  publishedAt?: string;
  excerpt?: string;
}

export interface NormalizedSearchResult {
  /** 稳定可复算的结果标识；Supervisor 登记证据时只能引用它 */
  resultRef: string;
  actionId: string;
  questionId: string;
  source: ResearchSource;
  title: string;
  snippet: string;
  /**
   * 能否作为证据登记。BookEvidence.locator.cfiStart 是必填项，而 ParagraphChunk.cfiStart
   * 允许为 null——这类命中标 false，仍进 Supervisor 视野供判断，但不得进 Evidence Ledger，
   * 否则要到写库时才被 assertResearchPhaseResult 拦下。
   */
  citable: boolean;
  book?: NormalizedBookResult;
  web?: NormalizedWebResult;
}

/**
 * 每轮督导结束时的计量（BEV-363 / BEV-365）。
 * 单独成型而不是塞进 research_progress 的文本里：进度文案是给用户看的，
 * 而这些数字要进看板做趋势，拼成字符串等于让下游再解析一次自己的日志。
 */
export interface ResearchRoundMetrics {
  round: number;
  planType: 'single' | 'decomposed';
  questionCount: number;
  actionCount: number;
  failedActions: number;
  emptyActions: number;
  resultCount: number;
  newEvidenceCount: number;
  decision: 'continue' | 'complete' | 'blocked' | 'needs_clarification';
  remainingSearchCalls: number;
  elapsedMs: number;
}

export type SearchActionStatus = 'ok' | 'empty' | 'failed';

/** 一条检索动作的执行结果。有没有用是 Supervisor 的判断，这里只记「失败/空/有命中」 */
export interface SearchActionOutcome {
  action: SearchAction;
  status: SearchActionStatus;
  /** status='failed' 时的原因，进 attemptHistory 供追溯 */
  error?: string;
  results: NormalizedSearchResult[];
}

// ── Supervisor 决策 ──

export interface ResearchQuestionEvaluation {
  questionId: string;
  /** 只写 ResearchState 认识的三个可推进态；pending 由代码初始化，模型不该回退 */
  status: Extract<ResearchQuestionStatus, 'in_progress' | 'resolved' | 'blocked'>;
  outcome: ResearchAttemptOutcome;
  findingSummary?: string;
  remainingGap?: string;
}

/** 证据登记意图：模型只给「引用哪条结果 + 支持什么论断」，实体由代码生成 */
export interface EvidenceRegistration {
  questionId: string;
  resultRef: string;
  claim: string;
  relation: 'supports' | 'contradicts';
}

/**
 * Supervisor 每批一次的决策。
 * blockedReason 只开放模型真能判断的两种；budget_exhausted / tool_unavailable /
 * research_failed 由代码判定，不交给模型自述。
 */
export interface ResearchSupervisorDecision {
  schemaVersion: AgentSchemaVersion;
  kind: 'continue' | 'complete' | 'blocked' | 'needs_clarification';
  questionEvaluations: ResearchQuestionEvaluation[];
  evidenceRegistrations: EvidenceRegistration[];
  nextActions: SearchAction[];
  planPatch?: ResearchPlanPatch;
  blockedReason?: Extract<
    ResearchBlockedReason,
    'source_unavailable' | 'required_material_missing'
  >;
  /** kind='blocked' 的说明；kind='needs_clarification' 时是要问用户的问题 */
  message?: string;
}
