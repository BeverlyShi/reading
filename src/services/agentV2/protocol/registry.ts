/**
 * protocol/registry.ts — 证据登记簿 + Transcript 持久化协议（BEV-370）
 *
 * v1 研究环（protocol/researchProcess.ts：ResearchState/ResearchBudget/Evidence 的过程态）
 * 继续原样使用，本文件不动它，也不与它复用形状——v2 自由工具循环（BEV-371/372 起接线）
 * 的会话/预算/证据登记走独立的一套：登记簿全部字段代码独占，模型无写入路径。持久层
 * （persistence/registryStore.ts、persistence/transcriptStore.ts）不暴露给任何 prompt/模型模块。
 */

import type { AnswerDimensionStatus } from './researchAssessment';
import type { AgentSchemaVersion, CitationQuote, TaskContract } from './shared';

// ── 研究会话（v2）──────────────────────────────────────────────────────────

/**
 * v2 会话状态。'completed' 是 v2 终态命名。v1 遗留写入路径曾用过 'complete' 这个旧值
 * （db/schema/v36_v50.ts 的 v53 CHECK 曾为此保留），P2-9 起已用 v61 迁移把历史行清洗成
 * 'completed'（可清洗论证：72h 恢复窗口 + BEV-375/379 时间线，见 v61 迁移注释）——
 * DB CHECK 约束本身仍放行 'complete' 字面量（供旧库版本回退兼容），但不会再有行落这个
 * 值，v2 代码也从未写过它。
 */
export type ResearchSessionStatus =
  | 'active'
  | 'answer_pending'
  | 'completed'
  | 'partial'
  | 'blocked'
  | 'cancelled';

/**
 * 一次研究会话的检索/翻页预算上限。刻意与 ResearchBudget（searchCalls/readCalls）不同形
 * ——v2 时间维度改由 elapsedMs（跨进程累计墙钟，落库）单独记账、上限由
 * loopGuard.DEFAULT_LOOP_LIMITS.maxElapsedMs 定，不混进这里的「上限」里。
 */
export interface ResearchBudgetLimits {
  searchCalls: number;
  pageReads: number;
}

/**
 * P0-4a（BEV-368 §8.5）：收口事实拆成两个正交维度——「为什么停止搜索」与「最后由谁提交」，
 * 单一三态枚举会混淆二者（协议校验失败也可能触发系统代提交，却未必先发生预算收口）。
 * 本次只做持久化前置：落库 + 恢复透传，不改 Gate/Compose/Repair 的判定语义（P0-4b）。
 */
export type ClosureReason =
  | 'search_budget'
  | 'read_budget'
  | 'turn_limit'
  | 'no_progress'
  | 'protocol_repair_exhausted'
  | 'duplicate_query_loop'
  | 'elapsed_time'
  /**
   * 模型自己的语义判断触发的收口：submit_answer 随附的 Evidence Assessment 判 sufficient_*
   * 时落库（P0-3，见 research/loopLand.ts landSubmitAnswer）。全部 required 已 supported 却仍
   * 搜索时，工具闸门也会记录同一事实，但不会把会话切成强制收口轮。
   */
  | 'semantic_sufficient'
  /**
   * 检索闭环收口（BEV-386「动作空间坍缩」）：book_only + scope 全部为书内目标 + 范围内
   * 来源已全部读完（research/tools/toolGate.ts allSourcesExhausted）——继续检索必然只换来
   * source_exhausted 拒绝，代码判定动作空间已坍缩到只剩 submit_answer，不再问模型该不该
   * 继续搜。既可能由 research/loopDriver.ts mainLoop 的坍缩检测触发（dimension 即此字面量），
   * 也可能是 turn 0 seed 轮全部命中直读（NormalizedSearchResult.directRead）后 mainLoop
   * 第一次迭代就撞上——两者共用同一判定函数，不是两条独立路径。
   */
  | 'sources_exhausted'
  /**
   * 阶段 3（方案 §3.5）：剩余 required 缺口全部被逐 gap 尝试上限判死（canonical 快照的
   * blocked 事实，见 research/researchProgress.ts canonicalProgressSnapshotOf）。与
   * sources_exhausted 的区别：来源没读完，是这些缺口反复取证都没能被支持。
   */
  | 'gap_attempt_limit';

/**
 * 阶段 4 WP-12（方案 §3.8）：产物由哪条路径产生。
 * - `legacy_researcher`：旧 Researcher 模型自己调 submit_answer（落库字面量仍是 'researcher'，
 *   见 submissionOriginFromColumn/ToColumn——值域重命名不迁移数据）；
 * - `evidence_agent`：Policy + Runtime 驱动的研究环出口（WP-13 接线，本包只留落点）；
 * - `system_fallback`：系统代提交（research/loopDriver.ts systemForcedSubmit）。
 *
 * 它只回答「谁提交的」，不回答「为什么退出研究」——后者是正交的 PackageTrigger。
 */
export type SubmissionOrigin = 'legacy_researcher' | 'evidence_agent' | 'system_fallback';

/**
 * 阶段 4 WP-12（方案 §3.8 退出矩阵）：为何退出研究环。
 * - `gate_sufficient`：最新 revision 已评估且充分（含旧 Researcher 自主判足提交）；
 * - `guard_limit`：guard 判定 / 来源耗尽 / 缺口全部判死的强制收口；
 * - `protocol_fallback`：Policy/Researcher 协议或基础设施失败后的确定性兜底提交。
 */
export type PackageTrigger = 'gate_sufficient' | 'guard_limit' | 'protocol_fallback';

/**
 * agent_research_sessions.submission_origin 的落库字面量（'researcher'）与领域值
 * （'legacy_researcher'）的唯一映射点。列取值刻意保持不变：老会话读出安全，旧代码读到的
 * 仍是它认识的 'researcher'（'evidence_agent' 要到 WP-13 接线后才可能出现在这一列）。
 */
export function submissionOriginFromColumn(value: string | null | undefined): SubmissionOrigin | undefined {
  if (!value) return undefined;
  if (value === 'researcher' || value === 'legacy_researcher') return 'legacy_researcher';
  if (value === 'evidence_agent') return 'evidence_agent';
  if (value === 'system_fallback') return 'system_fallback';
  return undefined;
}

export function submissionOriginToColumn(origin: SubmissionOrigin): string {
  return origin === 'legacy_researcher' ? 'researcher' : origin;
}

/**
 * 阶段 4 WP-12（方案 §3.8）：研究环退出时由代码形成的结构化结果——Compose/Packager 的唯一
 * 输入契约。coverage（status）、assessment、supporting aliases 与 limitations 都是**既定事实**，
 * Compose 只据此成文，不得重新判定（见 answer/composeServiceV2.ts）。
 *
 * 不新增数据库表：它随 ResearcherLoopOutcome 一起作为 research operation 的结果落
 * agent_operations；老 operation 没有这一段，由 research/researchOutcome.ts 的兼容派生补齐。
 */
export interface ResearchOutcome {
  status: 'complete' | 'partial';
  /**
   * 收口那一轮的受校验 Gate 判定。Gate 未装配 / 旧 Researcher 自主提交 / 系统代提交时缺省——
   * 方案里这一项是必填，但本仓不存在「一定有 Gate 判定」的现实前提，缺失时不得伪造一份。
   */
  assessment?: GateAssessmentRecord;
  /** 支撑本次结果的证据别名（canonical progress 的 supportingAliases 并集，退化时取引文依据别名） */
  evidenceAliases: string[];
  /** 内容性缺口（partial 必须非空；complete 恒为空数组） */
  limitations: string[];
  submissionOrigin: SubmissionOrigin;
  packageTrigger: PackageTrigger;
}

/**
 * research/loopGuard.ts 触发维度字符串 → ClosureReason 的显式映射，
 * 供 persistence/registrySessionStore.ts markForcedClosure 落库时调用。dimension 未收录
 * （理论上不该发生，防御性兜底）时返回 undefined，不落 closure_reason 列。
 */
export function closureReasonForGuardDimension(dimension: string): ClosureReason | undefined {
  switch (dimension) {
    case 'max_search_calls': return 'search_budget';
    case 'max_page_reads': return 'read_budget';
    case 'max_turns': return 'turn_limit';
    case 'max_elapsed_ms': return 'elapsed_time';
    case 'no_progress': return 'no_progress';
    case 'protocol_repair_exhausted': return 'protocol_repair_exhausted';
    case 'duplicate_query_loop': return 'duplicate_query_loop';
    case 'sources_exhausted': return 'sources_exhausted';
    case 'gap_attempt_limit': return 'gap_attempt_limit';
    default: return undefined;
  }
}

export interface ResearchSessionV2 {
  schemaVersion: AgentSchemaVersion;
  researchSessionId: string;
  taskId: string;
  conversationId: string;
  status: ResearchSessionStatus;
  /** 创建时刻的冻结快照；task.contract 仍是权威来源，这里只是研究会话自己的一份副本 */
  contract: TaskContract;
  budgetLimits: ResearchBudgetLimits;
  /** 跨进程累计墙钟（ms）。重启续跑只累加，不归零 */
  elapsedMs: number;
  terminationReason?: string;
  /**
   * P0-4a：Guard 判定强制收口时落的机械触发维度（closureReasonForGuardDimension 的映射结果）。
   * 老会话（列新增前创建）恒为 undefined，不代表「未曾强制收口」——那件事仍只能靠
   * terminationReason 的 `forced_closure:` 前缀判定（见 loopDriver.ts forcedClosureMarked）。
   */
  closureReason?: ClosureReason;
  /**
   * P0-4a：submit_answer 落 answer_pending 时原子写入的提交来源。老会话恒为 undefined。
   * 消费方在本任务内只做透传，不据此改变 complete/partial 判定（P0-4b 才切换该语义）。
   */
  submissionOrigin?: SubmissionOrigin;
  /** 预留：会话结束时挂起的决策引用 */
  pendingDecisionRef?: string;
}

/** 创建 v2 研究会话的入参：只给状态机/预算的初始快照，其余字段由代码在创建时钉死 */
export interface ResearchSessionV2Init {
  researchSessionId: string;
  taskId: string;
  conversationId: string;
  contract: TaskContract;
  budgetLimits: ResearchBudgetLimits;
}

// ── Transcript（逐轮持久化）───────────────────────────────────────────────

/**
 * 阶段 2 WP-10（方案 §3.6）：Runtime 合成的取证动作的结构化来源。
 * - `initial_bootstrap`：Probe 种子轮 / coverage bootstrap 由 run() 直接排出的首批检索；
 * - `gate_policy`：Evidence Decision Policy 的 nextQueries 被 Runtime 映射成的动作；
 * - `action_resolver`：P2-3 已删除 Action Resolver 环节，此值仅为历史会话/Trace 回放保留
 *   （旧 transcript 上可能仍有这个 origin），不再有任何写入点产出它。
 * - `coverage_policy`（阶段 5 / §3.7）：Coverage Policy Gate 按「未覆盖遍历单元」确定性合成的
 *   动作。它与 gate_policy 的区别不是记账口径而是**门禁语义**：覆盖动作服务整个 scope、不带
 *   canonical gap，因此不受「全部 required 已 supported 即禁止再检索」那道闸约束（见
 *   research/tools/toolGate.ts 的 coverageTraversal），gate_policy 动作照旧受约束。
 */
export type AcquisitionOrigin = 'initial_bootstrap' | 'gate_policy' | 'action_resolver' | 'coverage_policy';

/**
 * 随工具调用一起落 transcript 的取证动作元信息（方案 §3.6 AcquisitionAction 去掉 tool/input
 * 之后的部分——那两项就是 TranscriptToolCall 自身）。
 *
 * 只有 Runtime **合成**的动作带它；Researcher 自主发起的调用恒不带（模型自由行动不是
 * AcquisitionAction，方案目标态才取消这条自主面）。因此「合成 vs 自主」的判定是读这个字段
 * 有没有，而不是猜 toolUseId 前缀。
 */
export interface AcquisitionActionMeta {
  origin: AcquisitionOrigin;
  /**
   * 本动作服务的 canonical required gap。种子/bootstrap 轮没有 gap 归属（它服务整个 scope），
   * 故为可选——不用空串占位，那会让「有 gap」与「无 gap」在下游无法区分。
   */
  gapId?: string;
  /** 稳定动作键（research/actionId.ts acquisitionActionKey），已消费者禁止重放（§3.1 优先级 6）。 */
  actionKey: string;
}

export interface TranscriptToolCall {
  toolUseId: string;
  tool: string;
  input: Record<string, unknown>;
  /** LLM function arguments 无法解析时保留；下游以 invalid_arguments 可恢复拒绝。 */
  argumentError?: 'invalid_json';
  /**
   * WP-10：Runtime 合成动作的结构化出身。旧 transcript 行、以及模型自主发起的调用一律缺省——
   * 读出 undefined 即「不是 Runtime 合成的取证动作」，恢复与 Trace 都按这条口径判定。
   */
  acquisition?: AcquisitionActionMeta;
}

/**
 * 阶段 3（方案 §3.5）：Gate 对某个 Evidence Revision 的**受校验**判定，随本轮 assistant 记录
 * 一起落 transcript。它是 canonical ResearchProgress 的唯一写入事实来源——Runtime 写入，
 * 不是模型输出的一部分（模型可见消息只由 text/toolCalls 渲染，见 research/loopMessages.ts），
 * 也不参与恢复点定位。
 *
 * 为什么落在 transcript 而不是只留在 Gate operation 输出里：canonical progress 必须能从持久化
 * 事实**按轮次顺序重算**（同 loopGuard.ts / loopPhases.ts 的幂等哲学），而 operation 只能按
 * 幂等键点查当前 revision 的那一份，历史 revision 的判定无法枚举——没有历史就做不到「已确认
 * 的 supported 不因后续模型波动回退」。`evidenceRevisionId` 让重放天然幂等（同一 revision 的
 * 判定被复用写进多轮时只归约一次）。
 */
export interface GateAssessmentRecord {
  evidenceRevisionId: string;
  /**
   * 阶段 5（§3.7 第 4-5 条）：coverage 模式下同一 revision 的候选按 `gap × coverageUnitRef`
   * 分层后可能超过 Gate 输入上限，此时按确定性批次逐批判定——batchId 是幂等键的第三段
   * （`{revisionId, taskContractHash, batchId}`），也是 canonical 合并的去重键的一半：
   * 同一 revision 的多批判定必须各自并入一次（单调合并），只按 revision 去重会把后面几批
   * 的 supported 结论整个丢掉。relevance 模式恒缺省，幂等键与合并口径逐字保持阶段 4 原样。
   */
  batchId?: string;
  verdict: 'sufficient' | 'insufficient';
  dimensions: Array<{
    id: string;
    status: AnswerDimensionStatus;
    supportingAliases: string[];
  }>;
}

/**
 * 一轮的两类记录：ordinal=0 是该轮唯一的 assistant 消息；ordinal 1..n 是它发出的各工具调用
 * 依次对应的执行结果。与 agent_research_transcript 的复合主键 (session, turn, ordinal) 同构。
 */
export type TranscriptEntry =
  | {
      kind: 'assistant';
      turnIndex: number;
      ordinal: 0;
      text?: string;
      toolCalls: TranscriptToolCall[];
      /** 阶段 3：本轮 Gate 的受校验判定（Runtime 写入，旧 transcript 恒缺省），见 GateAssessmentRecord */
      gateAssessment?: GateAssessmentRecord;
    }
  | {
      kind: 'tool_result';
      turnIndex: number;
      ordinal: number;
      toolUseId: string;
      content: string;
      isError?: boolean;
      errorCode?: string;
      /** 原始大结果的落库引用（= 对应 SearchAttemptRecord.actionId），transcript 只留 ref */
      rawResultRef?: string;
    };

// ── 检索认领（预算 claim）与候选证据登记 ────────────────────────────────────

export type SearchAttemptStatus = 'running' | 'completed' | 'empty' | 'failed' | 'rejected';

export interface SearchAttemptRecord {
  actionId: string;
  researchSessionId: string;
  turnIndex: number;
  tool: string;
  query: string;
  queryFingerprint: string;
  targetRefs: string[];
  status: SearchAttemptStatus;
  errorCode?: string;
  /**
   * P1-1（BEV-368 §8.7）：本次调用若携带了非空 gapId，落 gapFingerprint(gapId, tool,
   * targetRefs) 的完整指纹串（不是裸 gapId）——同 queryFingerprint 一样在研究层（
   * research/tools/toolGate.ts）算好再落库，持久层只存取不重算，避免持久层反向依赖
   * research/queryFingerprint.ts。不带 gapId 的调用此列为 undefined。
   */
  gapFingerprint?: string;
}

export interface SearchCandidateRecord {
  candidateRef: string;
  actionId: string;
  researchSessionId: string;
  sourceType: 'book' | 'web';
  citable: boolean;
  resultId?: string;
  snippet: string;
  /** book: bookRef/chapterTitle/locator；web: url/title/domain 等 */
  sourceFacts: Record<string, unknown>;
  aliasOrdinal: number;
  /**
   * 候选来历（BEV-378：拆除 citable 出身闸后 read_page 门禁的新依据）：search=检索摘要
   * （默认，含历史数据缺省——旧数据没有这一列，读出 undefined 按 'search' 语义处理）；
   * read_page=读页抽取段落。只对 web 候选有意义，book 候选不设置该字段。
   */
  origin?: 'search' | 'read_page';
  /**
   * P0-3B（BEV-368 §8.4）：AI 生成的上下文注释（paragraph_chunks.context_text），只帮助
   * 模型判断"为什么命中"，不是原始正文——不进 sourceFacts，验真/晋升链路一律不读这个字段
   * （见 quoteVerification.verificationCorpusOf 头注释）。只对 book 候选可能存在；登记时
   * 固化，恢复/重放只读持久化值，不回查 paragraph_chunks（同 snippet 的前缀稳定性取舍）。
   */
  contextNote?: string;
}

/** 派生结果，不落库（elapsedMs 取自 session 行，其余均按需 COUNT 现算） */
export interface ResearchBudgetState {
  limits: ResearchBudgetLimits;
  spentSearchCalls: number;
  spentPageReads: number;
  turnCount: number;
  elapsedMs: number;
}

// ── alias（模型可见的 src_N 引用）──────────────────────────────────────────

const ALIAS_PREFIX = 'src_';

/** aliasOrdinal（从 1 起）→ 模型可见别名 */
export function aliasFor(ordinal: number): string {
  return `${ALIAS_PREFIX}${ordinal}`;
}

/** src_N → aliasOrdinal；形状不对（模型编造的别名）返回 null，调用方按未知 ref 处理 */
export function parseAlias(alias: string): number | null {
  if (!alias.startsWith(ALIAS_PREFIX)) return null;
  const rest = alias.slice(ALIAS_PREFIX.length);
  if (!/^\d+$/.test(rest)) return null;
  const n = Number(rest);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// ── 检索工具边界闸 / 执行结果（BEV-371）───────────────────────────────────

/**
 * 结构化拒绝码。invalid_arguments 与 scope_violation..concurrency_limit 由
 * research/tools/toolGate.ts 的七道闸产出；research_not_started 是驱动器在没有
 * begin_research 陪伴时的独立拒绝；
 * timeout/search_failed 用于 status='failed' 时说明技术性失败原因（同一个 RejectionCode
 * 字段承载「模型可读的拒因」与「模型可读的失败原因」，二者共享同一种展示形状）。
 *
 * BEV-372 追加两个：unknown_tool（模型调用了未注册的工具名）、
 * research_ended（submit_answer 与其他工具同轮调用时，其余调用一律以此拒绝）。二者只出现在
 * research/loopDriver.ts 直接写入 transcript 的结构化拒绝里，不会进入 SearchToolResult。
 *
 * BEV-373 追加五个，均由 research/tools/readPage.ts 产出：not_readable（alias 不存在/非本
 * session/是书内片段或已经读页产出的别名，见 origin 门禁）、duplicate_url（canonical URL
 * 已读过，随之返回既有段落而非真的拒绝——见 SearchToolResult 头注释）、fetch_failed
 * （抓取失败或返回 null）、empty_content（抓到的正文 trim 后为空）、no_relevant_passage
 * （抽取不出与研究问题相关的段落）。
 *
 * BEV-368 追加一个：research_closure_only——强制收口轮（forced closure）里模型仍调用了
 * submit_answer 之外的工具，本轮一律不执行，直接以此码拒绝（见 research/loopLand.ts）。
 *
 * BEV-378 追加一个：extraction_junk——read_page 抓到的正文质量闸判定不合格（疑似导航/
 * 壳页，抽不出一段像样的正文），该次 read_page 直接失败、不登记候选（见 passageExtract.ts
 * 的 hasSubstantivePassage）。
 *
 * P0-2 追加一个：query_language_mismatch——search_books 的 query 与目标书正文语言明显
 * 不符（保守 script 级判定，见 research/tools/toolGate.ts 第 5 道闸 / research/tools/
 * queryLanguage.ts），只在目标书语言可信且唯一时判定，宁可漏拦不可误拦。
 *
 * P0-3 追加三个，均由 research/tools/toolGate.ts 第 8 道闸（research/evidenceAssessment.ts
 * checkAssessmentForSearchCall）产出，只在本次调用携带了合法解析的 Evidence Assessment 时
 * 才可能触发——未携带 assessment 的调用不受这三个拒因影响（见 research/evidenceAssessment.ts
 * 头注释「解析宽松、拒绝保守」）：gap_not_open（openGapId 缺失，或未指向一个仍是
 * required 且 missing 的维度）、all_required_supported（assessment 显示全部 required 维度
 * 均已 supported，却仍请求继续检索——本会话的 closureReason 会在这里落 semantic_sufficient，
 * 见 persistence/registrySessionStore.ts markSemanticSufficientClosure）、
 * invalid_assessment_alias（supportingAliases 引用了本会话尚未登记的别名）。
 *
 * P1-1（BEV-368 §8.7）追加一个：duplicate_evidence_gap——本次调用携带的 gapId 与工具/目标
 * 范围组合（research/queryFingerprint.ts gapFingerprint）已在本会话被有效尝试过（非
 * rejected/failed），只在调用携带非空 gapId 时才可能触发，与 duplicate_query（query 原文
 * 判重）是正交的两道闸，见 research/tools/toolGate.ts 第 7 道闸。
 *
 * 历史兼容拒绝码：assessment_required——旧调用方显式启用 presence 闸且缺 assessment/gapId 时产生，见
 * research/tools/toolGate.ts 第 9 道闸（历史 operation 恢复出的 Turn 0 种子检索同样必填，只有
 * coverage 结构 bootstrap 因由代码构造而豁免）。防死锁：本会话内已发生过一次该拒绝后，同批/后续调用
 * 即便仍不带也会被放行执行，只在 trace 打 assessmentViolation 标记，不再无限期拒绝
 * （见 research/toolExecutor.ts）。
 *
 * #10（Probe 入口契约）追加两个：
 *  - invalid_initial_assessment——Turn 0 的初始 assessment 出现 supported 维度、非空
 *    supportingAliases 或非 insufficient 的 verdict（protocol/researchAssessment.ts
 *    checkInitialAssessment），按普通协议错误拒绝，不走 assessment_required 的一次性豁免；
 *  - assessment_mismatch——同一批并发检索调用携带了互不相同的 assessment，整批在执行任何检索
 *    前被拒（批级校验在 research/toolExecutor.ts，toolGate 保持逐调用纯函数）。
 *  - assessment_structure_changed——Researcher 改写了 Probe 建立的维度结构。
 */
export type RejectionCode =
  | 'invalid_arguments'
  | 'scope_violation'
  | 'source_forbidden'
  | 'source_unavailable'
  | 'duplicate_query'
  | 'source_exhausted'
  | 'budget_exhausted'
  | 'concurrency_limit'
  | 'research_not_started'
  | 'timeout'
  | 'search_failed'
  | 'unknown_tool'
  | 'research_ended'
  | 'not_readable'
  | 'duplicate_url'
  | 'fetch_failed'
  | 'empty_content'
  | 'no_relevant_passage'
  | 'research_closure_only'
  | 'extraction_junk'
  | 'query_language_mismatch'
  | 'gap_not_open'
  | 'all_required_supported'
  | 'invalid_assessment_alias'
  | 'duplicate_evidence_gap'
  | 'assessment_required'
  | 'invalid_initial_assessment'
  | 'assessment_mismatch'
  | 'assessment_structure_changed'
  | 'invalid_progress_update'
  | 'multiple_progress_updates'
  | 'progress_search_required'
  | 'progress_submit_required';

/**
 * 终结性拒绝码（BEV-386「动作空间坍缩」）：该动作类的任何变体在当前状态下都不可能成功——
 * 换个问法、换个 query、甚至换个别名都改变不了拒绝结果，继续花一次模型调用去"试试看"没有
 * 意义。只收录三个：source_exhausted（范围内来源已完整读取，重复搜索恒得同一拒绝）、
 * not_readable（书内片段/已经读页产出的别名恒不可读，见 research/tools/readPage.ts）、
 * all_required_supported（Evidence Assessment 显示全部 required 维度已 supported，继续检索
 * 恒被拒）。其余拒绝码一律视为可修复——拒绝 + 反馈，模型据反馈调整参数/范围/工具后重试有
 * 意义（如 duplicate_query 换角度、query_language_mismatch 换语言、gap_not_open 补 gapId、
 * duplicate_evidence_gap 换范围或工具、invalid_assessment_alias 引用真实别名等）。新增拒绝码
 * 默认落在"可修复"一侧（不在这个集合里），宁漏勿误。
 *
 * 只是标注拒绝码本身的性质，不直接驱动收口判定——真正的动作空间坍缩检测（research/
 * loopDriver.ts mainLoop）只覆盖可完全确定的保守情形（book_only + scope 全部为书内目标 +
 * 来源全耗尽），走 research/tools/toolGate.ts allSourcesExhausted，不从这份分类表反推。
 */
export const TERMINAL_REJECTION_CODES: ReadonlySet<RejectionCode> = new Set<RejectionCode>([
  'source_exhausted',
  'not_readable',
  'all_required_supported',
]);

/** 拒绝码是否终结性——见 TERMINAL_REJECTION_CODES 头注释 */
export function isTerminalRejection(code: RejectionCode): boolean {
  return TERMINAL_REJECTION_CODES.has(code);
}

/**
 * search_books / search_web 单次调用的模型可见结果。模型可见面只有 alias/snippet/
 * citable/source/locatorHint/origin/budgetRemaining——candidateRef、actionId、resultId、
 * chunkId、CFI 一律不出现在这里，那些字段只存在于登记簿（SearchCandidateRecord.sourceFacts）。
 */
export interface SearchToolResult {
  toolUseId: string;
  status: 'ok' | 'empty' | 'rejected' | 'failed';
  rejection?: { code: RejectionCode; message: string };
  candidates: Array<{
    alias: string;
    snippet: string;
    citable: boolean;
    source: string;
    locatorHint?: string;
    /** BEV-378：候选来历，供 loopMessages 渲染 [snippet]/[page]/[book] 标记；book 候选不设置 */
    origin?: 'search' | 'read_page';
    /**
     * P0-3B（BEV-368 §8.4）：AI 生成的导航说明，只帮助判断"为什么命中"，non-citable——
     * 渲染层必须显式标注，不能只靠字段名暗示；仅 book 候选可能带此字段。
     */
    contextNote?: string;
    /**
     * 特斯拉方案 3：网页候选的发布日期（登记簿 sourceFacts.publishedAt），仅 web 候选可能带。
     * 缺省不等于"新"——渲染层落回 [日期未知]，见 loopMessages.ts。
     */
    publishedAt?: string;
  }>;
  budgetRemaining: { searchCalls: number; pageReads: number };
  /**
   * BEV-368 方案 D：交付层上下文增强（短书全文 / 长书邻接 chunk）。仅展示层内容——
   * 不进登记簿、不参与 Evidence 晋升，引用锚点仍是 candidates 里的 chunk 级 snippet。
   * 只在 search_books 且有命中时可能出现；search_web / 拒绝 / 失败恒为 undefined。
   */
  contextText?: string;
  /**
   * BEV-377 P0-1：本次 search_books 命中全部来自短文档直读（全书已一次性返回）时附加的
   * 断言性提示——继续对该书检索不会得到任何新结果，引导模型直接提交答案，从根上避免
   * no_progress 强制收口。混合命中（部分直读部分检索）不附带，只在断言站得住时才下。
   * 见 research/toolExecutor.ts。
   */
  notice?: string;
  /** 本次调用实际触及的每个来源，各自独立，不代表全局研究是否完成。 */
  sourceCoverage?: import('./researchProcess').SourceCoverageState[];
  /**
   * BEV-386 层 2：范围内全部书内来源已耗尽（research/tools/toolGate.ts allSourcesExhausted，
   * 与坍缩检测同源）——会话级事实，一轮内全部结果共享同一个值，与 budgetRemaining 一起
   * 决定 loopMessages.ts 渲染的 searchAvailability，避免"拒绝说来源已耗尽、可用性却仍报
   * available"的自相矛盾。缺省/false 时按预算余量单独判定，行为与改动前一致。
   */
  sourcesExhausted?: boolean;
  /**
   * BEV-386 层 2：book_only 会话里 search_web 恒被 source_forbidden 挡死，本会话不可能再
   * 产生任何 web 候选，read_page 因而永久不可用——判定只看 sourceConstraint.mode，零成本，
   * 不需要扫描候选。非 book_only 会话即便当前只有书内候选，后续检索仍可能拿到 web 候选，
   * 不在此处判定（成本更高，见 research/loopDriver.ts mainLoop 头注释「边界」）。
   */
  pageReadPermanentlyUnavailable?: boolean;
}

// ── Researcher Loop 驱动器（BEV-372）───────────────────────────────────────

/** submit_answer 工具调用参数：研究环收口的唯一出口，见 research/toolDefinitions.ts */
export interface SubmitAnswerArgs {
  coverage: 'complete' | 'partial';
  answerDraft: string;
  limitations?: string[];
  /** BEV-378 P0：正文里每个别名对应的逐字引文依据；可选仅为兼容旧 transcript 重放 */
  citationQuotes?: CitationQuote[];
  /**
   * P0-3：最终 Evidence Assessment（见 protocol/researchAssessment.ts）。新的
   * submit_answer 工具 schema 已将它设为必填；此处仍保留可选外形，仅用于恢复
   * 旧 transcript 与系统代提交。协议层不深校验，交给 research/evidenceAssessment.ts
   * 按「解析宽松、拒绝保守」原则惰性解析。
   */
  assessment?: unknown;
}

/**
 * 一轮模型调用归一后的产物：runIdempotentOperation 的 result 类型。
 * text 是模型随工具调用附带的自由文本（scratchpad，落 transcript 但不外发到事件/outcome）；
 * toolCalls 复用 TranscriptToolCall——归一后即是这一轮 assistant transcript entry 的内容。
 */
export interface ResearcherAssistantTurn {
  text?: string;
  toolCalls: TranscriptToolCall[];
}

/** research/loopDriver.ts 的 run()/resume() 终态返回值 */
export type ResearcherLoopOutcome =
  | {
      kind: 'answer_submitted';
      coverage: 'complete' | 'partial';
      answerDraft: string;
      limitations?: string[];
      /** BEV-378 P0：随 submit_answer 一并提交的逐字引文依据，透传给作答闸门验真 */
      citationQuotes?: CitationQuote[];
      /**
       * 阶段 4 WP-12：研究环收口时组装的结构化结果，答案链据此附加 coverage/limitations 并
       * 路由 Risk Gate。老 operation（本阶段之前落库）恒缺省，由
       * research/researchOutcome.ts researchOutcomeFromSession 从会话事实兼容派生。
       */
      researchOutcome?: ResearchOutcome;
      researchSessionId: string;
    }
  | {
      kind: 'blocked';
      reasonCode: string;
      message: string;
      retryable: boolean;
      researchSessionId: string;
    }
  | { kind: 'cancelled'; researchSessionId: string };

// ── 引用即晋升（BEV-373）───────────────────────────────────────────────────

/**
 * 引用即晋升写入 agent_evidence（v2 路径，question_id/relation 留空）的 payload：
 * 全部字段来自 SearchCandidateRecord 真值复制，模型输入不参与任何一个字段
 * （research/citationPromotion.ts 的核心不变量——模型只提供 alias，其余一律代码现取）。
 */
export interface EvidenceV2Payload {
  /**
   * BEV-378 P0：改为「模型声明并已验真的逐字原文」，不再恒等于 candidate.snippet 整段。
   * 未携带引文依据的存量 Evidence 仍是整段 snippet，渲染层无需区分。
   */
  quote: string;
  sourceFacts: Record<string, unknown>;
  aliasOrdinal: number;
  /**
   * BEV-378 P0：quote 在原文中的句级定位串（EPUB=CFI，PDF="page:N"，Article="para:N"，
   * Transcript="time:起-止"），按句序排列。句级定位失败时缺省，渲染层回落 sourceFacts 的段级定位。
   */
  quoteLocators?: string[];
}

export interface EvidenceV2Record {
  id: string;
  researchSessionId: string;
  conversationId: string;
  sourceType: 'book' | 'web';
  candidateRef: string;
  payload: EvidenceV2Payload;
}
