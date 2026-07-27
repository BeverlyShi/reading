/**
 * research/loopTypes.ts — Researcher Loop 驱动器依赖类型（BEV-372）
 *
 * 从 loopDriver.ts 拆出：loopDriver.ts（编排）与 loopLand.ts（单轮落地）互相需要对方的
 * 依赖形状，共用类型放这里可避免两个实现文件产生循环 import。
 */
import type {
  FrozenTask,
  ProbeDecision,
  ResearchBudgetState,
  ResearchSessionStatus,
  ResearchSessionV2,
  ResearchSessionV2Init,
} from '../protocol';
import type {
  AgentEventSink,
  AgentRepository,
  ResearchTranscriptPort,
  ResearcherCallService,
} from '../services';
import type { ToolExecutorDeps, ToolExecutorRegistryDeps } from './toolExecutor';

/** guard.check 的裁决：'continue' 正常；'force_closure' 换收口工具集；blocked 直接终止研究 */
export type LoopGuardVerdict =
  | 'continue'
  | 'force_closure'
  | { blocked: { reasonCode: string; message: string } };

/**
 * BEV-375 的钩子：本 issue 只定义接口 + 默认永续实现（见 loopDriver.ts 的 neverStopGuard）。
 * turnCount/budget 取自 deriveBudgetState；lastTurnNewCandidates 是上一轮新登记候选数，
 * 供未来的停滞检测使用，本 issue 的默认实现不读它。
 */
export interface LoopGuard {
  check(stats: {
    turnCount: number;
    budget: ResearchBudgetState;
    lastTurnNewCandidates: number;
  }): LoopGuardVerdict;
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
}

export interface ResearcherLoopDeps {
  repository: AgentRepository;
  registry: ResearcherLoopRegistryDeps;
  transcript: ResearchTranscriptPort;
  toolExecutor: ToolExecutorDeps;
  call: ResearcherCallService;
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
