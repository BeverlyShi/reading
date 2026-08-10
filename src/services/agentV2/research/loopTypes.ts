/**
 * research/loopTypes.ts — Research Agent Runtime 依赖类型（BEV-372）
 *
 * 从 loopDriver.ts 拆出：loopDriver.ts（编排）与 loopLand.ts（单轮落地）互相需要对方的
 * 依赖形状，共用类型放这里可避免两个实现文件产生循环 import。
 *
 * 命名映射（阶段 6）：本文件的 `Researcher*` 标识符（ResearcherLoopDeps /
 * ResearcherLoopRegistryDeps…）是 Research Agent Runtime 的**历史名**——阶段 6 只统一注释、
 * Trace 标签与文案，不做跨数十个文件的标识符改名（见 loopDriver.ts 头注释）。
 */
import type {
  ClosureReason,
  EvidenceGoal,
  FrozenTask,
  ProbeDecision,
  QuestionComplexity,
  ResearchBudgetState,
  ResearchSessionStatus,
  ResearchSessionV2,
  ResearchSessionV2Init,
  SearchCandidateRecord,
  SubmissionOrigin,
  TranscriptToolCall,
} from '../protocol';
import type { AcquisitionOrigin } from '../protocol';
import { acquisitionActionKey } from './actionId';

export type { AcquisitionOrigin };
import type {
  AgentEventSink,
  AgentRepository,
  ResearchTranscriptPort,
} from '../services';
import type { BookStructure } from './tools/coverageBooks';
import type { ToolExecutorDeps, ToolExecutorRegistryDeps } from './toolExecutor';
import type { SufficiencyGateService } from './sufficiencyGate';
import type { ActionResolverService } from './actionResolver';

/**
 * 阶段 1（方案 §3.5/§3.10）：研究终止原因的封闭领域值定义在 research/researchStopReason.ts
 * （无依赖的叶子模块，避免与本文件互相 import），这里只做转出，供驱动器侧统一从 loopTypes 取。
 */
export type { ResearchStopReason } from './researchStopReason';

/**
 * guard.check 的裁决：'continue' 正常；{ forceClosure } 换收口工具集（dimension 是触发维度，
 * 供持久化标记 termination_reason 用，见 research/loopGuard.ts）；{ blocked } 直接终止研究。
 *
 * BEV-375：forceClosure 从 BEV-372 的字面量 'force_closure' 改为携带 dimension 的对象——
 * 真正会触发的实现（research/loopGuard.ts）需要把「轮次耗尽」「检索耗尽」「连续无进展」等
 * 触发原因持久化进 termination_reason，字面量没有余地携带这个信息。LoopGuard 是 BEV-372
 * 引入的内部契约，只有默认实现（neverStopGuard）与测试用到，这里同步改。
 */
export type LoopGuardVerdict =
  | 'continue'
  | { forceClosure: { dimension: string } }
  | { blocked: { reasonCode: string; message: string } };

/**
 * BEV-375：turnCount/budget 取自 deriveBudgetState；researchSessionId 供实现方查询登记簿
 * （连续无进展、citable 候选是否为空）。
 *
 * C1-b 删掉了曾经的 lastTurnNewCandidates（上一轮新登记候选数，内存传递）：真正的连续
 * 无进展判定必须从持久化事实派生（见 loopGuard.ts 头注释——内存计数器重启即归零），
 * 所以没有任何实现读过它，留着只会诱导下一个实现走错路。
 */
export interface LoopGuard {
  check(stats: {
    researchSessionId: string;
    turnCount: number;
    budget: ResearchBudgetState;
    /**
     * 延迟优化第二轮：coverage 任务的检索预算/轮次上限比默认更紧（见 loopGuard.ts
     * effectiveLimits）。会话级别的 evidenceGoal，由调用方（loopDriver.mainLoop）从
     * session.contract 里带出，guard 自己不反查 session。
     */
    evidenceGoal?: EvidenceGoal;
    /**
     * 延迟优化第三轮：单点题（complexity=single_point）的检索预算/轮次上限同样比默认更紧
     * （见 loopGuard.ts effectiveLimits），但优先级低于 evidenceGoal==='coverage'。
     */
    complexity?: QuestionComplexity;
  }): LoopGuardVerdict | Promise<LoopGuardVerdict>;
}

export interface RunLoopInput {
  taskId: string;
  conversationId: string;
  decision: Extract<ProbeDecision, { kind: 'investigate' }>;
  signal: AbortSignal;
}

export interface ResumeLoopInput {
  researchSessionId: string;
  signal: AbortSignal;
}

/**
 * research/toolExecutor.ts 的 ToolExecutorRegistryDeps 之外，驱动器自己还要管会话生命周期。
 * 同 BEV-371 的取舍——toolExecutor 定义自己的窄接口，不强套 services.ts 里为未来准备的
 * ResearchRegistryPort（缺 BEV-371 新增的 seenEffectiveFingerprints/candidateByResultId），
 * 避免为了对齐一个尚未接线的端口而牵连改动 services.ts。
 */
export interface ResearcherLoopRegistryDeps extends ToolExecutorRegistryDeps {
  createResearchSessionV2(init: ResearchSessionV2Init): Promise<void>;
  loadResearchSessionV2(researchSessionId: string): Promise<ResearchSessionV2 | null>;
  setSessionStatusV2(researchSessionId: string, status: ResearchSessionStatus): Promise<boolean>;
  addElapsedMs(researchSessionId: string, deltaMs: number): Promise<void>;
  /**
   * BEV-375：真正的终态迁移（blocked/completed/partial/cancelled）附带落 termination_reason。
   * completed/partial 目前无写入点（研究环只产出 blocked/cancelled/answer_submitted），
   * 保留在签名里是与 persistence 层 setSessionTermination 的完整状态域对齐，不为本 issue
   * 强行收窄。
   */
  setSessionTermination(
    researchSessionId: string,
    status: Extract<ResearchSessionStatus, 'blocked' | 'completed' | 'partial' | 'cancelled'>,
    reason: string,
  ): Promise<boolean>;
  /** BEV-375：强制收口曾发生的持久化标记——session 仍 active，只写 termination_reason */
  markForcedClosure(researchSessionId: string, dimension: string): Promise<void>;
  /**
   * P0-4a（BEV-368 §8.5）：submit_answer 落 answer_pending 的原子落点——同一 UPDATE 里
   * 附带写 submission_origin，取代 loopLand.ts landSubmitAnswer 原先调用的通用
   * setSessionStatusV2('answer_pending')。见 persistence/registrySessionStore.ts
   * markAnswerPending 的头注释（两个字段必须在进入 answer_pending 前完成持久化）。
   *
   * P0-3：第三个可选参数——模型随 submit_answer 提交的 Evidence Assessment 判定
   * sufficient_* 时，随本次 UPDATE 原子落 closureReason=semantic_sufficient（COALESCE，
   * 不覆盖 Guard 已落的机械维度）。
   */
  markAnswerPending(
    researchSessionId: string,
    submissionOrigin: SubmissionOrigin,
    closureReason?: ClosureReason,
  ): Promise<boolean>;
  // P0-3（BEV-368 §8.5 落库路径之二）：markSemanticSufficientClosure 已在 ToolExecutorRegistryDeps
  // 声明为可选字段，本接口通过 extends 继承，不在此重复声明。
  /**
   * BEV-368 P0-1：系统代提交（连续收口失败升级 / ProtocolValidationError 带证据降级）拼
   * answerDraft 时取全部 citable 候选（按 aliasOrdinal 升序，见 persistence/registryAttemptStore.ts
   * citableCandidatesForSession 的 ORDER BY），与 loopGuard 判定 no_usable_evidence 复用同一
   * 查询，避免两处各写一份"何为可用证据"。
   */
  citableCandidatesForSession(researchSessionId: string): Promise<SearchCandidateRecord[]>;
  /**
   * 阶段 2（方案 §3.3）：别名序号 → 产出它的取证轮次，供 Evidence Revision 把可引用别名切成
   * 「同一轮产出的一批」（persistence/registryAttemptStore.ts candidateAcquisitionTurns）。
   * 可选——未接线时全部候选退化成单个 revision，**当前 revision 的 id 不变**（id 不含轮次），
   * 触发与幂等语义因此不受影响，只有中间链路与 sourceTurnIds 降级，见 research/evidenceRevision.ts。
   */
  candidateAcquisitionTurns?(researchSessionId: string): Promise<Map<number, number>>;
}

export interface ResearcherLoopDeps {
  repository: AgentRepository;
  registry: ResearcherLoopRegistryDeps;
  transcript: ResearchTranscriptPort;
  toolExecutor: ToolExecutorDeps;
  /**
   * Evidence Decision Policy（Trace/UI 沿用 Sufficiency Gate 名称）：研究状态机的正式环节，
   * 生产装配恒注入（见 appEntryV2Assembly.ts）。类型上仍是可选——未注入时每一轮都判不了证据，
   * Policy 按「这批证据评不了」走换向/确定性收口，不会有第二条决策通道。
   */
  sufficiencyGate?: SufficiencyGateService;
  /**
   * WP-13（§3.6 第 3 条路径）：可选 Action Resolver。只在意图无法确定性映射或首次 no-revision
   * 换向时被问一次；未装配时研究环按既有降级收口。
   */
  actionResolver?: ActionResolverService;
  /**
   * 阶段 5（§3.7）：Coverage Policy 展开 required unit 时的书结构取数口。缺省走
   * tools/coverageBooks.ts 的真实 loadStructure（与 bootstrap 同源），测试注入内存桩。
   */
  coverageStructure?: (bookId: string) => Promise<BookStructure | null>;
  eventSink: AgentEventSink;
  guard: LoopGuard;
  now: () => string;
}

/** landTurn/mainLoop 共用的最小上下文：一次 run()/resume() 调用内恒定 */
export interface LoopCtx {
  deps: ResearcherLoopDeps;
  signal: AbortSignal;
  task: FrozenTask;
}

/**
 * 阶段 1（方案 §3.6）：实际工具动作的结构化来源。定义已随 WP-10 下沉到 protocol/registry.ts
 * ——它要随 TranscriptToolCall.acquisition 一起落库并被协议校验，只能住在协议层；本文件顶部
 * 已转出（`export type { AcquisitionOrigin }`），保持研究环侧「动作契约从 loopTypes 取」的
 * 既有 import 形状。
 */

/**
 * 一次待执行的取证动作（§3.6）。Policy 只产出取证**意图**（research/researchAgentPolicy.ts 的
 * PolicyAcquisitionIntent），Runtime 经工具门禁、来源约束与预算校验后才落成本结构。
 *
 * 与方案原文的一处收窄：`gapId` 是可选的。种子/bootstrap 轮的动作服务整个 scope 而不是某个
 * canonical gap，用空串占位会让下游无法区分「有 gap」与「无 gap」。
 *
 * actionKey 是「已消费/已失败动作禁止重放」（§3.1 迁移优先级 6）的键，一律由
 * research/actionId.ts acquisitionActionKey 派生，不允许调用方自造。
 */
export interface AcquisitionAction {
  origin: AcquisitionOrigin;
  gapId?: string;
  tool: 'search_books' | 'search_web' | 'read_page';
  input: Record<string, unknown>;
  actionKey: string;
}

/**
 * 取证动作的唯一构造入口：actionKey 在这里算，调用方只给 origin/gap/工具/参数。
 * 走一个工厂而不是各处手拼，是为了保证「同参数跨路径同键」——恢复时认不认得出同一个动作，
 * 全靠这一点。
 */
export function acquisitionActionOf(action: {
  origin: AcquisitionOrigin;
  gapId?: string;
  tool: AcquisitionAction['tool'];
  input: Record<string, unknown>;
}): AcquisitionAction {
  return {
    origin: action.origin,
    ...(action.gapId ? { gapId: action.gapId } : {}),
    tool: action.tool,
    input: action.input,
    actionKey: acquisitionActionKey(action.tool, action.input),
  };
}

/**
 * AcquisitionAction → 落 transcript 的工具调用。origin/gapId/actionKey 挂在 acquisition 元信息上，
 * **不进 input**：input 必须与模型自己调用同一工具时逐字相同，否则同一个动作会因为 Runtime
 * 夹带的记账字段而算出不同的 actionKey / actionId。
 */
export function acquisitionToolCall(action: AcquisitionAction, toolUseId: string): TranscriptToolCall {
  return {
    toolUseId,
    tool: action.tool,
    input: action.input,
    acquisition: {
      origin: action.origin,
      ...(action.gapId ? { gapId: action.gapId } : {}),
      actionKey: action.actionKey,
    },
  };
}

/**
 * 系统代提交（loopDriver.ts systemForcedSubmit）的确定性 toolUseId 常量——放在本文件（而不是
 * loopDriver.ts）是因为 loopLand.ts 的 landSubmitAnswer 也要读它来判定 submissionOrigin
 * （P0-4a），loopDriver.ts 反过来 import landTurn，本文件是两者共同的上游，避免循环 import。
 */
export const SYSTEM_FORCED_SUBMIT_TOOL_USE_ID = 'system_forced_submit';

/**
 * WP-13（§3.8 退出矩阵）：Policy 判足 / guard 收口后由 Runtime 直接组装的 submit_answer 的
 * 确定性 toolUseId——submissionOrigin='evidence_agent' 的唯一识别标志（loopLand.landSubmitAnswer
 * 与 loopDriver.inferSubmissionOriginFromTranscript 都据它判定）。同 SYSTEM_FORCED_SUBMIT_TOOL_USE_ID
 * 住在本文件的理由：loopDriver 与 loopLand 的共同上游。
 */
export const EVIDENCE_AGENT_SUBMIT_TOOL_USE_ID = 'evidence_agent_submit';

/**
 * evidence_agent 出口的 answerDraft 占位。研究环 WP-13 起**不产出草稿**（§3.11：answerDraft 只
 * 由唯一的 Compose/Packager 生成），但 submit_answer 参数与 ResearcherLoopOutcome 的协议校验都
 * 要求 answerDraft 是非空字符串，故留一句说明性占位：它不进提示词（answerActorsV2 对
 * evidence_agent 出口不传 notes），也不会成为终稿——compose 失败时链路走既有
 * compose_unavailable → 证据摘要兜底，不会把这句话发布给用户。
 */
export const EVIDENCE_AGENT_DRAFT_PLACEHOLDER = '（研究环不产出草稿，终稿由净室成文环节依据结构化研究结果与证据生成）';

/**
 * submit_answer 的 toolUseId → 产物出身（§3.8 submissionOrigin）。两个确定性常量各自对应一条
 * 代码组装路径，其余（模型自己调 submit_answer）恒是旧 Researcher。落地时（loopLand）与恢复
 * 时（loopDriver.inferSubmissionOriginFromTranscript）共用这一份映射，不各写一遍。
 */
export function submissionOriginForToolUseId(toolUseId: string): SubmissionOrigin {
  if (toolUseId === SYSTEM_FORCED_SUBMIT_TOOL_USE_ID) return 'system_fallback';
  if (toolUseId === EVIDENCE_AGENT_SUBMIT_TOOL_USE_ID) return 'evidence_agent';
  return 'legacy_researcher';
}
