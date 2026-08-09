/**
 * research/loopTypes.ts — Researcher Loop 驱动器依赖类型（BEV-372）
 *
 * 从 loopDriver.ts 拆出：loopDriver.ts（编排）与 loopLand.ts（单轮落地）互相需要对方的
 * 依赖形状，共用类型放这里可避免两个实现文件产生循环 import。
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
  ResearcherCallService,
} from '../services';
import type { ToolExecutorDeps, ToolExecutorRegistryDeps } from './toolExecutor';
import type { SufficiencyGateService } from './sufficiencyGate';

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
  call: ResearcherCallService;
  /** 条件式 Gate；缺省时完整保留既有 Researcher Loop 行为。 */
  sufficiencyGate?: SufficiencyGateService;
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
