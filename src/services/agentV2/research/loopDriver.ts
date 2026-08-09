/**
 * research/loopDriver.ts — Researcher Loop 驱动器（BEV-372）
 *
 * 工具协议、轮次幂等、终止语义的编排层。真正的单轮落地在 loopLand.ts（landTurn），
 * 模型调用+归一在 loopTurn.ts（callResearcherTurn），消息组装/结果渲染在 loopMessages.ts，
 * 依赖形状在 loopTypes.ts——本文件只剩 run()/resume()/cancel() 与主循环编排本身。
 *
 * 阶段 1（方案 §五-阶段1 第 5-6 项）起，本文件是 Research Agent Runtime 的 facade：状态迁移
 * 决策全部来自 research/researchAgentPolicy.ts 的纯函数，Policy 的输入由 research/loopPhases.ts
 * 从持久化事实构造，本文件只负责 IO 与执行。主循环的相位划分见下方「Research Agent Runtime」
 * 分节注释。
 *
 * WP-13（§五-阶段4 第 1/2/6/7 项）起有**两条通道**，由会话级判据 legacyResearcherChannel 决定：
 *  - Policy 驱动通道（Gate 可用，即 relevance + 目标资源语言唯一可判）：一轮 = 取证 → Gate →
 *    直接映射下一批动作，判足/收口由 Runtime 自己组装 submit_answer 出口（submissionOrigin=
 *    'evidence_agent'），全程零 Researcher 模型调用；映射不出动作或首次 no-revision 时才问一次
 *    可选 Action Resolver（至多一次换向）。
 *  - 旧 Researcher 通道（Gate 未装配 / 契约没有已消解问题）：行为与阶段 3 逐字相同。
 *    阶段 5 起 coverage 与「语言判不出」的会话都已改走 Policy 通道（复合 Gate + 宽松语言模式），
 *    这条通道只剩上述两个可达面，等阶段 6 一并删除。
 *
 * 阶段 5（§3.7）在 Policy 通道内增加一条正交的判定：coverage 会话的完成 = Semantic Gate 通过
 * AND Coverage Policy Gate 通过（后者纯代码，见 research/coveragePolicy.ts）；语义已足但遍历
 * 未完时，本轮由「未覆盖单元」确定性驱动下一次取证（origin='coverage_policy'）。
 *
 * 幂等锚点：每轮模型调用套 runIdempotentOperation，operationId 用 `researcher:<sessionId>:
 * <turnIndex>` 前缀区分（自身已保证跨轮唯一，不依赖 phase 字段做区分），phase 复用既有的
 * 'research'（AgentPhase 是关闭的四元 union，新增字面量会牵连 protocol/shared.ts 等清单外
 * 文件；phase 只是 agent_operations 表的展示性列，不参与 claim/complete 的唯一性判定，
 * 复用是零风险的等价选择——见 BEV-372 实现报告的偏离说明）。
 *
 * 崩溃恢复：run() 与 resume() 对同一会话收敛到同一状态——run() 内部创建会话/落种子轮都走
 * 幂等写入（ON CONFLICT DO NOTHING / upsert），故 run() 本身天然可重放；resume() 面向「只有
 * researchSessionId、没有原始 investigate 决策」的重启场景，靠 registryRecovery.locateResumePoint
 * 定位续跑点。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  TRACE_SCHEMA_VERSION_V2,
  aliasFor,
  closureReasonForGuardDimension,
  parseRef,
  assertResearcherAssistantTurn,
  assertSubmitAnswerArgs,
  type CitationQuote,
  type EvidenceAssessment,
  type GateAssessmentRecord,
  type PackageTrigger,
  type ResearchAgentTracePhase,
  type ResearchBudgetState,
  type ResearchProgress,
  type ResearchSessionV2,
  type ResearcherAssistantTurn,
  type ResearcherLoopOutcome,
  type SearchCandidateRecord,
  type SubmissionOrigin,
  type TaskContract,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { isAbortError, type LlmMessage } from '../../llm/types';
import { emitRuntimeEvent } from '../runtimeEvents';
import { runIdempotentOperation } from '../operation';
import {
  researchPromptBudgetTraceEnabled, traceV2ResearchPromptBudget, traceV2SufficiencyGate,
  traceV2SufficiencyGateSkipped,
  type ResearchPromptBudgetTraceInfo,
} from '../traceAdapter';
import { estimateMessagesTokens, sliceByCodePoints } from '../tokens';
import { MIN_VERIFIABLE_QUOTE_CHARS, normalizedLengthOf } from './quoteVerification';
import { COVERAGE_SEARCH_CALLS_BUDGET, DEFAULT_RESEARCH_BUDGET, SINGLE_POINT_SEARCH_CALLS_BUDGET } from './limits';
import { forcedClosureTools, researchPhaseTools } from './toolDefinitions';
import { FORCED_CLOSURE_MAX_TOKENS } from './researcherCall';
import { assembleMessages, buildCanonicalProgressMessage } from './loopMessages';
import { callResearcherTurn } from './loopTurn';
import { landTurn, scopeLabelsOf } from './loopLand';
import { researchOutcomeFromSession } from './researchOutcome';
import {
  allRemainingGapsBlocked,
  applyGateAssessment,
  canonicalProgressSnapshotOf,
  deriveResearchProgress,
  gapAcquisitionTurnsOf,
  type CanonicalProgressSnapshot,
} from './researchProgress';
import { locateResumePoint } from './registryRecovery';
import { groupCoverageRefs, resolveCoverageScope } from './tools/coverageBooks';
import {
  coveragePolicyPassed,
  coverageSnapshotOf,
  deriveCoverageUnits,
  nextCoverageUnits,
  type CoverageSnapshot,
  type CoverageUnit,
} from './coveragePolicy';
import { isQueryLanguageMismatch } from './tools/queryLanguage';
import { allSourcesExhausted } from './tools/toolGate';
import {
  acquisitionCallsFor,
  acquisitionCallsFromGate,
  buildSufficientAssessment,
  contractSearchTemplate,
  deriveSufficiencyCheckpoint,
  gateAssessmentRecordOf,
  resourceLanguageOf,
  sufficiencyGateApplicable,
  type SufficiencyCheckpoint,
  type SufficiencyCheckpointOutcome,
} from './sufficiencyCheckpoint';
import {
  parseActionResolverAction,
  type ActionResolverCause,
  type ActionResolverInput,
} from './actionResolver';
import {
  latestEvidenceRevision,
  taskContractHashOf,
  type EvidenceRevision,
} from './evidenceRevision';
import {
  assertSufficiencyGateResultShape,
  parseSufficiencyGateResult,
  type SufficiencyGateResult,
} from './sufficiencyGate';
import {
  EVIDENCE_AGENT_DRAFT_PLACEHOLDER,
  EVIDENCE_AGENT_SUBMIT_TOOL_USE_ID,
  SYSTEM_FORCED_SUBMIT_TOOL_USE_ID,
  acquisitionActionOf,
  acquisitionToolCall,
  submissionOriginForToolUseId,
  type AcquisitionOrigin,
  type LoopCtx,
  type LoopGuard,
  type ResearcherLoopDeps,
  type ResumeLoopInput,
  type RunLoopInput,
} from './loopTypes';
import {
  MAX_RESOLVER_REDIRECTS,
  classifyNoRevision,
  closeFromLatestAssessment,
  decidePrecheck,
  routeAfterAssessment,
  type PolicyAssessment,
  type ResearchExit,
  type ResearchLoopSnapshot,
} from './researchAgentPolicy';
import {
  blockedReasonCodeForStopReason,
  guardDimensionForStopReason,
  type GuardClosureDimension,
  type ResearchStopReason,
} from './researchStopReason';
import {
  acquisitionTurnCountOf,
  buildLoopSnapshot,
  citableCountsByTurn,
  consumedActionKeysOf,
  consumedQueriesOf,
  forcedClosureDimensionOf,
  guardDecisionOf,
  noRevisionAcquisitionOutcomeOf,
  noRevisionOutcomeOf,
  policyAssessmentOf,
  type GuardDecision,
} from './loopPhases';

export type {
  LoopGuard,
  LoopGuardVerdict,
  ResearcherLoopDeps,
  ResearcherLoopRegistryDeps,
  ResumeLoopInput,
  RunLoopInput,
} from './loopTypes';

export interface ResearcherLoopService {
  /** 新研究：Turn 0 登记 begin_research（coverage 同轮代码 bootstrap），再由 Researcher 进入主循环 */
  run(input: RunLoopInput): Promise<ResearcherLoopOutcome>;
  /** 恢复：只凭 researchSessionId + 持久化事实续跑，不需要原始 investigate 决策 */
  resume(input: ResumeLoopInput): Promise<ResearcherLoopOutcome>;
  /** 幂等：active/answer_pending → cancelled；已终态不动 */
  cancel(researchSessionId: string): Promise<void>;
  /**
   * BEV-376：该任务是否已存在 v2 研究会话（任意状态，含终态）。供 workflowActors.ts 的
   * research actor 决定 run（首次）还是 resume（续跑）——run() 内部虽然"天然可重放"
   * （见头注释），但它不检查会话当前状态就直接从 turn 0 语义继续，遇到已终态/已进入
   * answer_pending 的会话会误判；resume() 靠 locateResumePoint 正确处理这些分支，
   * 存在会话时必须走 resume，不能无脑复用 run。
   */
  findSession(taskId: string): Promise<{ researchSessionId: string } | null>;
}

/** 默认永续实现——guard 恒放行，收口只能靠模型自己 submit_answer。生产装配用 research/loopGuard.ts 的 createLoopGuard */
export const neverStopGuard: LoopGuard = { check: () => 'continue' };

/** blocked 落库的 termination_reason 编码：JSON，供 resume() 还原完整 reasonCode/message（BEV-375） */
function encodeBlockedReason(reasonCode: string, message: string): string {
  return JSON.stringify({ reasonCode, message });
}

function decodeBlockedReason(reason: string | undefined): { reasonCode: string; message: string } | null {
  if (!reason) return null;
  try {
    const parsed = JSON.parse(reason) as { reasonCode?: unknown; message?: unknown };
    if (typeof parsed.reasonCode === 'string' && typeof parsed.message === 'string') {
      return { reasonCode: parsed.reasonCode, message: parsed.message };
    }
  } catch {
    // 非 JSON（如从未真正走过 setSessionTermination 的旧数据）——调用方回退通用文案
  }
  return null;
}

const BEGIN_RESEARCH_TOOL_USE_ID = 'tu-begin-research';
const SUBMIT_ANSWER_TOOL_CHOICE = { type: 'function' as const, function: { name: 'submit_answer' } };
/** Runtime 合成首搜的确定性 toolUseId（同一会话重放恒同值，见 bootstrapSearchCall） */
const RUNTIME_BOOTSTRAP_SEARCH_TOOL_USE_ID = 'tu-bootstrap-search';
/**
 * 阶段 5（§3.7）：一轮最多推进几个遍历单元。补搜预算本就只有
 * COVERAGE_SEARCH_CALLS_BUDGET（4 次，见 limits.ts），一轮铺开全部单元会一次烧光预算、
 * 且拿不到「补完一批再看语义」的中间判定；2 个是「有推进、不失控」的确定性折中。
 */
const COVERAGE_TRAVERSAL_UNITS_PER_TURN = 2;

/**
 * 本会话是否只能走旧 Researcher 通道。判据复用 sufficiencyCheckpoint 的
 * sufficiencyGateApplicable（不写第二份）。
 *
 * 阶段 5 之后它只剩两个可达面：
 *  1. `deps.sufficiencyGate` 未装配——只发生在没有接 Gate 的测试装配上（生产装配恒装配，
 *     见 appEntryV2Assembly.ts）；
 *  2. 冻结契约里没有 resolvedQuestion——Probe 的 begin_research 必填该字段（normalize.ts
 *     缺失即协议错误），因此只可能来自协议早于该约束的历史会话恢复。
 *
 * coverage 会话与「目标资源语言判不出」的会话都已切到 Policy 通道（前者由复合 Gate 驱动，
 * 后者按宽松模式判语言）。**阶段 6 删除本函数与它守护的全部旧通道分支时，只需先确认这两个
 * 可达面：给测试装配补 Gate、给历史会话恢复留一条确定性收口。**
 */
function legacyResearcherChannel(deps: ResearcherLoopDeps, session: ResearchSessionV2): boolean {
  return !deps.sufficiencyGate || !sufficiencyGateApplicable(session);
}

/** BEV-376：导出供 workflowActors.ts 的 research actor 在没有会话时按同一规则拼出会话 id */
export function researchSessionIdFor(taskId: string): string {
  return `research:${taskId}`;
}

function contractFromDecision(decision: RunLoopInput['decision']): TaskContract {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: decision.resolvedQuestion,
    resolvedScope: decision.resolvedScope,
    sourceConstraint: decision.sourceConstraint,
    // BEV-360：probe 提取的题面作答要求进入冻结契约（此前恒空数组）
    answerRequirements: decision.answerRequirements ?? [],
    evidenceGoal: decision.evidenceGoal ?? 'relevance',
    // 延迟优化：单点题复杂度分级进入冻结契约；normalize.ts 已把 coverage 任务的 complexity
    // 恒滤为 undefined，这里直接透传不再重复判断。
    ...(decision.complexity ? { complexity: decision.complexity } : {}),
  };
}

/**
 * begin_research 首轮工具调用的「原始 input 重构」：从归一后的决策字段反推出工具参数形状。
 * #10 起按扁平的 refs / sourceMode 重构——这条 assistant 消息会回灌给 Researcher，参数形状
 * 必须与模型实际看到的 Tool Definition 一致，不能再展示已经废弃的嵌套字段。
 */
function reconstructBeginResearchInput(decision: RunLoopInput['decision']): Record<string, unknown> {
  const refs = decision.resolvedScope.status === 'resolved'
    ? decision.resolvedScope.targets.map(t => t.ref)
    : [];
  return {
    resolvedQuestion: decision.resolvedQuestion,
    refs,
    sourceMode: decision.sourceConstraint.mode,
    evidenceGoal: decision.evidenceGoal ?? 'relevance',
    ...(decision.initialAssessment ? { assessment: decision.initialAssessment } : {}),
    ...(decision.complexity ? { complexity: decision.complexity } : {}),
  };
}

function researchActionInput(input: Record<string, unknown>): Record<string, unknown> {
  const { assessment: _legacyAssessment, ...action } = input;
  return action;
}

function summarizeScope(contract: TaskContract): string {
  const labels = scopeLabelsOf(contract.resolvedScope);
  return labels.length > 0 ? labels.join('、') : '不限定';
}

/**
 * P0-2：会话创建时一次性回填目标书语言，冻结进 contract.resourceLanguages——之后随会话
 * 全程不变，不逐轮重查（同 resolveCoverageScope 的「创建时定死」取舍）。只对
 * resolvedScope.status==='resolved' 的书/章节目标生效；无目标或全部回填失败（未知语言）时
 * 原样返回不改变引用，配合调用方 `contract !== initialContract` 的落库判定。
 */
async function attachResourceLanguages(
  contract: TaskContract,
  loadBookLanguages: (bookIds: string[]) => Promise<Record<string, 'zh' | 'en'>>,
): Promise<TaskContract> {
  if (contract.resolvedScope.status !== 'resolved') return contract;
  const bookIds = new Set<string>();
  for (const target of contract.resolvedScope.targets) {
    const parsed = parseRef(target.ref);
    if (parsed && (parsed.kind === 'book' || parsed.kind === 'chapter')) bookIds.add(parsed.id);
  }
  if (bookIds.size === 0) return contract;
  const languages = await loadBookLanguages([...bookIds]);
  if (Object.keys(languages).length === 0) return contract;
  return { ...contract, resourceLanguages: languages };
}

async function cancelDueToAbort(
  deps: ResearcherLoopDeps,
  researchSessionId: string,
): Promise<ResearcherLoopOutcome> {
  await deps.registry.setSessionStatusV2(researchSessionId, 'cancelled');
  return { kind: 'cancelled', researchSessionId };
}

// ── P0-1：收口失败升级为系统代提交（BEV-368 事故 A）───────────────────────────
//
// forced 轮换了工具集+named toolChoice 仍拦不住模型（P0-2 已经保证不服从的调用不会被执行），
// 但如果模型不配合，继续调用模型只会重复支付大上下文成本。首次 forced 轮被
// research_closure_only 拒绝后，下一循环不再问模型，代码自己拼一个 partial 答案提交，
// 让已检索到的 citable 证据不被无谓丢弃，走正常的 answerGate→review 收口链路。

/** 首次 forced 收口失败后，下一循环即升级为系统代提交。 */
const CONSECUTIVE_CLOSURE_FAILURE_ESCALATION_THRESHOLD = 1;
const SYSTEM_FORCED_SUBMIT_CANDIDATE_LIMIT = 8;
const SYSTEM_FORCED_SUBMIT_SNIPPET_MAX_CHARS = 200;
const SYSTEM_FORCED_SUBMIT_PREAMBLE = '研究环未能正常收口，以下为已检索到的相关证据要点：';
/**
 * 系统代提交的样板 limitation——纯过程叙事（"强制收口未获模型配合""未经模型综合"），
 * 不是内容性缺口。这里的 partial + 该 limitation 只是为了满足 answerGate 机械层
 * "partial 必须非空 limitations" 的落库前置要求，不代表这句话可以进入用户可见的终稿：
 * answerActorsV2.ts 把 notes.limitations 传给 compose 前会过滤掉它（见该文件
 * filterSystemForcedLimitation），compose 自己依据证据重判 coverage/limitations
 * （composeServiceV2.ts 规则 5），不会照抄这句样板文案。export 供 answerActorsV2.ts 引用比对。
 */
export const SYSTEM_FORCED_SUBMIT_LIMITATION =
  '研究环强制收口未获模型配合，本回答由系统基于已检索证据自动汇总，未经模型综合';

type AssistantTranscriptEntry = Extract<TranscriptEntry, { kind: 'assistant' }>;
type ToolResultTranscriptEntry = Extract<TranscriptEntry, { kind: 'tool_result' }>;

/**
 * 某一轮是否是「收口失败轮」：assistant 有工具调用、且这一轮全部工具调用都已落
 * research_closure_only 拒绝（P0-2 落地的唯一路径）。转译请求尚未写完 tool_result 时
 * （resultCount 不全）判 false——不能把「还没写完」误判成「失败」。
 */
function isClosureFailureTurn(transcript: TranscriptEntry[], turnIndex: number): boolean {
  const assistant = transcript.find(
    (e): e is AssistantTranscriptEntry => e.kind === 'assistant' && e.turnIndex === turnIndex,
  );
  if (!assistant || assistant.toolCalls.length === 0) return false;
  const results = transcript.filter(
    (e): e is ToolResultTranscriptEntry => e.kind === 'tool_result' && e.turnIndex === turnIndex,
  );
  if (results.length !== assistant.toolCalls.length) return false;
  return results.every(r => r.errorCode === 'research_closure_only');
}

/**
 * 从持久化 transcript 派生「当前连续收口失败轮数」（不用内存计数器——与 loopGuard.ts 头注释
 * 同一条幂等哲学：跨进程重启后这个判定天然不归零）。turnCount 是「已经跑完的轮数」，故最近
 * 一轮的 turnIndex = turnCount-1，往前数直到遇到第一个不是收口失败的轮次。
 */
function consecutiveClosureFailures(transcript: TranscriptEntry[], turnCount: number): number {
  let n = 0;
  for (let t = turnCount - 1; t >= 0; t -= 1) {
    if (!isClosureFailureTurn(transcript, t)) break;
    n += 1;
  }
  return n;
}

/**
 * 系统代提交里「一条候选的引文文本」的唯一口径：按码点截断，不切开代理对（裸 slice 会在
 * emoji/增补平面字符处留下孤立高位代理，让引文与原文归一化比对失配）。
 */
function forcedSubmitQuoteOf(candidate: SearchCandidateRecord): string {
  return sliceByCodePoints(candidate.snippet, SYSTEM_FORCED_SUBMIT_SNIPPET_MAX_CHARS);
}

/**
 * 只保留「截断后仍够得上验真下限」且「不是结构占位样本」的候选：
 *  - 验真下限：这份草稿的引文依据就是截断后的 snippet，归一化长度 < MIN_VERIFIABLE_QUOTE_CHARS
 *    的候选送进 answerGate 必吃 quote_too_short，白付一次 repair（甚至把整份代提交拖成
 *    fallback）。用与 quoteVerification 同源的尺子在拼装时就滤掉。
 *  - 结构占位样本（P0-1）：coverage 骨架逐章条目（reason='skeleton_first_paragraph'，
 *    claimCandidateForResult 登记时打上 sourceFacts.structuralSample）只是章节标题 + 随机
 *    首段，不是能支撑事实性主张的正文证据，系统兜底不得拿它拼答案。不含 resultsFromRead
 *    产出的 reason='structural_sample' 真实正文截断读取——那类候选的 snippet 是实打实的
 *    章节正文，仍可作为兜底证据（否则低信息量目录降级分支的书籍会因候选全部被滤空而
 *    产出空 draft）。
 */
function eligibleForcedSubmitCandidates(candidates: SearchCandidateRecord[]): SearchCandidateRecord[] {
  return candidates.filter(
    c => !c.sourceFacts.structuralSample
      && normalizedLengthOf(forcedSubmitQuoteOf(c)) >= MIN_VERIFIABLE_QUOTE_CHARS,
  );
}

function buildSystemForcedAnswerDraft(candidates: SearchCandidateRecord[]): string {
  const lines = [SYSTEM_FORCED_SUBMIT_PREAMBLE];
  for (const candidate of candidates) {
    lines.push(`- ${forcedSubmitQuoteOf(candidate)} [[cite:${aliasFor(candidate.aliasOrdinal)}]]`);
  }
  return lines.join('\n');
}

/**
 * BEV-378 P0：系统代提交的引文依据。这份草稿的每一行**就是**候选 snippet 逐字罗列，所以引文
 * 依据取同一段截断文本即可——与 buildSystemForcedAnswerDraft 共用 forcedSubmitQuoteOf（此前
 * 是各自 slice 同一个常量，靠注释约定同步），否则引文比正文长/短都会让验真对不上。这条路径
 * 不经模型，天然逐字，验真恒通过。
 */
function buildSystemForcedCitationQuotes(candidates: SearchCandidateRecord[]): CitationQuote[] {
  return candidates.map(candidate => ({
    alias: aliasFor(candidate.aliasOrdinal),
    quote: forcedSubmitQuoteOf(candidate),
  }));
}

/**
 * 系统代提交：纯代码拼 submit_answer 参数，复用 landTurn 的 landSubmitAnswer 落地路径
 * （置 answer_pending、emit research_answer_pending），答案走正常的 answerGate→review 链，
 * 不破坏引用晋升/终态迁移的既有不变量。toolUseId 用确定性常量——同一轮崩溃重放时
 * upsertTranscriptEntry 按 (session, turn, ordinal) 覆盖为同值，天然幂等。
 */
async function systemForcedSubmit(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  turnIndex: number,
  /**
   * WP-12（§3.8 退出矩阵）：代提交是为什么发生的——协议/基础设施失败兜底
   * （protocol_fallback），还是收口失败升级（guard_limit）。它与 submissionOrigin
   * （恒 system_fallback）正交，调用点自己知道答案，不在这里猜。
   */
  packageTrigger: PackageTrigger,
): Promise<ResearcherLoopOutcome> {
  // 先按验真下限过滤、再取前 N：反过来会让几条过短候选把名额占掉。
  // 过滤后为空时维持现状提交（空 citationQuotes 走 answerGate→fallback，已知非零成本，
  // 但此时本就没有能通过验真的材料，硬塞过短引文只会多烧一次 repair 再落到同一处）。
  const candidates = eligibleForcedSubmitCandidates(
    await ctx.deps.registry.citableCandidatesForSession(session.researchSessionId),
  ).slice(0, SYSTEM_FORCED_SUBMIT_CANDIDATE_LIMIT);
  const submitCall: TranscriptToolCall = {
    toolUseId: SYSTEM_FORCED_SUBMIT_TOOL_USE_ID,
    tool: 'submit_answer',
    input: {
      coverage: 'partial',
      answerDraft: buildSystemForcedAnswerDraft(candidates),
      limitations: [SYSTEM_FORCED_SUBMIT_LIMITATION],
      citationQuotes: buildSystemForcedCitationQuotes(candidates),
    },
  };
  const land = await landTurn({
    ctx,
    session,
    turnIndex,
    fullToolCalls: [submitCall],
    workToolUseIds: new Set([submitCall.toolUseId]),
    packageTrigger,
  });
  if (land.kind === 'continue') {
    // 不应发生：submitCall 恒被 landTurn 识别为 submit_answer 并走 landSubmitAnswer 分支。
    throw new Error('systemForcedSubmit: landTurn 未能收口（不应发生）');
  }
  return land;
}

/**
 * C1-c：研究环单轮 prompt 的分区估算。分区**只按消息位置**切——assembleMessages
 * （loopMessages.ts）恒定产出 [0]=system 提示词、[1]=契约摘要、[2:]=transcript 重放，
 * 这里纯读不写，一个字都不碰那份组装逻辑（前缀稳定性是研究环幂等的地基）。
 */
function researchPromptBudgetOf(messages: LlmMessage[]): ResearchPromptBudgetTraceInfo {
  const systemTokens = estimateMessagesTokens(messages.slice(0, 1));
  const contractTokens = estimateMessagesTokens(messages.slice(1, 2));
  const transcriptTokens = estimateMessagesTokens(messages.slice(2));
  return {
    totalTokens: systemTokens + contractTokens + transcriptTokens,
    systemTokens,
    contractTokens,
    transcriptTokens,
    messageCount: messages.length,
  };
}

/**
 * 阶段 3（§3.5）：canonical progress 的重算。写入者只有受校验的 Gate 判定（transcript 上的
 * GateAssessmentRecord），blocked 只来自结构化执行事实——会话级的目标来源耗尽由 facts 传入，
 * 逐 gap 的尝试上限按已结算的取证轮数判。没有入口清单（begin_research 尚未落地/旧数据不完整）
 * 时返回 undefined，调用方按「还没有 canonical 状态」处理。
 *
 * `pendingGateAssessment` 是本轮刚判出、尚未落 transcript 的那一份：喂给模型的进度消息必须带
 * 上它，否则模型看到的是上一轮的旧状态，又要靠工具结果自己往前推。它同样只是并入同一个
 * 归约器，不走第二套合并规则。
 */
function canonicalSnapshotOf(
  facts: Pick<TurnFacts, 'canonicalProgress' | 'allSourcesExhausted' | 'acquisitionTurnsByGap'
    | 'knownAliasOrdinals' | 'turnIndex'>,
  pendingGateAssessment?: GateAssessmentRecord,
): CanonicalProgressSnapshot | undefined {
  if (!facts.canonicalProgress) return undefined;
  const progress = pendingGateAssessment
    ? applyGateAssessment(facts.canonicalProgress, pendingGateAssessment, facts.knownAliasOrdinals, facts.turnIndex)
    : facts.canonicalProgress;
  return canonicalProgressSnapshotOf(progress, {
    ...(facts.allSourcesExhausted ? { allSourcesExhausted: true } : {}),
    acquisitionTurnsByGap: facts.acquisitionTurnsByGap,
  });
}

type SufficiencyGateOperationOutput =
  | { kind: 'skipped' }
  | { kind: 'judged'; checkpoint: SufficiencyCheckpoint; result: SufficiencyGateResult };

function assertSufficiencyGateOperationOutput(value: unknown): asserts value is SufficiencyGateOperationOutput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolValidationError('SufficiencyGateOperation', 'expected an object');
  }
  const output = value as Partial<SufficiencyGateOperationOutput>;
  if (output.kind === 'skipped') return;
  if (output.kind !== 'judged' || !output.checkpoint || !output.result) {
    throw new ProtocolValidationError('SufficiencyGateOperation', 'invalid operation output');
  }
  if (typeof output.checkpoint.evidenceRevisionId !== 'string' || !output.checkpoint.evidenceRevisionId) {
    throw new ProtocolValidationError('SufficiencyGateOperation', 'evidenceRevisionId must be a non-empty string');
  }
  if (!Array.isArray(output.checkpoint.openRequiredGapIds)
    || !output.checkpoint.canonicalProgress
    || !Array.isArray(output.checkpoint.canonicalProgress.answerDimensions)) {
    throw new ProtocolValidationError('SufficiencyGateOperation', 'canonical progress snapshot is missing');
  }
  assertSufficiencyGateResultShape(output.result);
  parseSufficiencyGateResult(
    output.result,
    output.checkpoint.input,
    output.checkpoint.currentQueriesByGap,
  );
}

// ── Research Agent Runtime：precheck / acquire / assess / recover / exit ────
//
// 方案 §3.2 的 Runtime 分层在阶段 1 的落地形态：本文件只做 IO（读持久化事实、执行动作、
// 落库），「下一步去哪」全部来自 research/researchAgentPolicy.ts 的纯函数——mainLoop 不再
// 自带「是否继续 / 是否收口」的条件推理，Policy 的输入由 research/loopPhases.ts 构造。
//
// 每轮的固定顺序（§3.1 状态迁移优先级）：
//   readTurnFacts   取齐本轮全部持久化事实（含 guard 裁决）
//   planTurn        PRECHECK →（必要时）ASSESS → 按 Policy 路由得出本轮计划
//   mainLoop        执行计划：ACQUIRE（代码合成的检索轮 / 交回 Researcher）或 EXIT；
//                   RECOVER 覆盖协议失败与收口失败两条降级边
//
// 与阶段 0 的唯一行为差异（§五-阶段1 第 5 项、§3.12 故障矩阵第一行）：最后一批新证据产生
// 之后，即使 guard 判定预算/来源耗尽，也必须先执行（或从 operation 恢复）一次 Gate 评估，
// 再按评估结果收口——充分则走正常提交路径（complete），不足才是强制收口的 partial。

/** 每轮开始时一次性读齐的持久化事实。Policy 只吃它派生出的快照，不自己查库。 */
interface TurnFacts {
  /** = budget.turnCount：已跑完的轮数，同时是本轮的 turnIndex */
  turnIndex: number;
  budget: ResearchBudgetState;
  guard: GuardDecision;
  /** 会话上已落的 `forced_closure:<dimension>` 标记（见 loopPhases.forcedClosureDimensionOf） */
  forcedClosure?: GuardClosureDimension;
  allSourcesExhausted: boolean;
  citableCount: number;
  transcript: TranscriptEntry[];
  /** 当前 Evidence Revision（登记簿里一条可引用候选都没有时缺省），见 evidenceRevision.ts */
  revision?: EvidenceRevision;
  /** 冻结契约的确定性哈希，与 revision 一起构成 Gate operation 的幂等键（§3.9） */
  taskContractHash: string;
  /**
   * 阶段 3（§3.5）：本轮开始时的 canonical progress（唯一写入者是受校验的 Gate 判定）。
   * Gate 输入、Researcher 的进度消息、blocked 路由都从它派生，不各自现算（入口清单尚未落地
   * 时缺省）。
   */
  canonicalProgress?: ResearchProgress;
  /** 本轮开始时的 canonical 快照（= canonicalSnapshotOf(facts)，本轮判定尚未并入） */
  canonicalSnapshot?: CanonicalProgressSnapshot;
  /** 已登记别名全集，合并本轮 Gate 判定时复核 supportingAliases 用 */
  knownAliasOrdinals: Set<number>;
  /** 逐 gap 已结算的取证轮数（blocked 事实之一，见 researchProgress.gapAcquisitionTurnsOf） */
  acquisitionTurnsByGap: ReadonlyMap<string, number>;
  /** 逐轮新增可引用别名数（登记簿事实），Policy 的 no-revision streak 判据（§五-阶段3 第 5 项） */
  newCitableCountsByTurn: ReadonlyMap<number, number>;
  /** 本轮是否发 Trace v2 相位事件（恢复后的第一轮不发，见下方「Trace v2」分节的判重策略） */
  emitPhaseTrace: boolean;
  /**
   * 阶段 5（§3.7）：coverage 会话的遍历事实——required unit 展开、逐单元状态快照与政策裁决。
   * relevance 会话恒缺省（deriveCoverageUnits 对非 coverage 目标返回空），因此 relevance 路径
   * 上的每一处判定都与阶段 4 逐字相同。
   */
  coverage?: CoverageFacts;
}

/** 本轮的 Coverage Policy 事实（units 保留成员章节，供合成取证动作用；snapshot 只是投影）。 */
interface CoverageFacts {
  units: CoverageUnit[];
  snapshot: CoverageSnapshot;
  policyPassed: boolean;
  pending: CoverageUnit[];
}

// ── Trace v2：Research Agent 相位事件（§3.10）───────────────────────────────
//
// 通道选择：复用既有的 AgentRuntimeEvent 通道（emitRuntimeEvent → AgentEventSink →
// sinkAgentRuntimeEvent 落 NDJSON），不另开一条 trace sink。相位事件与
// research_turn_started 是同一类「运行时生命周期观测」，同通道才能共用 runId/taskId/
// timestamp 关联与落盘口径，UI/评测也只需认一处；**只发一条**，不双通道各发一份。
// 历史 research_turn_started 语义原样冻结（见 protocol/runtime.ts 该事件注释）。
//
// 判重（§3.9「cached replay 不伪造新的模型调用 Trace」的同一条纪律）：
//  - assessing 与「问模型」那条 acquiring 落在 runIdempotentOperation 的 execute 闭包内，
//    operation 命中缓存（恢复/重放）时天然不发，与 sufficiency_gate_io 逐字同款；
//  - 其余相位无法从持久化事实廉价判重（事件本身不落库，没有「这轮发过没有」的真值），
//    因此 resume() 进入主循环的**第一轮**一律不发——宁可恢复路径少发，不能多发。
//
// 相位事件是纯旁路：不参与任何决策，也不为发事件改变控制流——发射点全部落在既有相位
// 函数的天然边界上。

/** 相位事件的唯一发射口。facts.emitPhaseTrace 为假时静默跳过（恢复首轮）。 */
function emitPhaseStarted(
  ctx: LoopCtx,
  facts: TurnFacts,
  phase: ResearchAgentTracePhase,
  detail: {
    acquisitionIndex?: number;
    evidenceRevisionId?: string;
    acquisitionOrigin?: AcquisitionOrigin;
  } = {},
): void {
  if (!facts.emitPhaseTrace) return;
  emitRuntimeEvent(ctx.deps.eventSink, ctx.task, {
    type: 'research_agent_phase_started',
    traceSchemaVersion: TRACE_SCHEMA_VERSION_V2,
    phase,
    ...detail,
  }, ctx.deps.now);
}

/** 本轮已知的证据身份（真 Evidence Revision，§3.10 目标态字段）。 */
function revisionDetailOf(facts: TurnFacts): { evidenceRevisionId?: string } {
  return facts.revision ? { evidenceRevisionId: facts.revision.id } : {};
}

/**
 * 本轮要问 Researcher 的形态（**只有旧通道会用**，见文件头注释）：
 * - ACQUIRE_EVIDENCE：常规研究轮，全工具面自主取证；
 * - PACKAGE_PARTIAL：强制收口轮，收窄到带收口措辞的 submit_answer。
 *
 * WP-13 删去了 PACKAGE_COMPLETE 形态：判足出口不再问模型，由 Runtime 直接组装
 * （packageDirect），旧的 handoff 消息与 submitAnswerOnlyTools 工具面随之删除。
 *
 * `closure` 表示本轮已被判定必须收口：工具调用一律被 landTurn 拒为 research_closure_only，
 * 并接通 P0-1 的系统代提交升级链——模型若不服从，循环必须有终点。
 */
type ResearcherTurnPlan =
  | { state: 'ACQUIRE_EVIDENCE' }
  | { state: 'PACKAGE_PARTIAL'; closure: GuardClosureDimension };

/**
 * 阶段 3（§3.5）：本轮若真的问过一次 Gate，它的受校验判定随本轮 assistant 记录一起落库
 * （canonical progress 的唯一写入者）。exit 分支不带——那条路径本轮不再写 transcript。
 */
type TurnPlan =
  | { kind: 'exit'; outcome: ResearcherLoopOutcome }
  /** Gate 的下一批取证意图已被确定性映射成工具调用：本轮由代码直接落地，不问模型 */
  | { kind: 'acquire'; calls: TranscriptToolCall[]; gateAssessment?: GateAssessmentRecord }
  | { kind: 'ask_researcher'; researcher: ResearcherTurnPlan; gateAssessment?: GateAssessmentRecord };

function closureOf(plan: ResearcherTurnPlan): GuardClosureDimension | undefined {
  return plan.state === 'ACQUIRE_EVIDENCE' ? undefined : plan.closure;
}

/**
 * WP-12（§3.8 退出矩阵）：本轮计划 → 若以 submit_answer 收场时的 packageTrigger。旧通道的
 * Researcher 在常规轮自主判足提交时是 gate_sufficient，强制收口轮是 guard_limit——这正是
 * 「submissionOrigin 与 packageTrigger 不能混成一个风险信号」要区分开的那一格。
 */
function packageTriggerForPlan(plan: ResearcherTurnPlan): PackageTrigger {
  return plan.state === 'PACKAGE_PARTIAL' ? 'guard_limit' : 'gate_sufficient';
}

/** 「一条 citable 候选都没有」的 blocked 文案，与 loopGuard 的同类判定分工见该文件头注释。 */
const NO_USABLE_EVIDENCE_MESSAGE = '本次研究未能取回任何可引用的材料，无法提交答案。';

async function readTurnFacts(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  emitPhaseTrace: boolean,
): Promise<TurnFacts> {
  const { deps } = ctx;
  const researchSessionId = session.researchSessionId;

  const budget = await deps.registry.deriveBudgetState(researchSessionId);
  const guard = guardDecisionOf(await deps.guard.check({
    researchSessionId,
    turnCount: budget.turnCount,
    budget,
    evidenceGoal: session.contract.evidenceGoal,
    complexity: session.contract.complexity,
  }));
  // forced_closure 标记在模型调用前落库；同一进程靠局部 session，崩溃恢复时由 resume()
  // 重新读取该持久化事实，口径一致。
  const forcedClosure = forcedClosureDimensionOf(session);

  // BEV-386「动作空间坍缩」：guard 未判死时，代码另行判定「继续检索是否必然只换来
  // source_exhausted 拒绝」——书内 scope 全部来源已耗尽 + book_only（search_web 恒被
  // source_forbidden 挡死）时，动作空间已经坍缩到只剩 submit_answer，不必再问模型该不该
  // 继续搜。判定与检索七道闸第 4 道闸同源（见 tools/toolGate.ts allSourcesExhausted 头
  // 注释），只做这一种可完全确定的保守情形；拿不准（非 book_only / 混合 scope）一律不
  // 触发，交给 guard 兜底。每轮重新判定（不缓存），这也是为什么不需要给 turn 0 seed 轮
  // 单独写代码：run() 落完种子轮后调用 mainLoop，第一次迭代天然就会走到这里。
  // 会话已标记 forced 时跳过：再判坍缩只会用 sources_exhausted 覆盖掉原始收口归因
  // （markForcedClosure 是无条件 SET）。
  const collapsed = guard.policy.kind === 'continue' && !forcedClosure
    ? allSourcesExhausted(
        session.contract,
        session.contract.sourceConstraint.mode === 'book_only'
          ? await deps.registry.completedSourceRefs?.(researchSessionId) ?? new Set<string>()
          : new Set<string>(),
      )
    : false;

  const citable = await deps.registry.citableCandidatesForSession(researchSessionId);
  const transcript = await deps.transcript.loadTranscript(researchSessionId);
  // 阶段 2（§3.3）：证据身份改由登记簿的结构化候选派生——search_books/search_web/read_page
  // 任何一个新增可引用别名都会形成新 revision，空结果/被拒/重复命中则沿用上一个。
  const taskContractHash = taskContractHashOf(session.contract);
  const turnByAlias = await deps.registry.candidateAcquisitionTurns?.(researchSessionId);
  const revision = latestEvidenceRevision({
    researchSessionId,
    taskContractHash,
    candidates: citable,
    turnByAlias,
    now: deps.now(),
  });

  const coverage = await coverageFactsOf(deps, session, revision);

  const knownAliasOrdinals = await deps.registry.knownAliasOrdinals?.(researchSessionId) ?? new Set<number>();
  const canonicalProgress = deriveResearchProgress(transcript, knownAliasOrdinals);
  const canonicalFacts = {
    turnIndex: budget.turnCount,
    allSourcesExhausted: collapsed,
    knownAliasOrdinals,
    acquisitionTurnsByGap: gapAcquisitionTurnsOf(transcript),
    ...(canonicalProgress ? { canonicalProgress } : {}),
  };
  const canonicalSnapshot = canonicalSnapshotOf(canonicalFacts);

  return {
    turnIndex: budget.turnCount,
    budget,
    guard,
    ...(forcedClosure ? { forcedClosure } : {}),
    allSourcesExhausted: collapsed,
    citableCount: citable.length,
    transcript,
    ...(revision ? { revision } : {}),
    taskContractHash,
    ...(canonicalProgress ? { canonicalProgress } : {}),
    ...(canonicalSnapshot ? { canonicalSnapshot } : {}),
    knownAliasOrdinals: canonicalFacts.knownAliasOrdinals,
    acquisitionTurnsByGap: canonicalFacts.acquisitionTurnsByGap,
    newCitableCountsByTurn: citableCountsByTurn(citable.map(c => c.aliasOrdinal), turnByAlias),
    emitPhaseTrace,
    ...(coverage ? { coverage } : {}),
  };
}

/**
 * 阶段 5（§3.7）：本轮的 Coverage Policy 事实。非 coverage 会话恒返回 undefined——units 为空
 * 时整套判定不参与路由，relevance 行为零变化。
 *
 * 每轮重新展开而不是缓存在会话上：required unit 是「冻结契约 + 目录结构」的纯函数，重算恒等；
 * 缓存反而要多一份状态去和登记簿对账。展开对整书 coverage 是一次 chapter_chunks 查询
 * （章节列表 scope 连查询都不需要），而 coverage 会话的轮次上限只有个位数。
 */
async function coverageFactsOf(
  deps: ResearcherLoopDeps,
  session: ResearchSessionV2,
  revision: EvidenceRevision | undefined,
): Promise<CoverageFacts | undefined> {
  const units = await deriveCoverageUnits(
    session.contract,
    deps.coverageStructure ? { loadStructure: deps.coverageStructure } : {},
  );
  if (units.length === 0) return undefined;
  const snapshot = coverageSnapshotOf(units, revision?.candidates ?? []);
  return {
    units,
    snapshot,
    policyPassed: coveragePolicyPassed(snapshot),
    pending: nextCoverageUnits(units, snapshot, COVERAGE_TRAVERSAL_UNITS_PER_TURN),
  };
}

/**
 * 事实 → Policy 输入快照。revision 恒是登记簿的客观事实（有可引用证据就有 revision）；
 * `assessmentUnavailable` 是独立的一条事实——Gate 未装配 / checkpoint 不成立 / 判定降级时
 * 本轮不再要求评估这批证据（否则 PRECHECK 原地打转），但不伪装成「没有 revision」：抹掉
 * revision 会让 assessment 的 stale 判定与 Trace 一起失真（§3.6 末段）。
 */
function snapshotOf(
  facts: TurnFacts,
  options: { assessment?: PolicyAssessment; assessmentUnavailable?: boolean } = {},
): ResearchLoopSnapshot {
  const remainingBlocked = facts.canonicalSnapshot && allRemainingGapsBlocked(facts.canonicalSnapshot);
  return buildLoopSnapshot({
    guard: facts.guard.policy,
    ...(facts.forcedClosure ? { forcedClosure: facts.forcedClosure } : {}),
    allSourcesExhausted: facts.allSourcesExhausted,
    hasCitableEvidence: facts.citableCount > 0,
    ...(facts.revision ? { latestRevisionId: facts.revision.id } : {}),
    ...(options.assessment ? { latestAssessment: options.assessment } : {}),
    ...(options.assessmentUnavailable ? { evidenceAssessmentUnavailable: true } : {}),
    // 阶段 3（§3.5 / §五-阶段3 第 5 项）：剩余 required 缺口全部被结构化执行事实判死时，
    // Policy 按 all_remaining_gaps_blocked 收口（有证据 partial / 无证据 blocked）。
    ...(remainingBlocked ? { remainingGapsBlocked: remainingBlocked } : {}),
    transcript: facts.transcript,
    turnCount: facts.budget.turnCount,
    newCitableCountsByTurn: facts.newCitableCountsByTurn,
    // 阶段 5：coverage 事实进 Policy 快照，复合判定因此可纯单元测试（§6.2 工程验收第一条）。
    ...(facts.coverage
      ? {
          coverage: {
            policyPassed: facts.coverage.policyPassed,
            pendingUnitRefs: facts.coverage.pending.map(unit => unit.ref),
          },
        }
      : {}),
  });
}

// ── ASSESS_EVIDENCE ────────────────────────────────────────────────────────

/**
 * 合成动作要过的 Runtime 约束（§3.6：Gate intent 不是工具调用授权）：
 * - pageReadsRemaining：精读快速路径的预算事实，取本轮开头读到的预算快照——与 read_page 自己的
 *   门禁 3 同一口径（tools/readPage.ts），那里是执行时的最终裁决，这里只是不去合成一条注定被拒
 *   的动作；
 * - consumedActionKeys：已经落过结果的动作（WP-10，§3.1 优先级 6）。同一 revision 的 assessment
 *   会被幂等复用，不带这份事实就会把同一条 query 一轮一轮地重发。
 */
function acquisitionConstraintsOf(facts: TurnFacts): {
  pageReadsRemaining: number;
  consumedActionKeys: readonly string[];
} {
  return {
    pageReadsRemaining: facts.budget.limits.pageReads - facts.budget.spentPageReads,
    consumedActionKeys: consumedActionKeysOf(facts.transcript),
  };
}

/**
 * 本 revision 已经判过的批次号（阶段 5）。事实来源是 transcript 上落库的 gateAssessment 记录
 * ——与 canonical 合并读的是同一份事实，不另建状态。relevance 恒空数组（无 batchId）。
 */
function assessedBatchIdsOf(transcript: TranscriptEntry[], evidenceRevisionId: string): string[] {
  const ids: string[] = [];
  for (const entry of transcript) {
    if (entry.kind !== 'assistant' || !entry.gateAssessment) continue;
    if (entry.gateAssessment.evidenceRevisionId !== evidenceRevisionId) continue;
    if (entry.gateAssessment.batchId) ids.push(entry.gateAssessment.batchId);
  }
  return ids;
}

/** 取本轮的 checkpoint（含 coverage 的下一个未判批次）。跳过时带结构化原因，供 Trace 记录。 */
async function deriveCheckpointFor(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  revision: EvidenceRevision,
): Promise<SufficiencyCheckpointOutcome> {
  const transcript = await ctx.deps.transcript.loadTranscript(session.researchSessionId);
  return deriveSufficiencyCheckpoint({
    session,
    transcript,
    revision,
    taskContractHash: facts.taskContractHash,
    registry: ctx.deps.registry,
    ...(facts.allSourcesExhausted ? { allSourcesExhausted: true } : {}),
    assessedBatchIds: assessedBatchIdsOf(transcript, revision.id),
  });
}

type AssessOutcome =
  | {
      kind: 'assessed';
      assessment: PolicyAssessment;
      checkpoint: SufficiencyCheckpoint;
      result: SufficiencyGateResult;
    }
  /** Gate 未装配 / checkpoint 不成立 / 判定失败降级——研究不阻断，回到无 revision 的原判定 */
  | { kind: 'unavailable' }
  | { kind: 'cancelled' };

/**
 * 对当前 Evidence Revision 执行（或从 operation 恢复）一次 Gate 评估。幂等键换成
 * `{evidenceRevisionId, taskContractHash}`（§3.9）：同一批证据跨轮、跨进程只问一次判官——
 * revision id 本身就是从登记簿确定性派生的，崩溃恢复后重算必得同值，命中缓存直接返回，
 * 不伪造第二条 Trace。契约哈希虽已参与 revision id 派生，仍显式写进键里：幂等键的绑定关系
 * 不该依赖另一个函数的内部构成。
 */
async function assessEvidence(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
): Promise<AssessOutcome> {
  const { deps, signal, task } = ctx;
  const researchSessionId = session.researchSessionId;
  const revision = facts.revision;
  if (!deps.sufficiencyGate || !revision) {
    traceV2SufficiencyGateSkipped(researchSessionId, {
      ...(revision ? { evidenceRevisionId: revision.id } : {}),
      reason: !deps.sufficiencyGate ? 'gate_not_configured' : 'no_evidence_revision',
    });
    return { kind: 'unavailable' };
  }

  try {
    // 阶段 5（§3.3/§3.9）：coverage 的幂等键多一段 batchId——`{revisionId, taskContractHash,
    // batchId}` 每格恰好一次模型调用。批次号由「本 revision 已判过哪些批」确定性推进
    // （assessedBatchIdsOf 从 transcript 上的 gateAssessment 记录重建），因此崩溃恢复时算出
    // 的仍是同一批、命中同一个 operation，不会重问判官。relevance 恒无 batchId，
    // operation id 与阶段 4 逐字相同（在途会话恢复不受影响）。
    const checkpointOutcome = await deriveCheckpointFor(ctx, session, facts, revision);
    if (checkpointOutcome.kind === 'skipped') {
      traceV2SufficiencyGateSkipped(researchSessionId, {
        evidenceRevisionId: revision.id,
        reason: checkpointOutcome.reason,
      });
      return { kind: 'unavailable' };
    }
    const derivedCheckpoint = checkpointOutcome.checkpoint;
    const batchSuffix = derivedCheckpoint.batchId ? `:${derivedCheckpoint.batchId}` : '';
    const gateOperationId =
      `sufficiency_gate:${researchSessionId}:${revision.id}:${facts.taskContractHash}${batchSuffix}`;
    const gateOutput = await runIdempotentOperation({
      repository: deps.repository,
      task,
      phase: 'research',
      operationId: gateOperationId,
      attempt: 0,
      recover: true,
      now: deps.now,
      execute: async (): Promise<SufficiencyGateOperationOutput> => {
        // ASSESS_EVIDENCE 相位：只在真的要问判官时发，命中 operation 缓存的恢复路径走不到
        // 这里，天然不会重复发（见「Trace v2」分节的判重策略）。
        emitPhaseStarted(ctx, facts, 'assessing', { evidenceRevisionId: revision.id });
        const checkpoint = derivedCheckpoint;
        const judged = await deps.sufficiencyGate!.judge(checkpoint.input, signal);
        const result = parseSufficiencyGateResult(
          judged,
          checkpoint.input,
          checkpoint.currentQueriesByGap,
        );
        const calls = result.verdict === 'sufficient'
          ? undefined
          : acquisitionCallsFromGate(checkpoint, result, acquisitionConstraintsOf(facts));
        // 合成动作全是读页时记 auto_read_page（§3.6 精读快速路径），只要含检索就记 auto_search。
        const action = result.verdict === 'sufficient'
          ? 'submit_answer_only'
          : !calls
            ? 'continue_researcher'
            : calls.every(call => call.tool === 'read_page')
              ? 'auto_read_page'
              : 'auto_search';
        traceV2SufficiencyGate(researchSessionId, {
          operationId: gateOperationId,
          evidenceRevisionId: revision.id,
          ...(checkpoint.batchId ? { batchId: checkpoint.batchId } : {}),
          ...result,
          action,
        });
        return { kind: 'judged', checkpoint, result };
      },
      validate: assertSufficiencyGateOperationOutput,
    });
    if (gateOutput.kind !== 'judged') return { kind: 'unavailable' };
    return {
      kind: 'assessed',
      assessment: policyAssessmentOf(gateOutput.checkpoint, gateOutput.result),
      checkpoint: gateOutput.checkpoint,
      result: gateOutput.result,
    };
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return { kind: 'cancelled' };
    // Gate 是优化层：模型、协议、映射或幂等读取失败时均回到原 Researcher，不阻断研究。
    console.warn('[agentV2] Evidence Sufficiency Gate 降级：', error);
    return { kind: 'unavailable' };
  }
}

// ── RESOLVE_NEXT_ACTION：可选 Action Resolver（§3.6 第 3 条路径）────────────
//
// 常规轮不经过它：Gate intent 能被确定性映射时，一轮里只有 Gate 一次模型调用。两个触发点
// （§3.11）：意图无法映射（planAfterAssessment 的 fail-open 边）与首次 no-revision 换向
// （planTurn 的 continue 边）。换向预算全会话一次（MAX_RESOLVER_REDIRECTS），已用次数由
// loopPhases.resolverRedirectsOf 从 transcript 重建。

/** Resolver 的输入：全部取自本轮已读到的持久化事实，不额外查库。 */
function actionResolverInputOf(
  session: ResearchSessionV2,
  facts: TurnFacts,
  cause: ActionResolverCause,
  checkpoint?: SufficiencyCheckpoint,
  gateAssessment?: GateAssessmentRecord,
): ActionResolverInput | undefined {
  // 阶段 5：语言判不出时按宽松模式照常问 Resolver（与 Gate 同一口径，见
  // sufficiencyCheckpoint.sufficiencyGateApplicable）——此前这里的硬要求会让「无唯一语言」的
  // 会话连换向都没有，只能确定性收口。
  const resourceLanguage = resourceLanguageOf(session);
  const question = session.contract.resolvedQuestion?.trim();
  const snapshot = canonicalSnapshotOf(facts, gateAssessment);
  if (!question || !snapshot) return undefined;
  const openGaps = snapshot.dimensions
    .filter(dimension => snapshot.openRequiredGapIds.includes(dimension.id))
    .map(dimension => ({ id: dimension.id, label: dimension.label }));
  if (openGaps.length === 0) return undefined;
  return {
    question,
    ...(resourceLanguage ? { resourceLanguage } : {}),
    openGaps,
    consumedQueries: consumedQueriesOf(facts.transcript),
    // 精读目标只有 Gate checkpoint 才知道（可精读集合是登记簿事实）；没有 checkpoint 的换向
    // 轮一律不开放 expand_page，宁可少给一个选项也不让模型指向未经校验的别名。
    expandablePageAliases: [...(checkpoint?.input.expandablePageAliases ?? [])],
    cause,
  };
}

/**
 * 问一次 Resolver 并把建议映射成工具调用。映射走与 Gate intent **同一套**校验与门禁
 * （acquisitionCallsFor：gap 仍开放、来源/预算许可、已消费动作剔除），origin='action_resolver'。
 * 模型不可用、输出非法、映射不安全时一律返回 undefined，由调用方 fail-safe。
 *
 * 幂等：按 `action_resolver:<session>:<turn>` 落 operation——崩溃重放不会重复问模型，也不会
 * 在同一轮换两个方向。
 */
async function resolveNextAction(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  cause: ActionResolverCause,
  checkpoint?: SufficiencyCheckpoint,
  gateAssessment?: GateAssessmentRecord,
): Promise<TranscriptToolCall[] | undefined> {
  const { deps, signal, task } = ctx;
  const resolver = deps.actionResolver;
  const input = resolver ? actionResolverInputOf(session, facts, cause, checkpoint, gateAssessment) : undefined;
  if (!resolver || !input) return undefined;
  try {
    const action = await runIdempotentOperation({
      repository: deps.repository,
      task,
      phase: 'research',
      operationId: `action_resolver:${session.researchSessionId}:${facts.turnIndex}`,
      attempt: 0,
      recover: true,
      now: deps.now,
      execute: () => resolver.resolve(input, signal),
      // 恢复路径读回的旧输出同样要过完整校验：缺口可能早已 supported/blocked，那份建议就不能再用。
      validate: (value): asserts value is Awaited<ReturnType<typeof resolver.resolve>> => {
        parseActionResolverAction(value, input);
      },
    });
    return acquisitionCallsFor(
      {
        openRequiredGapIds: input.openGaps.map(gap => gap.id),
        searchTemplatesByGap: checkpoint?.searchTemplatesByGap ?? {},
        expandablePageAliases: input.expandablePageAliases,
        ...(contractSearchTemplate(session) ? { defaultSearchTemplate: contractSearchTemplate(session)! } : {}),
        toolUseIdPrefix: `resolver-${facts.turnIndex}`,
      },
      [action],
      acquisitionConstraintsOf(facts),
      'action_resolver',
    );
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw error;
    // Resolver 是可选层：模型、协议或幂等读取失败一律不阻断研究，调用方按既有降级收口。
    console.warn('[agentV2] Action Resolver 降级：', error);
    return undefined;
  }
}

/**
 * 「本轮没有可执行的取证动作」的统一处置（Policy 驱动通道专用）：还有换向额度就问一次
 * Resolver，否则/失败后按 Policy 的同一口径确定性收口（有证据 partial、无证据 blocked），
 * 不回退到旧 Researcher 决策面。
 */
async function planResolveAction(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  cause: ActionResolverCause,
  stopReason: ResearchStopReason,
  assessed?: Extract<AssessOutcome, { kind: 'assessed' }>,
  gateAssessment?: GateAssessmentRecord,
): Promise<TurnPlan> {
  const snapshot = snapshotOf(facts, assessed ? { assessment: assessed.assessment } : {});
  if (snapshot.resolverRedirectsUsed < MAX_RESOLVER_REDIRECTS) {
    const calls = await resolveNextAction(ctx, session, facts, cause, assessed?.checkpoint, gateAssessment);
    if (calls) return { kind: 'acquire', calls, ...(gateAssessment ? { gateAssessment } : {}) };
  }
  return exitPlan(
    ctx, session, facts,
    closeFromLatestAssessment(snapshot, stopReason, 'guard_limit'),
    assessed, gateAssessment,
  );
}

// ── PACKAGE_*：Runtime 直接组装出口（WP-13，§3.8）───────────────────────────

/** 开放 required 缺口 → partial 的内容性 limitations（不写过程叙事，见 §3.11 Compose 边界）。 */
const NO_OPEN_GAP_LIMITATION = '研究阶段收集到的证据只覆盖了问题的一部分，未覆盖的方面无法据现有材料回答';

function partialLimitationsOf(snapshot: CanonicalProgressSnapshot | undefined): string[] {
  const open = (snapshot?.dimensions ?? []).filter(
    dimension => dimension.necessity === 'required' && dimension.status !== 'supported',
  );
  if (open.length === 0) return [NO_OPEN_GAP_LIMITATION];
  return open.map(dimension => `未能取得支撑「${dimension.label}」的证据`);
}

/**
 * 判足 / 收口时由代码组装 submit_answer 并复用既有落地路径（landSubmitAnswer：置 answer_pending、
 * 落 submissionOrigin、发 research_answer_pending、组装 ResearchOutcome），不再为拿一份提交多问
 * 一次 Researcher。
 *
 * 几点刻意的取舍：
 * - answerDraft 是占位而非草稿：研究环不再产 draft（§3.11），成文只由唯一的 Compose/Packager 做；
 * - 不传 `forced`：forced 分支是对**模型**收口纪律的校验（coverage 自判、limitations 必须覆盖
 *   缺口），而这份提交由代码按 canonical 快照构造，那些事实在构造上已成立，再走一遍只会把
 *   构造性保证变成运行期异常；退出矩阵的行号由 packageTrigger 显式携带，不靠 forced 推断；
 * - 落地层若仍拒（不应发生）→ 降级到既有系统代提交兜底，保住 partial + Evidence Summary 链路。
 */
async function packageDirect(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  args: { coverage: 'complete' | 'partial'; limitations?: string[]; assessment?: EvidenceAssessment },
  packageTrigger: PackageTrigger,
  gateAssessment?: GateAssessmentRecord,
): Promise<ResearcherLoopOutcome> {
  const submitCall: TranscriptToolCall = {
    toolUseId: EVIDENCE_AGENT_SUBMIT_TOOL_USE_ID,
    tool: 'submit_answer',
    input: {
      coverage: args.coverage,
      answerDraft: EVIDENCE_AGENT_DRAFT_PLACEHOLDER,
      ...(args.limitations ? { limitations: args.limitations } : {}),
      ...(args.assessment ? { assessment: args.assessment } : {}),
    },
  };
  try {
    const land = await landTurn({
      ctx,
      session,
      turnIndex: facts.turnIndex,
      fullToolCalls: [submitCall],
      workToolUseIds: new Set([submitCall.toolUseId]),
      ...(gateAssessment ? { gateAssessment } : {}),
      packageTrigger,
    });
    if (land.kind === 'continue') {
      throw new Error('loopDriver: evidence_agent 出口未能收口（不应发生）');
    }
    return land;
  } catch (error) {
    if (!(error instanceof ProtocolValidationError)) throw error;
    console.warn('[agentV2] evidence_agent 出口落地被拒，降级为系统代提交：', error);
    return systemForcedSubmit(ctx, session, facts.turnIndex, 'protocol_fallback');
  }
}

/**
 * 阶段 5（§3.7 / §五-阶段5 第 6 项）：未覆盖单元 → 本轮的取证动作。**确定性合成，不问模型**：
 * 工具恒是 search_books，范围取该单元的成员章节 ref（整书兜底单元取书 ref），query 取冻结契约
 * 的已消解问题——这三项都是既有事实，没有需要判断的地方。
 *
 * 与 turn 0 的 coverage bootstrap 同构：服务整个 scope、不带 gapId，origin 用
 * 'coverage_policy' 与 gap 驱动的 gate_policy 区分（门禁语义不同，见 protocol/registry.ts）。
 *
 * 语言不符时不合成（同 bootstrapSearchCalls 的取舍）：检索第 5 道闸对明显不符的 query 是硬
 * 拒绝，合成一条注定被拒的调用只会白烧一轮。
 */
function coverageTraversalCalls(
  session: ResearchSessionV2,
  facts: TurnFacts,
): TranscriptToolCall[] | undefined {
  const coverage = facts.coverage;
  const query = session.contract.resolvedQuestion?.trim() ?? '';
  if (!coverage || coverage.pending.length === 0 || !query) return undefined;
  const resourceLanguage = resourceLanguageOf(session);
  if (resourceLanguage && isQueryLanguageMismatch(query, resourceLanguage)) return undefined;
  return acquisitionCallsFor(
    {
      openRequiredGapIds: [],
      searchTemplatesByGap: {},
      expandablePageAliases: [],
      toolUseIdPrefix: `coverage-${facts.turnIndex}`,
    },
    coverage.pending.map(unit => ({
      kind: 'coverage_unit' as const,
      unitRef: unit.ref,
      targetRefs: unit.memberRefs.length > 0 ? unit.memberRefs : [unit.bookRef],
      query,
      ...(resourceLanguage ? { queryLanguage: resourceLanguage } : {}),
    })),
    acquisitionConstraintsOf(facts),
    'coverage_policy',
  );
}

// ── PRECHECK / 路由 ────────────────────────────────────────────────────────

/**
 * 本轮的收口请求维度，与 Policy 的 closureRequest 同一优先级（guard → 当轮坍缩 → 会话标记）。
 * PACKAGE_PARTIAL 走 typed stop reason 的反向换算，这里只服务于「Gate 判足但预算已耗尽」的
 * PACKAGE_COMPLETE——那条出口按定义不携带 stop reason。
 */
function closureDimensionOf(facts: TurnFacts): GuardClosureDimension | undefined {
  if (facts.guard.policy.kind === 'force_closure') return facts.guard.policy.dimension;
  if (facts.allSourcesExhausted) return 'sources_exhausted';
  return facts.forcedClosure;
}

/**
 * BLOCKED 出口：typed stop reason → 现状的落库/出口二元组。guard 自带 (reasonCode, message)
 * 时原样透传——那对值是既有口径，本阶段不改 schema，也不该在 typed reason 往返里被抹平。
 */
async function exitBlocked(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  stopReason: ResearchStopReason,
  origin?: { reasonCode: string; message: string },
): Promise<ResearcherLoopOutcome> {
  const researchSessionId = session.researchSessionId;
  emitPhaseStarted(ctx, facts, 'blocked', revisionDetailOf(facts));
  const reasonCode = origin?.reasonCode ?? blockedReasonCodeForStopReason(stopReason);
  const message = origin?.message ?? NO_USABLE_EVIDENCE_MESSAGE;
  await ctx.deps.registry.setSessionTermination(
    researchSessionId,
    'blocked',
    encodeBlockedReason(reasonCode, message),
  );
  return { kind: 'blocked', reasonCode, message, retryable: false, researchSessionId };
}

/**
 * EXIT：把 Policy 的退出矩阵落成本轮计划。BLOCKED 直接终止；PACKAGE_* 在阶段 1 仍要问一次
 * Researcher 才能拿到 submit_answer（阶段 4 由 Compose/Packager 接管后才是真正的出口）。
 */
async function exitPlan(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  exit: ResearchExit,
  assessed?: Extract<AssessOutcome, { kind: 'assessed' }>,
  gateAssessment?: GateAssessmentRecord,
): Promise<TurnPlan> {
  const { deps, task } = ctx;
  const researchSessionId = session.researchSessionId;

  if (exit.state === 'BLOCKED') {
    return { kind: 'exit', outcome: await exitBlocked(ctx, session, facts, exit.stopReason, facts.guard.blocked) };
  }

  // PACKAGING 相位：complete/partial 两条打包出口共用一条事件，具体是哪一种由随后的
  // research_answer_pending / research_forced_closure 事件给出，这里不重复承载。
  emitPhaseStarted(ctx, facts, 'packaging', revisionDetailOf(facts));

  if (exit.state === 'PACKAGE_COMPLETE') {
    // PACKAGE_COMPLETE 按定义只能来自一次真正的 Gate 判定，故恒是 Policy 驱动通道。
    if (!assessed) throw new Error('loopDriver: PACKAGE_COMPLETE 缺少 Gate 评估（不应发生）');
    // WP-13：判足即收口——直接组装 evidence_agent 出口进入答案链，不再为拿一份 submit_answer
    // 多问一次 Researcher。判足是正常提交路径：即便预算同时耗尽也不落 forced_closure 标记、
    // 不发强制收口事件（§3.12 故障矩阵第一行）。
    return {
      kind: 'exit',
      outcome: await packageDirect(
        ctx, session, facts,
        { coverage: 'complete', assessment: buildSufficientAssessment(assessed.checkpoint, assessed.result) },
        'gate_sufficient',
        gateAssessment,
      ),
    };
  }

  const dimension = guardDimensionForStopReason(exit.stopReason);
  if (!dimension) {
    throw new Error(`loopDriver: PARTIAL 出口的终止原因没有对应 guard 维度：${exit.stopReason.kind}`);
  }
  // 只有 guard 当轮判定 / 当轮新检出的坍缩才重新落标记与事件。会话上已有的标记说明上一轮
  // 已经标过：markForcedClosure 是无条件 SET，重标会用新维度覆盖掉原始收口归因。
  //
  // 阶段 3：剩余 required 缺口全部被执行事实判死也是一次真正的强制收口——同样落标记，
  // 否则崩溃恢复时 resume 认不出这一轮是 forced（landTurn 的收口设防会失效），
  // closure_reason 也观测不到是哪种收口。已标记过的会话不重标（同上一段）。
  const remainingBlocked = facts.canonicalSnapshot && allRemainingGapsBlocked(facts.canonicalSnapshot);
  if (facts.guard.policy.kind === 'force_closure' || facts.allSourcesExhausted
    || (remainingBlocked && !facts.forcedClosure)) {
    await deps.registry.markForcedClosure(researchSessionId, dimension);
    emitRuntimeEvent(deps.eventSink, task, {
      type: 'research_forced_closure',
      reason: dimension,
      turnIndex: facts.turnIndex,
      openGapIds: facts.canonicalSnapshot?.openRequiredGapIds,
      budgetSnapshot: { ...facts.budget, limits: { ...facts.budget.limits } },
    }, deps.now);
  }
  // 旧通道（Gate 不可用会话）保持阶段 3 语义：收口轮仍交给 Researcher 写 partial 提交。
  if (legacyResearcherChannel(deps, session)) {
    return {
      kind: 'ask_researcher',
      researcher: { state: 'PACKAGE_PARTIAL', closure: dimension },
      ...(gateAssessment ? { gateAssessment } : {}),
    };
  }
  // WP-13：Policy 驱动通道的 partial 同样免问——limitations 按 canonical 仍开放的 required
  // 缺口生成（内容性说明，不写过程叙事），成文交给唯一的 Compose/Packager。
  return {
    kind: 'exit',
    outcome: await packageDirect(
      ctx, session, facts,
      { coverage: 'partial', limitations: partialLimitationsOf(canonicalSnapshotOf(facts, gateAssessment)) },
      exit.trigger,
      gateAssessment,
    ),
  };
}

/** ASSESS 之后的路由（§3.1 优先级 3-5）：Policy 给结论，这里只负责把意图变成可执行的动作。 */
async function planAfterAssessment(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  assessed: Extract<AssessOutcome, { kind: 'assessed' }>,
): Promise<TurnPlan> {
  const route = routeAfterAssessment(
    assessed.assessment,
    snapshotOf(facts, { assessment: assessed.assessment }),
  );
  // 本轮判定的结构化落库形态：无论随后走哪条路径，都是同一份受校验事实（§3.5）。
  const gateAssessment = gateAssessmentRecordOf(assessed.checkpoint, assessed.result);
  if (route.type === 'package') {
    return exitPlan(ctx, session, facts, route.exit, assessed, gateAssessment);
  }
  if (route.type === 'coverage_traversal') {
    // 语义已足、覆盖未完（§3.7 复合判定的第二象限）：按未覆盖单元继续遍历。合成不出动作时
    // 落到下面的统一处置（Resolver → 确定性收口），不会原地打转。
    const calls = coverageTraversalCalls(session, facts);
    if (calls) return { kind: 'acquire', calls, gateAssessment };
  }
  if (route.type === 'next_acquisition') {
    // Policy 只给取证意图，能否安全变成工具调用由 Runtime 判定（gap 是否仍开放、同 gap 有无
    // 检索模板、精读目标是否可读且预算够、动作是否已消费）；映射不安全时 fail-open 回
    // Researcher，与阶段 0 的 continue_researcher 一致——阶段 4 才由 Action Resolver 接手这条边。
    //
    // 「已消费不重放」这条在这里格外要紧：无新 revision 时下一轮会幂等命中同一份 assessment，
    // 若不剔除已落结果的动作，Gate 的同一条建议会被一轮一轮重发；反过来，动作尚未落结果时
    // （Gate 后、执行前崩溃）它必须原样保留下来，恢复后执行的就是同一个 actionKey。
    const calls = acquisitionCallsFromGate(assessed.checkpoint, assessed.result, acquisitionConstraintsOf(facts));
    if (calls) return { kind: 'acquire', calls, gateAssessment };
    // 语义不足 × 覆盖也未完：gap 意图映射不出来时，改由未覆盖单元驱动（§3.7 第四象限）。
    // 顺序不能反——gap 驱动更贴近「还缺什么」，覆盖驱动只是遍历，先试前者。
    const coverageCalls = coverageTraversalCalls(session, facts);
    if (coverageCalls) return { kind: 'acquire', calls: coverageCalls, gateAssessment };
  }
  // 走到这里 = 「不足，但 Runtime 判不出安全动作」：resolve_action（Gate 没给意图）、stale，
  // 以及 §五-阶段3 第 6 项的 intent fail-safe（意图指向已 supported / 已 blocked / 不存在的
  // gap，或该 gap 的动作已全部消费）。canonical 状态照样按本轮判定更新，降级的只是「谁来决定
  // 下一次取证」。
  //
  // WP-13：这条边正是 Action Resolver 的第一个触发点（§3.11）。Resolver 不可用或给不出合法
  // 建议时，按 Policy 同一口径确定性收口，不再回到旧 Researcher。
  return planResolveAction(
    ctx, session, facts, 'no_mappable_intent',
    { kind: 'no_new_evidence', streak: 'evidence_no_progress' },
    assessed, gateAssessment,
  );
}

/** PRECHECK：本轮做什么，全部由 Policy 的纯函数决定；这里只按决定去取数据、执行副作用。 */
async function planTurn(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
): Promise<TurnPlan> {
  // 失败边先于本轮 PRECHECK 呈现：上一轮取证若没有产出新 revision，这里补一条 no_revision
  // 相位事件。纯观测——归类函数与 Policy 的 streak 派生同源，不参与本轮决策。
  const acquisitions = acquisitionTurnCountOf(facts.transcript);
  const noRevision = noRevisionOutcomeOf(facts.transcript, facts.turnIndex - 1, facts.newCitableCountsByTurn);
  if (noRevision && acquisitions > 0) {
    emitPhaseStarted(ctx, facts, 'no_revision', { acquisitionIndex: acquisitions - 1 });
  }
  emitPhaseStarted(ctx, facts, 'precheck', revisionDetailOf(facts));

  // 第一次判定故意不带 assessment：Gate 结果一律由 ASSESS 相位现取现用（含 operation 缓存
  // 命中），「有未评估 revision 就先评估」这条优先级因此只有一处实现。
  let decision = decidePrecheck(snapshotOf(facts));

  if (decision.type === 'assess_first') {
    const assessed = await assessEvidence(ctx, session, facts);
    if (assessed.kind === 'cancelled') {
      return { kind: 'exit', outcome: await cancelDueToAbort(ctx.deps, session.researchSessionId) };
    }
    if (assessed.kind === 'assessed') return planAfterAssessment(ctx, session, facts, assessed);
    decision = decidePrecheck(snapshotOf(facts, { assessmentUnavailable: true }));
  }

  if (decision.type === 'close') return exitPlan(ctx, session, facts, decision.exit);

  // 'continue'（以及降级后理论上不会再出现的 assess_first）：本轮没有待评估的新证据。
  // 旧通道交回 Researcher 自主取证（阶段 3 语义原样）。
  if (legacyResearcherChannel(ctx.deps, session)) {
    return { kind: 'ask_researcher', researcher: { state: 'ACQUIRE_EVIDENCE' } };
  }

  // Policy 驱动通道走到这里，只可能是「上一次取证没有产出可评估的新证据」（空结果、失败、
  // 被拒、或首搜压根没能合成）——即 §3.1 的 CLASSIFY_NO_REVISION 失败边。先按 Policy 分类
  // （streak 归桶、预算是否耗尽），再决定换向还是收口；裸 continue 是被显式禁止的。
  // 阶段 5：coverage 会话的常态入口——bootstrap 只交出骨架（不算语义证据）时 Gate 无候选可判，
  // 此时下一步不是"换向问模型"，而是按未覆盖单元确定性补正文证据。放在 no-revision 分类之前：
  // 这一轮并不是"取证失败"，而是"语义判定还缺正文材料"，归到 streak 里会误判成空转。
  const coverageCalls = coverageTraversalCalls(session, facts);
  if (coverageCalls) return { kind: 'acquire', calls: coverageCalls };

  const outcome = noRevisionAcquisitionOutcomeOf(facts.transcript, facts.turnIndex - 1, facts.newCitableCountsByTurn)
    // 连一轮取证都还没发生过（首搜未能合成）：按空结果归类，走同一条换向边。
    ?? { kind: 'empty' as const };
  const classified = classifyNoRevision(outcome, snapshotOf(facts));
  if (classified.type === 'close') return exitPlan(ctx, session, facts, classified.exit);
  if (classified.type === 'assess_first') {
    // 理论上已被上面的 decidePrecheck 拦下；真出现时仍按同一优先级先补评估，不越过未评估 revision。
    const assessed = await assessEvidence(ctx, session, facts);
    if (assessed.kind === 'cancelled') {
      return { kind: 'exit', outcome: await cancelDueToAbort(ctx.deps, session.researchSessionId) };
    }
    if (assessed.kind === 'assessed') return planAfterAssessment(ctx, session, facts, assessed);
  }
  return planResolveAction(
    ctx, session, facts, 'no_revision_redirect',
    { kind: 'no_new_evidence', streak: 'evidence_no_progress' },
  );
}

// ── ACQUIRE_EVIDENCE：问 Researcher ────────────────────────────────────────

function toolsFor(session: ResearchSessionV2, plan: ResearcherTurnPlan): ReturnType<typeof researchPhaseTools> {
  switch (plan.state) {
    // BEV-386：forced 轮的 submit_answer 措辞按触发维度分支（sources_exhausted 专属措辞见
    // toolDefinitions.ts 头注释），closureReasonForGuardDimension 未收录的维度（typed 化后
    // 已不可能）回退 undefined，forcedClosureTools 据此走通用「预算耗尽」措辞。
    case 'PACKAGE_PARTIAL':
      return forcedClosureTools(closureReasonForGuardDimension(plan.closure));
    case 'ACQUIRE_EVIDENCE':
      return researchPhaseTools(session.contract.sourceConstraint.mode);
  }
}

type ResearcherTurnResult =
  | { kind: 'turn'; turn: ResearcherAssistantTurn }
  /** RECOVER：协议失败已降级成系统代提交或 blocked，本轮不再有模型产出 */
  | { kind: 'outcome'; outcome: ResearcherLoopOutcome };

async function askResearcher(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  facts: TurnFacts,
  plan: ResearcherTurnPlan,
  /** 本轮刚判出、尚未落 transcript 的 Gate 判定：进度消息必须带上它（见 canonicalSnapshotOf） */
  gateAssessment?: GateAssessmentRecord,
): Promise<ResearcherTurnResult> {
  const { deps, signal, task } = ctx;
  const researchSessionId = session.researchSessionId;
  const turnIndex = facts.turnIndex;

  try {
    const turn = await runIdempotentOperation({
      repository: deps.repository,
      task,
      phase: 'research',
      operationId: `researcher:${researchSessionId}:${turnIndex}`,
      attempt: 0,
      recover: true,
      now: deps.now,
      execute: async () => {
        // ACQUIRE_EVIDENCE 相位（问模型这条路径）：同 assessing，落在 operation 的 execute
        // 闭包内——恢复时命中缓存的模型调用不会重复发。收口轮（PACKAGE_*）的相位事件已由
        // exitPlan 发过，这里不再发第二条。
        if (plan.state === 'ACQUIRE_EVIDENCE') {
          emitPhaseStarted(ctx, facts, 'acquiring', {
            acquisitionIndex: acquisitionTurnCountOf(facts.transcript),
            ...revisionDetailOf(facts),
          });
        }
        const transcript = await deps.transcript.loadTranscript(researchSessionId);
        const messages = assembleMessages(session, transcript);
        // 阶段 3（§3.5 末段）：canonical 状态由代码维护，模型看不到 Gate 判定，必须显式喂给它
        // 同一份快照，否则「代码按 canonical 拒绝动作、模型按 transcript 自己重建状态」就会分裂。
        const snapshot = canonicalSnapshotOf(facts, gateAssessment);
        if (snapshot) {
          messages.push({ role: 'user', content: buildCanonicalProgressMessage(snapshot) });
        }
        // F12：估算本身要扫全量 messages，先问开关再算（生产环境两个消费方都关，白扫）。
        if (researchPromptBudgetTraceEnabled()) {
          traceV2ResearchPromptBudget(researchSessionId, turnIndex, researchPromptBudgetOf(messages));
        }
        const toolChoice = plan.state === 'ACQUIRE_EVIDENCE' ? 'required' : SUBMIT_ANSWER_TOOL_CHOICE;
        // 延迟优化第三轮：仅强制收口轮收紧 maxTokens（见 research/researcherCall.ts
        // FORCED_CLOSURE_MAX_TOKENS 注释）；正常研究轮不传，沿用默认的 4000。
        const maxTokens = plan.state === 'PACKAGE_PARTIAL' ? FORCED_CLOSURE_MAX_TOKENS : undefined;
        return callResearcherTurn(
          deps.call, messages, toolsFor(session, plan), toolChoice, signal, researchSessionId, maxTokens,
        );
      },
      validate: assertResearcherAssistantTurn,
    });
    return { kind: 'turn', turn };
  } catch (error) {
    if (signal.aborted || isAbortError(error)) {
      return { kind: 'outcome', outcome: await cancelDueToAbort(deps, researchSessionId) };
    }
    if (error instanceof ProtocolValidationError) {
      // P0-1：ProtocolValidationError 带证据降级——已有 citable 候选时不白白 blocked，
      // 系统代提交把已检索到的材料交给正常收口链路；仍为空时维持原有 blocked 行为
      // （本轮开始后没有任何工具执行过，citableCount 与此刻的登记簿一致）。
      if (facts.citableCount > 0) {
        // 协议失败但有证据 → 退出矩阵「Policy/Resolver 协议或基础设施失败且有证据」这一行
        return { kind: 'outcome', outcome: await systemForcedSubmit(ctx, session, turnIndex, 'protocol_fallback') };
      }
      const stopReason: ResearchStopReason = { kind: 'protocol_repair_exhausted' };
      return {
        kind: 'outcome',
        outcome: await exitBlocked(ctx, session, facts, stopReason, {
          reasonCode: blockedReasonCodeForStopReason(stopReason),
          message: error.message,
        }),
      };
    }
    throw error;
  }
}

// ── 主循环 ─────────────────────────────────────────────────────────────────

/**
 * `resumed` 只影响 Trace v2 相位事件的判重（恢复后的第一轮不发，见「Trace v2」分节），
 * 不影响任何研究决策——恢复与新跑的执行路径逐字相同。
 */
async function mainLoop(
  ctx: LoopCtx,
  session: ResearchSessionV2,
  options: { resumed?: boolean } = {},
): Promise<ResearcherLoopOutcome> {
  const { deps, signal, task } = ctx;
  const researchSessionId = session.researchSessionId;
  let emitPhaseTrace = !options.resumed;

  for (;;) {
    if (signal.aborted) return cancelDueToAbort(deps, researchSessionId);

    const facts = await readTurnFacts(ctx, session, emitPhaseTrace);
    // 首轮之后一律恢复发射：后续轮次的相位在本进程内是第一次进入，不可能是重复。
    emitPhaseTrace = true;
    // 墙钟从 guard 判定之后开始计：Gate 与模型调用都算进本轮耗时（同阶段 0 口径）。
    const turnStartedAt = Date.now();
    const turnIndex = facts.turnIndex;

    // RECOVER（收口失败边，P0-1）：会话已被判定收口、且上一轮收口轮被全拒——再问模型只会
    // 重复支付大上下文成本，直接系统代提交，把已检索到的材料交给正常收口链路。这条短路排在
    // PRECHECK 之前：走到「已经失败过一次收口」时，还能不能评估、还剩多少预算都不再改变结论
    // （见上方常量/函数注释）。
    if (closureDimensionOf(facts)
      && consecutiveClosureFailures(facts.transcript, turnIndex) >= CONSECUTIVE_CLOSURE_FAILURE_ESCALATION_THRESHOLD) {
      // 这条短路绕开了 planTurn/exitPlan，本轮的 packaging 相位只能在这里发。
      emitPhaseStarted(ctx, facts, 'packaging', revisionDetailOf(facts));
      // 收口失败升级：退出原因仍是那次 guard/来源耗尽收口，不是协议失败
      return systemForcedSubmit(ctx, session, turnIndex, 'guard_limit');
    }

    const plan = await planTurn(ctx, session, facts);
    if (plan.kind === 'exit') return plan.outcome;

    if (plan.kind === 'acquire') {
      // ACQUIRE_EVIDENCE 相位（代码合成的检索轮）：这条路径不经模型、没有 operation 包裹，
      // 判重只能靠 emitPhaseTrace（恢复首轮不发）。origin 直接取动作自己携带的结构化出身
      // （WP-10），不从 toolUseId 前缀猜——Trace、恢复与评测读的是同一份事实。
      emitPhaseStarted(ctx, facts, 'acquiring', {
        acquisitionIndex: acquisitionTurnCountOf(facts.transcript),
        ...revisionDetailOf(facts),
        ...(plan.calls[0].acquisition ? { acquisitionOrigin: plan.calls[0].acquisition.origin } : {}),
      });
      emitRuntimeEvent(deps.eventSink, task, { type: 'research_turn_started', turnIndex }, deps.now);
      const land = await landTurn({
        ctx,
        session,
        turnIndex,
        fullToolCalls: plan.calls,
        workToolUseIds: new Set(plan.calls.map(call => call.toolUseId)),
        ...(plan.gateAssessment ? { gateAssessment: plan.gateAssessment } : {}),
      });
      await deps.registry.addElapsedMs(researchSessionId, Date.now() - turnStartedAt);
      if (land.kind !== 'continue') return land;
      continue;
    }

    const closure = closureOf(plan.researcher);
    emitRuntimeEvent(deps.eventSink, task, { type: 'research_turn_started', turnIndex }, deps.now);

    const researcherTurn = await askResearcher(ctx, session, facts, plan.researcher, plan.gateAssessment);
    if (researcherTurn.kind === 'outcome') return researcherTurn.outcome;
    const assistantTurn = researcherTurn.turn;

    let land;
    try {
      land = await landTurn({
        ctx,
        session,
        turnIndex,
        text: assistantTurn.text,
        fullToolCalls: assistantTurn.toolCalls,
        workToolUseIds: new Set(assistantTurn.toolCalls.map(c => c.toolUseId)),
        forced: Boolean(closure),
        ...(plan.gateAssessment ? { gateAssessment: plan.gateAssessment } : {}),
        // WP-12：本轮若以 submit_answer 收场，退出矩阵行号由本轮计划给出——PACKAGE_PARTIAL
        // 是 guard/来源耗尽收口，PACKAGE_COMPLETE（Gate 判足，即便预算同时耗尽）与模型自主
        // 判足提交都是 gate_sufficient。
        packageTrigger: packageTriggerForPlan(plan.researcher),
      });
    } catch (error) {
      // RECOVER：收口轮的落地协议失败（coverage 与 canonical progress 冲突等）→ 系统代提交
      if (closure && error instanceof ProtocolValidationError) {
        land = await systemForcedSubmit(ctx, session, turnIndex, 'protocol_fallback');
      } else {
        throw error;
      }
    }
    await deps.registry.addElapsedMs(researchSessionId, Date.now() - turnStartedAt);
    if (land.kind !== 'continue') return land;

  }
}

// ── run：种子化 turn 0 ───────────────────────────────────────────────────

/**
 * WP-13：Policy 驱动通道的首条检索由 Runtime 从冻结契约确定性合成——零模型调用。
 *
 * 为什么必须有它：Gate 只能评估**已经取回的证据**，它的 checkpoint 还要求 transcript 里已有
 * 一条带 gapId 的检索作为 currentQuery 基线。Probe 不再自带首搜（见调用点注释），旧通道靠
 * Researcher 发起第一条；切断之后若不合成首搜，Policy 驱动通道会在 turn 1 无证据可评、无意图
 * 可映射，直接空转收口。
 *
 * 合成规则（全部来自冻结契约，无语义推理）：query = resolvedQuestion；gapId = 入口清单第一个
 * required+missing 维度；工具与范围 = contractSearchTemplate（有书内目标即 search_books + 冻结
 * targetRefs，否则 search_web）。
 *
 * 语言的取舍：首搜 query 直接用用户问题原文，可能与目标书正文语言（resourceLanguage）不一致——
 * 首搜只求把「取证 → revision → Gate」这条链启动，后续 query 一律由 Gate 按 resourceLanguage
 * 生成，不为翻译首搜额外加一次模型调用。但检索第 5 道闸（tools/toolGate.ts checkQueryLanguage）
 * 对明显不符的 query 是**硬拒绝**，合成一条注定被拒的调用只会白烧一轮，故这里复用同一个机械
 * 判据（isQueryLanguageMismatch）提前放弃：不合成时 turn 1 走 CLASSIFY_NO_REVISION 的首次换向，
 * 由 Action Resolver 按 resourceLanguage 给出第一条 query。
 *
 * 旧通道不合成（返回空数组）：Gate 未装配 / 契约无已消解问题的会话保持既有语义。
 */
function bootstrapSearchCalls(
  deps: ResearcherLoopDeps,
  session: ResearchSessionV2,
  decision: RunLoopInput['decision'],
): TranscriptToolCall[] {
  if (legacyResearcherChannel(deps, session)) return [];
  const template = contractSearchTemplate(session);
  const query = session.contract.resolvedQuestion?.trim() ?? '';
  const resourceLanguage = resourceLanguageOf(session);
  const gapId = decision.initialAssessment?.answerDimensions
    .find(dimension => dimension.necessity === 'required' && dimension.status === 'missing')?.id;
  if (!template || !query || !gapId) return [];
  if (resourceLanguage && isQueryLanguageMismatch(query, resourceLanguage)) return [];
  const input: Record<string, unknown> = { gapId, query };
  if (template.tool === 'search_books') {
    input.targetRefs = [...(template.input.targetRefs as string[] ?? [])];
  }
  if (resourceLanguage) input.queryLanguage = resourceLanguage;
  return [acquisitionToolCall(
    acquisitionActionOf({ origin: 'initial_bootstrap', gapId, tool: template.tool, input }),
    RUNTIME_BOOTSTRAP_SEARCH_TOOL_USE_ID,
  )];
}

async function run(input: RunLoopInput, deps: ResearcherLoopDeps): Promise<ResearcherLoopOutcome> {
  const task = await deps.repository.loadTask(input.taskId);
  if (!task) throw new Error(`researcher loop run: 找不到任务 ${input.taskId}`);

  const researchSessionId = researchSessionIdFor(input.taskId);
  const initialContract = contractFromDecision(input.decision);
  const coverageContract = await resolveCoverageScope(initialContract);
  const contract = await attachResourceLanguages(
    coverageContract,
    ids => deps.repository.loadBookLanguages(ids),
  );
  if (contract !== initialContract) {
    await deps.repository.updateTaskContract(input.taskId, contract);
  }
  // 延迟优化第二轮：coverage 任务的检索预算硬闸——骨架已覆盖结构信息，补搜必须限量
  // （见 limits.ts COVERAGE_SEARCH_CALLS_BUDGET 注释）。这份 searchCalls 是 toolExecutor
  // 硬性拒绝超预算调用、并向模型报告剩余额度的唯一真值；loopGuard.ts 的 guard 侧上限
  // 独立配置一份同样的数字（不反查 session，见 loopGuard.ts 头注释），两处覆盖必须同步。
  // 延迟优化第三轮：单点题复杂度分级——coverage 优先级不受影响（既有判断在前）；
  // 非 coverage 且 complexity==='single_point' 时收紧到 SINGLE_POINT_SEARCH_CALLS_BUDGET。
  const searchCallsBudget = (contract.evidenceGoal ?? 'relevance') === 'coverage'
    ? COVERAGE_SEARCH_CALLS_BUDGET
    : contract.complexity === 'single_point'
      ? SINGLE_POINT_SEARCH_CALLS_BUDGET
      : DEFAULT_RESEARCH_BUDGET.searchCalls;
  await deps.registry.createResearchSessionV2({
    researchSessionId,
    taskId: input.taskId,
    conversationId: input.conversationId,
    contract,
    budgetLimits: {
      searchCalls: searchCallsBudget,
      pageReads: DEFAULT_RESEARCH_BUDGET.readCalls,
    },
  });
  const session = await deps.registry.loadResearchSessionV2(researchSessionId);
  if (!session) throw new Error(`researcher loop run: 创建后仍读不到会话 ${researchSessionId}`);

  const ctx: LoopCtx = { deps, signal: input.signal, task };
  emitRuntimeEvent(deps.eventSink, task, {
    type: 'research_loop_started',
    scopeSummary: summarizeScope(session.contract),
  }, deps.now);

  if (input.signal.aborted) return cancelDueToAbort(deps, researchSessionId);

  const beginCall: TranscriptToolCall = {
    toolUseId: BEGIN_RESEARCH_TOOL_USE_ID,
    tool: 'begin_research',
    input: reconstructBeginResearchInput(input.decision),
  };
  const coverageTargets = session.contract.resolvedScope.status === 'resolved'
    ? session.contract.resolvedScope.targets
        .map(target => target.ref)
        .filter(ref => {
          const parsed = parseRef(ref);
          return parsed?.kind === 'book' || parsed?.kind === 'chapter';
        })
    : [];
  // section 结构范围（resolveCoverageScope 命中「第二部分」等 section 指称时收窄出的多个
  // 成员章节 ref）必须合并进同一次 bootstrap 调用，不能按 ref 逐个 slice(0,3)——那会把
  // 5 章的 section 截断到 3 章，重现「部分章节零证据」的老问题。groupCoverageRefs 按 book id
  // 分组：同书章节合一组（一次调用），不同书的 ref 各自成组（保留一书一调用的既有行为），
  // 分组数仍按 MAX_BATCH_CONCURRENCY（3）封顶——与 toolExecutor.ts 批内并发上限呼应。
  const coverageGroups = groupCoverageRefs(coverageTargets).slice(0, 3);
  // Probe 只登记 begin_research，不再自带首条检索。旧 operation 若已落 initialSearchCalls 仍
  // 照常恢复执行，避免升级后丢失已持久化工作。
  //
  // WP-10（§3.6）：三类种子动作都是 Runtime 排出来的，不是模型自主行动，一律落
  // origin='initial_bootstrap'。coverage bootstrap 服务整个 scope，故不带 gapId；WP-13 合成的
  // 首搜针对入口清单的第一个 required 缺口，带 gapId。
  const initialSearchCalls: TranscriptToolCall[] =
    (session.contract.evidenceGoal ?? 'relevance') === 'coverage'
      ? coverageGroups.map((refs, index) => acquisitionToolCall(
          acquisitionActionOf({
            origin: 'initial_bootstrap',
            tool: 'search_books',
            input: { query: '', targetRefs: refs },
          }),
          `tu-coverage-bootstrap-${index + 1}`,
        ))
      : (input.decision.initialSearchCalls ?? []).length > 0
        ? (input.decision.initialSearchCalls ?? []).map(c => acquisitionToolCall(
            acquisitionActionOf({
              origin: 'initial_bootstrap',
              tool: c.tool,
              input: researchActionInput(c.input),
            }),
            c.toolUseId,
          ))
        : bootstrapSearchCalls(deps, session, input.decision);
  const fullToolCalls = [beginCall, ...initialSearchCalls];

  const seedLand = await landTurn({
    ctx,
    session,
    turnIndex: 0,
    fullToolCalls,
    workToolUseIds: new Set(fullToolCalls.map(c => c.toolUseId)),
  });
  if (seedLand.kind !== 'continue') return seedLand;

  return mainLoop(ctx, session);
}

// ── resume：定位续跑点 ──────────────────────────────────────────────────

function latestAssistantEntry(
  transcript: TranscriptEntry[],
): Extract<TranscriptEntry, { kind: 'assistant' }> | undefined {
  let latest: Extract<TranscriptEntry, { kind: 'assistant' }> | undefined;
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    if (!latest || entry.turnIndex > latest.turnIndex) latest = entry;
  }
  return latest;
}

function outcomeForTerminal(session: ResearchSessionV2): ResearcherLoopOutcome {
  if (session.status === 'cancelled') {
    return { kind: 'cancelled', researchSessionId: session.researchSessionId };
  }
  if (session.status === 'blocked') {
    // BEV-375：termination_reason 还原真实 reasonCode/message（loopDriver 写入的 blocked
    // 分支恒是 JSON 编码，见 encodeBlockedReason）；解不出时（理论上不该发生，防御性兜底）
    // 才退回通用文案。
    const decoded = decodeBlockedReason(session.terminationReason);
    return {
      kind: 'blocked',
      reasonCode: decoded?.reasonCode ?? 'research_failed',
      message: decoded?.message ?? '本次研究此前已被判定为阻塞，详情见首次发生时的运行事件。',
      retryable: false,
      researchSessionId: session.researchSessionId,
    };
  }
  throw new Error(
    `researcher loop resume: 会话 ${session.researchSessionId} 处于研究环之外的终态 ${session.status}`,
  );
}

function outcomeForAnswerPending(
  session: ResearchSessionV2,
  transcript: TranscriptEntry[],
): ResearcherLoopOutcome {
  const assistantEntry = latestAssistantEntry(transcript);
  const submitCall = assistantEntry?.toolCalls.find(c => c.tool === 'submit_answer');
  if (!assistantEntry || !submitCall) {
    throw new Error(
      `researcher loop resume: 会话 ${session.researchSessionId} 处于 answer_pending 但读不到 submit_answer`,
    );
  }
  assertSubmitAnswerArgs(submitCall.input);
  const args = submitCall.input;
  return {
    kind: 'answer_submitted',
    coverage: args.coverage,
    answerDraft: args.answerDraft,
    ...(args.limitations ? { limitations: args.limitations } : {}),
    // BEV-378 P0：与 loopLand.ts landSubmitAnswer 的正常收口路径保持一致——引文依据必须
    // 随草稿一起重建。漏掉它，崩溃恢复后一份引文完全合法的答案会被闸门判 quote_missing，
    // 白烧一轮 compose/repair；额度已耗尽时直接降级成兜底证据罗列。
    ...(args.citationQuotes ? { citationQuotes: args.citationQuotes } : {}),
    // WP-12：恢复路径没有本轮的 plan/forced 事实（那一轮早已落库），ResearchOutcome 只能从
    // 会话列 + transcript 确定性重建——与 landSubmitAnswer 现场组装的口径同源（同一份
    // submissionOrigin、同一条 closureReason → packageTrigger 映射）。
    researchOutcome: researchOutcomeFromSession({
      session,
      transcript,
      submissionOrigin: session.submissionOrigin
        ?? inferSubmissionOriginFromTranscript(transcript)
        ?? 'system_fallback',
      args,
    }),
    researchSessionId: session.researchSessionId,
  };
}

/**
 * P0-4a（BEV-368 §8.5「老会话按保守兼容规则映射」）：只在 session.submissionOrigin 缺失
 * （两列新增前创建的老会话）时才有意义的兜底推断——扫描 transcript 找 submit_answer 调用，
 * toolUseId 命中系统代提交/evidence_agent 出口的确定性常量即取对应出身，否则视为
 * legacy_researcher（WP-12 值域改名，落库字面量未变）；找不到 submit_answer 时返回
 * undefined（不得乐观判定），由调用方决定保守兜底。
 */
export function inferSubmissionOriginFromTranscript(
  transcript: TranscriptEntry[],
): SubmissionOrigin | undefined {
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    const submitCall = entry.toolCalls.find(c => c.tool === 'submit_answer');
    if (!submitCall) continue;
    return submissionOriginForToolUseId(submitCall.toolUseId);
  }
  return undefined;
}

async function resume(input: ResumeLoopInput, deps: ResearcherLoopDeps): Promise<ResearcherLoopOutcome> {
  const session = await deps.registry.loadResearchSessionV2(input.researchSessionId);
  if (!session) throw new Error(`researcher loop resume: 找不到会话 ${input.researchSessionId}`);
  const task = await deps.repository.loadTask(session.taskId);
  if (!task) throw new Error(`researcher loop resume: 找不到任务 ${session.taskId}`);
  const ctx: LoopCtx = { deps, signal: input.signal, task };

  if (input.signal.aborted) return cancelDueToAbort(deps, session.researchSessionId);

  const transcript = await deps.transcript.loadTranscript(session.researchSessionId);
  // attempts 传空数组：resumeAction（retry/finalize_only）只是 registryRecovery 给的
  // 参考标签，本驱动器一律把 pending 的 search_books/search_web 调用交给 executeSearchTurn
  // 自身的幂等机制处理（同 actionId 命中 running→retry、命中终态→重放，见 toolExecutor.ts
  // 头注释），不需要在这一层预先区分，故不必为此另外查询 attempts。
  const point = locateResumePoint(session, transcript, []);

  switch (point.kind) {
    case 'terminal':
      return outcomeForTerminal(session);
    case 'answer_pending':
      return outcomeForAnswerPending(session, transcript);
    case 'pending_tool_executions': {
      const assistantEntry = transcript.find(
        (e): e is Extract<TranscriptEntry, { kind: 'assistant' }> =>
          e.kind === 'assistant' && e.turnIndex === point.turnIndex,
      );
      if (!assistantEntry) {
        throw new Error(`researcher loop resume: 轮次 ${point.turnIndex} 缺 assistant 记录`);
      }
      const land = await landTurn({
        ctx,
        session,
        turnIndex: point.turnIndex,
        text: assistantEntry.text,
        fullToolCalls: assistantEntry.toolCalls,
        workToolUseIds: new Set(point.pending.map(p => p.toolUseId)),
        // 阶段 3：assistant 行是整行 upsert 覆盖，不原样带回本轮已落库的 Gate 判定就会把它
        // 抹掉，canonical progress 随之回退——恢复必须与崩溃前得到同一份进度。
        ...(assistantEntry.gateAssessment ? { gateAssessment: assistantEntry.gateAssessment } : {}),
        // 崩溃恰好发生在强制收口轮时，这些 pending 调用本应被拒为 research_closure_only；
        // 不传 forced 会让它们被真正执行——guard 判死后预算继续被消耗，且这一轮在 transcript
        // 里落成「正常执行轮」，把 consecutiveClosureFailures 的派生计数重置、打断 P0-1 的
        // 系统代提交升级链路。
        forced: forcedClosureDimensionOf(session) !== undefined,
      });
      if (land.kind !== 'continue') return land;
      return mainLoop(ctx, session, { resumed: true });
    }
    case 'next_model_call':
      return mainLoop(ctx, session, { resumed: true });
  }
}

export function createResearcherLoopService(deps: ResearcherLoopDeps): ResearcherLoopService {
  return {
    run: input => run(input, deps),
    resume: input => resume(input, deps),
    cancel: async researchSessionId => {
      await deps.registry.setSessionStatusV2(researchSessionId, 'cancelled');
    },
    findSession: async taskId => {
      const researchSessionId = researchSessionIdFor(taskId);
      const session = await deps.registry.loadResearchSessionV2(researchSessionId);
      return session ? { researchSessionId } : null;
    },
  };
}
