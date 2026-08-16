export const AGENT_V2_SCHEMA_VERSION = 1 as const;

export type AgentSchemaVersion = typeof AGENT_V2_SCHEMA_VERSION;
export type AgentPhase = 'research';
export type EvidenceGoal = 'coverage' | 'relevance';
/**
 * 延迟优化：单点题复杂度分级（begin_research 可选参数，coverage 任务忽略此参数——
 * evidenceGoal==='coverage' 的既有预算覆盖优先，见 research/loopGuard.ts effectiveLimits）。
 * single_point=单一概念定义/单一事实查询；multi_part=枚举/比较/综合/概览或拿不准。
 */
export type QuestionComplexity = 'single_point' | 'multi_part';
export type SourceConstraint =
  | { mode: 'none' }
  | { mode: 'book_only' }
  | { mode: 'web_required' }
  | { mode: 'no_retrieval' };

export interface ScopeTarget {
  type:
    | 'selected_text'
    | 'current_book'
    | 'chapter'
    | 'prior_turn'
    | 'named_book'
    | 'current_topic';
  ref: string;
  label: string;
}

export type ResolvedScope =
  | { status: 'none' }
  | { status: 'resolved'; confidence: 'high' | 'low'; targets: ScopeTarget[] }
  | { status: 'ambiguous'; candidates: ScopeTarget[] };

/**
 * 引用依据（BEV-378 P0 引用验真）：模型为正文里每个 [[cite:src_N]] 声明的「我依据的逐字原文」。
 *
 * 为什么必须由模型显式交出、而不是从答案正文反推：V2 的答案是中文，语料多为英文，拿答案句子
 * 去反查原文必然匹配不上；且晋升链此前的设计是「模型只提供 alias，不参与 Evidence 任何字段」
 * （research/citationPromotion.ts 头注释），没有这个字段就无从验起。
 *
 * quote 必须是**原文语言的逐字片段**（英文书就给英文原文），不是答案里的转述。校验见
 * research/quoteVerification.ts。
 */
export interface CitationQuote {
  /** src_N，必须与正文里出现过的别名一一对应 */
  alias: string;
  /** 该别名对应材料中的逐字原文片段（原语言，不翻译不改写） */
  quote: string;
}

export interface AnswerRequirement {
  /**
   * BEV-360：新增 structure（题面明确要求的比较维度/分项判断/框架/时间线）、
   * source（来源等级限制，如"只使用公司公告/招股书/财报"）、time（时间口径/截止时间）。
   * 此前该字段自 BEV-361 定义以来恒为空数组——probe 从不提取、下游从不核对，题面的
   * 结构性要求在 resolvedQuestion 的自然语言之外没有任何结构化承载（BEV-360 评测
   * Q14/Q15 失分根因之一）。
   */
  type: 'language' | 'format' | 'length' | 'depth' | 'structure' | 'source' | 'time';
  value: string;
}

// ── 焦点原语（BEV-361 从 protocol/context.ts 上移）──────────────────────────
// 上移原因：AgentRequest 要引用焦点类型，而 context.ts 已 import shared.ts；
// 不上移就得写类型循环 import。这三个类型无依赖，本就属于协议原语层。
// context.ts 保留同名 re-export，既有 import 路径不变。

export interface RefLabel {
  ref: string;
  label: string;
}

export interface RefPreview {
  ref: string;
  label: string;
  preview: string;
}

/**
 * 选区焦点。sourceBook 是选区发生时的真实来源书——选区冻结时 `readerOpen && openBookId`
 * 必然指向正确的书,这个信号不依赖、也不会随全局「当前书」状态漂移。
 */
export interface SelectionFocus extends RefPreview {
  sourceBook?: RefLabel;
}

/**
 * 发送时冻结的焦点。ref 一律经 protocol/refs.ts 构造。
 * selection.preview 存全量正文（作答层要用）；裁剪只发生在探测 payload 组装时。
 */
export interface AgentFocus {
  selection?: SelectionFocus;
  currentBook?: RefLabel;
  currentChapter?: RefLabel;
  currentTopic?: RefLabel;
  mentionedResources?: RefLabel[];
  /**
   * 主题工作台入口下用户此刻打开在读的书（scope.focusBookId 派生）。
   * 只作环境线索用（prompt 的「用户在哪」一句），**不进 resolvedScope**——工作台入口
   * 故意不把它冻结成 currentBook（见 appEntry.focusFor 的注释），检索范围由模型按问题判断。
   */
  openBook?: RefLabel;
}

/**
 * 点击「提炼到画布」时冻结的提炼载荷（大纲 2.0 · PRD 13.3 点击入口）。
 *
 * 点击行为本身就是明确意图，不必再调模型判断「用户是不是想提炼」，所以目标主题与消息范围
 * 在任务创建那一刻就定死，随 request JSON 落库（同 focus 先例，无需 DB 迁移）。
 * 对话入口**没有**这个载荷：那条路上「这句话是不是提炼请求」要到模型读完才知道，
 * 时序上冻不住，范围由模型在循环内自己圈（见 PRD 13.3）。
 */
export interface AgentExtraction {
  /** 目标研究主题（projects.id）。 */
  topicId: string;
  /** 要提炼的消息 id（用户点的那条回答，通常连同它的提问）。 */
  sourceMessageIds: string[];
  /** 用户在入口处补充的要求（可选，如「只要方法论那部分」）。 */
  note?: string;
}

export interface AgentRequest {
  schemaVersion: AgentSchemaVersion;
  requestId: string;
  conversationId: string;
  userMessage: string;
  runId: string;
  createdAt: string;
  /**
   * BEV-361：用户发送时冻结的焦点，随 request JSON 落库（无需 DB 迁移）。
   * 必须冻结而非在探测时读实时状态——runIdempotentOperation 的前提是同一 operationId
   * 重跑等价输入；焦点若来自实时 store，用户翻页/改选区/重启后重放就会用不同输入，
   * 而 recovery 又直接复用已完成的 operation result，两条路径将永久不一致且不报错。
   */
  focus?: AgentFocus;
  /**
   * 本轮用户消息落 `agent_messages` 时使用的 id（appEntry 生成，见 SendMessageV2Options.turnIds）。
   * agent 组装近期对话时用它剔除本轮提问，避免与最后一条 user message 重复。
   * 缺省用于兼容旧任务；接线层会按尾部角色与文本做保守去重。
   */
  userMessageId?: string;
  /**
   * 任务来源标记。评测 Runner 传 'eval'——启动断点恢复(appResume.ts)扫描到 eval 任务时
   * 直接落 cancelled 终态、不续跑(评测中断的残留任务复活只会白耗模型预算,且结果无人消费)。
   * 随 request JSON 落库,无需 DB 迁移(同 focus 字段先例)。缺省(undefined)视为用户任务。
   */
  origin?: 'eval';
  /**
   * 点击「提炼到画布」冻结的提炼载荷（大纲 2.0）。随 request JSON 落库，无需 DB 迁移。
   * 缺省 = 对话入口或普通提问，范围由模型自己圈定。
   */
  extraction?: AgentExtraction;
}

export interface TaskContract {
  schemaVersion: AgentSchemaVersion;
  resolvedQuestion: string | null;
  resolvedScope: ResolvedScope;
  sourceConstraint: SourceConstraint;
  answerRequirements: AnswerRequirement[];
  /**
   * 新任务在发送时冻结。可选只为兼容旧持久化 JSON；消费方必须把缺省解释为 relevance。
   */
  evidenceGoal?: EvidenceGoal;
  /**
   * 历史单点题复杂度分级。可选只为兼容旧持久化
   * JSON 及非 investigate 分支；消费方必须把缺省解释为 multi_part（不收紧预算）。
   */
  complexity?: QuestionComplexity;
  /**
   * P0-2：目标资源正文语言（bookId → 语言），由 research/loopDriver.ts 在会话创建时用
   * repository.loadBookLanguages 一次性回填，之后随会话冻结不变（不逐轮重查、不逐轮改写）。
   * 只对可信回填的书才有条目——未回填/判不准的书没有对应键，绝不猜测。供
   * researcherPrompt.buildContractSummary 显式告知 Researcher 目标语言，以及
   * research/tools/toolGate.ts 的机械语言一致性校验消费。key 用 ScopeTarget.ref 解析出的
   * bookId（book:<id> 与 chapter:<id>:<href> 共享同一个 bookId）。
   */
  resourceLanguages?: Record<string, 'zh' | 'en'>;
}

export interface FrozenTask {
  schemaVersion: AgentSchemaVersion;
  taskId: string;
  runId: string;
  request: AgentRequest;
  contract: TaskContract;
  createdAt: string;
}

export interface AgentFailure {
  schemaVersion: AgentSchemaVersion;
  code:
    | 'invalid_phase_output'
    | 'operation_in_progress'
    | 'phase_failed'
    | 'validation_failed'
    | 'persistence_failed';
  message: string;
  phase?: AgentPhase;
  retryable: boolean;
}

export interface AgentBlocked {
  reasonCode:
    | 'source_unavailable'
    | 'tool_unavailable'
    | 'budget_exhausted'
    | 'required_material_missing'
    | 'research_failed';
  message: string;
  retryable: boolean;
}

export type AgentTerminalKind =
  | 'completed'
  | 'partial'
  | 'blocked'
  | 'failed'
  | 'cancelled';

export interface AgentTerminalState {
  schemaVersion: AgentSchemaVersion;
  taskId: string;
  runId: string;
  kind: AgentTerminalKind;
  outputRef?: string;
  failure?: AgentFailure;
  blocked?: AgentBlocked;
  completedAt: string;
}
