/**
 * protocol/researchProcess.ts — Agent V2 研究「过程态」协议（BEV-362 起形，BEV-363 定形）
 *
 * 与 research.ts 的分工：那里是研究的**冻结产出**（ResearchOutput，交给作答环的
 * 出口形状）；这里是研究**跑的过程中**才存在的东西——计划、检索动作、
 * 归一结果、过程态、督导决策、每轮计量。过程细节不上浮到状态机（BEV-367 边界）。
 *
 * [BEV-363] 从 context.ts 拆出。原文件把「会话记忆 + 滚动摘要 + 探测上下文 + 整个研究段」
 * 摞在一起越过了 400 行/文件的惯例（见 probeAttempts.ts 头注释）。拆分只是搬运，
 * 一个类型都没改；两边都从 protocol/index.ts 桶导出，import 点不受影响。
 */

import type { AgentSchemaVersion } from './shared';
import type { ResearchBlockedReason } from './research';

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
}

// [BEV-375 停用] ResearchBaseContext / PlannerContext / SupervisorContext 是 Planner/Supervisor
// 终态上下文的运行时中间形状，只供已下线的 research/plannerService.ts、supervisorService.ts、
// context/researchContext.ts 消费，不落库、不是"读旧数据所需"的协议形状，故随 v1 固定阶段链
// 一并删除。ResourceDescriptor/ResearchBudget（上方两个类型）仍被 v2 toolExecutor 等实打实
// 使用，保留。

// ── 研究计划 / 检索动作 / Supervisor 决策（BEV-362 留最小 shape，BEV-363 定形）──

/** 检索路径。研究环只有这两条腿：书内语义检索 与 联网检索 */
export type ResearchSource = 'book' | 'web';

export type SourceCoverage = 'unread' | 'partial' | 'complete';
export interface SourceCoverageState {
  sourceRef: string;
  coverage: SourceCoverage;
  /**
   * skeleton_first_paragraph（P0-1）：coverage 骨架逐章条目——snippet 只是章节标题，正文只有
   * 首段全文，与 structural_sample（resultsFromRead 产出的真实章节正文截断读取）语义不同，
   * 不能共用一个 reason：systemForcedSubmit 按这个字面量区分「结构占位样本」与「真实正文
   * 命中但覆盖不全」，前者不得进代提交草稿，后者可以。
   */
  reason: 'full_text_loaded' | 'chapter_fully_read' | 'structural_sample'
    | 'skeleton_first_paragraph' | 'semantic_hits';
  contentVersion?: string;
}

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
  /** 仅 web：结果领域，透传给支持该参数的供应商（Tavily） */
  topic?: 'general' | 'news' | 'finance';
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
  /**
   * 阶段 5（§3.7）：这条命中所属的 coverage 遍历单元——恒是 `chapter:<bookId>:<spine href>`
   * （protocol/refs.ts chapterRef），与 resolvedScope 的章节 ref、目录解析出的成员章节
   * **同一把钥匙**。事实来源是章节结构本身（语义检索命中的 chapter_chunks.chapter_href、
   * coverage bootstrap 的目录章节 href），不是人类可读的 chapterTitle。
   *
   * 缺省的两种情形：web 命中（没有章节概念）、以及章节 href 未随命中带出的旧链路/桩数据。
   * 缺省即「该候选不归属任何遍历单元」，Coverage Policy 按未覆盖处理，不猜。
   */
  coverageUnitRef?: string;
  chunkId: string;
  /** 整段 chunk 原文，将原样成为 BookEvidence.quote（BEV-363 决策二） */
  text: string;
  cfiStart?: string;
  cfiEnd?: string;
  /**
   * P0-3B（BEV-368 §8.4）：paragraph_chunks.context_text（Contextual Retrieval 注释），
   * 供模型判断"为什么命中"，non-citable——不得作为 citationQuote 或事实主张来源，
   * 已在 toResult() 截断到 NOTE_MAX_CHARS_PER_CANDIDATE。检索命中缺注释（存量未标注/web）
   * 时缺省。
   */
  contextNote?: string;
  /**
   * 候选来历（RAG 可引用邻接扩展）：`search_anchor` 是检索直接命中的锚点，
   * `structural_neighbor` 是锚点的同章前后块/同结构组兄弟块被晋升成的正式候选。
   *
   * 只用于交付层诊断与去重（deliveryContext 据此不给邻接候选再做二次邻接扩展），
   * **不改变引用资格**——citable 仍只看 cfiStart。老 raw_result 无此字段，缺省按锚点对待。
   */
  origin?: 'search_anchor' | 'structural_neighbor';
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
   * 工具摘录前的来源正文长度；缺省兼容旧 raw_result。只用于交付 trace
   * 区分「来源 → 摘录」和「摘录 → 模型交付」两层截断，不进模型可见结果。
   */
  snippetSourceChars?: number;
  /**
   * 能否作为证据登记。BookEvidence.locator.cfiStart 是必填项，而 ParagraphChunk.cfiStart
   * 允许为 null——这类命中标 false，仍进模型视野供判断，但不得被引用为出处
   * （引用晋升时按候选的 citable 资格拦下，见 research/citationPromotion.ts）。
   */
  citable: boolean;
  book?: NormalizedBookResult;
  web?: NormalizedWebResult;
  /** contextNote 被摘录前的来源长度；用途与 snippetSourceChars 相同。 */
  contextNoteSourceChars?: number;
  /**
   * BEV-377 短文档直读命中：整书全部 chunk 已一次性返回，非按相关性排序的检索结果。
   * 供 toolExecutor 判断"本次命中是否全部来自直读"，据此决定要不要提示模型
   * 「继续检索不会有新结果，直接提交答案」（见 research/toolExecutor.ts）。
   */
  directRead?: boolean;
  /** 按来源记录；旧 raw result 缺省时按 unread 兼容。 */
  sourceCoverage?: SourceCoverageState;
  /** coverage bootstrap 的 TOC / 精确范围说明，只进模型上下文，不作为可引用证据。 */
  coverageContext?: string;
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
