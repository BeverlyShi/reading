/**
 * protocol/researchProcess.ts — Agent V2 研究「过程态」协议（BEV-362 起形，BEV-363 定形）
 *
 * 与 research.ts 的分工：那里是研究的**冻结产出**（ResearchOutput / ResearchPhaseResult，
 * 交给作答环的唯一出口）；这里是研究**跑的过程中**才存在的东西——计划、检索动作、
 * 归一结果、过程态、督导决策、每轮计量。过程细节不上浮到状态机（BEV-367 边界）。
 *
 * [BEV-363] 从 context.ts 拆出。原文件把「会话记忆 + 滚动摘要 + 探测上下文 + 整个研究段」
 * 摞在一起越过了 400 行/文件的惯例（见 probeAttempts.ts 头注释）。拆分只是搬运，
 * 一个类型都没改；两边都从 protocol/index.ts 桶导出，import 点不受影响。
 */

import type { AgentSchemaVersion, AnswerRequirement, ScopeTarget, SourceConstraint } from './shared';
import type { Evidence, ResearchBlockedReason } from './research';

// ── 研究过程态：尝试史 / 每问题状态 / 会话过程态（需求 §5）──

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
  /**
   * BEV-366：书内检索的限定范围。进 actionDedup 的判重 key，区分「同一个 query 换一本书搜」——
   * 缺了它同 query 不同 targetRefs 会被误判为重复。缺省兼容旧记录。
   */
  targetRefs?: string[];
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
 * Supervisor 增量：共享基础 + 计划/过程态/本批结果/相关证据/剩余预算，每轮重建。
 * 各问题的尝试史在 researchState.questions[].attemptHistory 里，按问题归属，不再摊平。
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
  /**
   * [BEV-363] 这里曾有一个把本批问题尝试史摊平的 attemptHistory。改批次形状后它丢掉了
   * 问题归属（哪条尝试属于哪个问题），supervisorPayload 因此一直自行从
   * researchState.questions[] 逐问题取，字段写了没人读。已删。
   */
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
  /** BEV-366：本轮督导排出的下一批动作里，被 actionDedup 判为重复劳动丢弃的条数。空转被拦下的可观测信号。 */
  droppedRepeatActions: number;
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
