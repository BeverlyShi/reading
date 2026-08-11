/**
 * research/toolExecutor.ts — 检索工具执行器（BEV-371）
 *
 * v2 自由工具循环单轮内 search_books / search_web / read_page 调用的唯一执行入口：过闸
 * （toolGate；read_page 走 tools/readPage.ts 自己的门禁）→ 认领预算（registryStore.
 * insertAttempt）→ 并行执行 → 登记候选证据 → settle → 聚合成模型可见的 SearchToolResult。
 * 自包含模块，供 BEV-372 驱动器接入；read_page 分派（BEV-373）只在本文件加了调度分支，
 * 读页本身的门禁/抓取/提取/登记逻辑全在 tools/readPage.ts。
 *
 * 三阶段：
 *  1. 串行门禁 + claim——按 calls 顺序逐个过闸并 insertAttempt，预算在本批内递减，
 *     防止并行调用各自过闸后总量超支；本批第 4 个及以后直接 concurrency_limit。
 *     read_page 调用不在这一阶段过闸（它的门禁需要异步解析 alias 才能拿到 canonical URL），
 *     只做并发上限判定，真正的门禁+claim 挪进阶段 2 与抓取一起做（tools/readPage.ts 自成一体）。
 *  2. 并行执行——对已认领的检索调用与已过并发上限的 read_page 调用一起 Promise.allSettled，
 *     每条独立超时，互不连累。
 *  3. 登记 + settle + 聚合——命中写入候选证据登记簿，attempt 收口，组装结果。
 *
 * 幂等恢复：actionId 由 (sessionId, turnIndex, tool, args, ordinal) 确定性派生
 * （research/actionId.ts）。处理每条调用前先查 attemptById——命中即说明这条调用在
 * 本会话已经认领过（崩溃重放或本函数自身的重复调用），直接跳过闸门重新判定：
 *  - 命中 running：技术重试，沿用同一 actionId 继续执行，不重复扣费；
 *  - 命中终态：执行早已跑完（含证据登记），直接从登记簿重放结果，不重新检索。
 * 这一步是必要的，不是可选优化——若每次都重新过闸，dedupe 闸会看到「这次调用自己」
 * 上一轮留下的 fingerprint，把它误判成 duplicate_query，重放永远无法收敛。read_page 的
 * 幂等恢复由 tools/readPage.ts 自行处理（它的 actionId 基于 canonical URL 而非原始 alias
 * 输入，需要先解析 alias 才能算出，故不能复用本文件这套「先算 actionId 再查」的顺序）。
 */

import {
  aliasFor,
  bookRef,
  parseRef,
  type AcquisitionOrigin,
  type EvidenceAssessmentSummary,
  type EvidenceAssessment,
  type NormalizedSearchResult,
  type RejectionCode,
  type ResearchBudgetState,
  type ResearchProgress,
  type ResearchSessionV2,
  type ResourceDescriptor,
  type SearchAction,
  type SearchAttemptRecord,
  type SearchAttemptStatus,
  type SearchCandidateRecord,
  type SearchToolResult,
  type TranscriptEntry,
  summarizeAssessment,
} from '../protocol';
import { actionIdFor, fnv1a } from './actionId';
import { assessmentSignature, parseEvidenceAssessment } from './evidenceAssessment';
import { deriveResearchProgress } from './researchProgress';
import {
  ACTION_TIMEOUT_MS,
  MAX_BATCH_CONCURRENCY,
  NOTE_TOTAL_BUDGET_CHARS,
  TRANSCRIPT_CALL_MAX_CHARS,
  TRANSCRIPT_RESULT_MAX_CHARS,
} from './limits';
import { attemptFingerprint } from './queryFingerprint';
import { sliceByCodePoints } from '../tokens';
import { resolveResources as resolveResourcesReal, searchableBookIds, type ResolveResourcesInput } from './resourceResolver';
import { traceV2ResearcherDelivery, traceV2ToolGate } from '../traceAdapter';
import { allSourcesExhausted, GENERIC_REJECTION_MESSAGES, gateSearchCall, type GateContext } from './tools/toolGate';
import { executeReadPage, type ReadPageCall, type ReadPageDeps, type ReadPageRegistryDeps } from './tools/readPage';
import { financeSearchHints } from './tools/financeQuery';
import {
  currentBudgetRemaining as sharedCurrentBudgetRemaining,
  toModelCandidate,
  ToolAbortedError,
  ToolTimeoutError,
  runWithTimeout,
} from './tools/toolResultView';
import type { BookSearchInput } from './tools/searchBooks';
import type { WebSearchOutcome } from './tools/searchWeb';
import { buildBookDeliveryContext, createTurnDeliveryState, type TurnDeliveryState } from './tools/deliveryContext';

export type { ResolveResourcesInput };

/**
 * BEV-380：一次 executeSearchTurn 内跨并行调用共享的去重状态。
 *  - delivery：短书全文交付去重（同轮至多附一次全文，见 tools/deliveryContext.ts）。
 *  - candidateClaims：resultId → 候选登记 Promise。同轮两个 search_books 调用命中同一
 *    paragraph_chunk/url 时，各自的登记逻辑都要 await deps.registry.candidateByResultId
 *    才知道"有没有别人先登记过"——由于 Promise.allSettled 并行执行，两边都可能在对方落库
 *    之前查到"没有"，各自 registerCandidate 出两个不同别名（同一段材料在模型看来变成
 *    两条不同来源）。这里把"claim 这个 resultId"的过程本身缓存成 Promise：同一轮内第二个
 *    到达的调用直接复用第一个调用的登记结果（无论那次登记是"新建"还是"复用了跨轮的旧候选"），
 *    保证同一 resultId 在一轮内只对应一个别名。
 */
interface TurnExecutionState {
  delivery: TurnDeliveryState;
  candidateClaims: Map<string, Promise<SearchCandidateRecord>>;
  /**
   * B1-b2：待装配的交付层素材，key 是 call 在本轮 calls 里的下标（= call ordinal 的序）。
   * 执行/重放阶段只往里塞原始命中与候选记录，contextText/notice/sourceCoverage 一律由
   * 阶段 2.5 按下标升序单线程算出来（见 assembleDeliveryContexts 头注释）。
   */
  deliveryPending: Map<number, { raw: NormalizedSearchResult[]; candidates: SearchCandidateRecord[] }>;
}

function createTurnExecutionState(): TurnExecutionState {
  return { delivery: createTurnDeliveryState(), candidateClaims: new Map(), deliveryPending: new Map() };
}

/**
 * BEV-377 P0-1：search_books 命中全部来自短文档直读时附加的断言性提示——直读命中意味着
 * 继续搜同一本书不会得到任何新结果，是 no_progress 强制收口死亡螺旋的根因之一（连续两轮
 * 零新增候选 → loopGuard 强制收口 → 模型如实 complete → answerGate 拒绝 → 白付一轮
 * repair）。文案抽成常量，混合命中（部分直读部分检索）不下这个断言。
 */
export const DIRECT_READ_NOTICE =
  '本次命中的短文档来源已完整返回；继续搜索该来源不会得到新结果。'
  + '这只表示该来源已穷尽，不代表其他来源已完成，也不代表答案一定充分。';

// ── 依赖注入 ─────────────────────────────────────────────────────────────

export interface ToolExecutorRegistryDeps extends ReadPageRegistryDeps {
  /**
   * B2-b：返回 false = 幂等重放（同一动作已认领过）；action_id 哈希碰撞在 store 内直接
   * 抛 ActionIdCollisionError，本文件全部 insertAttempt 调用点因此都不做额外判定——
   * 碰撞会顺着 executeSearchTurn 冒泡到 loopDriver 显式失败，而不是静默串号。
   */
  insertAttempt: (record: SearchAttemptRecord) => Promise<boolean>;
  attemptById: (researchSessionId: string, actionId: string) => Promise<SearchAttemptRecord | null>;
  /** settleAttempt 落库的原始 NormalizedSearchResult[]；终态重放据此重建 contextText/notice */
  rawResultOf: (researchSessionId: string, actionId: string) => Promise<unknown | null>;
  settleAttempt: (
    researchSessionId: string,
    actionId: string,
    status: Exclude<SearchAttemptStatus, 'running'>,
    errorCode?: string,
    rawResult?: unknown,
  ) => Promise<boolean>;
  registerCandidate: (
    record: Omit<SearchCandidateRecord, 'aliasOrdinal'>,
  ) => Promise<SearchCandidateRecord>;
  candidateByResultId: (
    researchSessionId: string,
    resultId: string,
  ) => Promise<SearchCandidateRecord | null>;
  candidatesByAction: (
    researchSessionId: string,
    actionId: string,
  ) => Promise<SearchCandidateRecord[]>;
  seenEffectiveFingerprints: (researchSessionId: string) => Promise<Set<string>>;
  /**
   * P1-1（BEV-368 §8.7）→ #10 改为轮级：本会话已有效消耗（非 rejected/failed）过的
   * evidence-gap 组合指纹 → 占用过它的 turn_index 集合，供 research/tools/toolGate.ts
   * 第 7 道闸判定（本文件先剔除当前轮再换算成轮数）。可选——未接线时按空 Map 处理，等价于
   * 「本会话尚无 gap 被消耗过」，只影响携带了非空 gapId 的调用，不影响向后兼容路径。
   */
  consumedGapFingerprints?: (researchSessionId: string) => Promise<Map<string, Set<number>>>;
  /**
   * 方案 4b：与 consumedGapFingerprints 同源的另一面——同一批 attempt 行，带上 query 原文，
   * 供 toolGate 第 7 道闸判「第 3 轮是不是实质换了措辞」。
   */
  consumedGapQueries?: (
    researchSessionId: string,
  ) => Promise<Map<string, Array<{ turnIndex: number; query: string }>>>;
  deriveBudgetState: (researchSessionId: string) => Promise<ResearchBudgetState>;
  completedSourceRefs?: (researchSessionId: string) => Promise<Set<string>>;
  /**
   * P0-3：本会话已登记候选的全部别名序号，供 Evidence Assessment 的 supportingAliases
   * 合法性校验（research/tools/toolGate.ts 第 8 道闸）。可选——未接线时按空集处理，等价于
   * 「任何 supportingAlias 都判非法」，只影响携带了 assessment 的调用，不影响向后兼容路径。
   */
  knownAliasOrdinals?: (researchSessionId: string) => Promise<Set<number>>;
  /**
   * P0-3：Evidence Assessment 显示全部 required 维度已 supported、却仍请求继续检索时，
   * 门禁拒绝该调用（all_required_supported）的同时落此标记（见 persistence/
   * registrySessionStore.ts markSemanticSufficientClosure）。可选——未接线时只是不落
   * closureReason，不影响拒绝本身生效。
   */
  markSemanticSufficientClosure?: (researchSessionId: string) => Promise<void>;
  /**
   * #16：本会话内是否已发生过至少一次 assessment_required 拒绝（防死锁一次性豁免开关的
   * 持久化基线，见 research/tools/toolGate.ts 第 9 道闸）。可选——未接线时按 false 处理，
   * 等价于「本会话尚未发生过该拒绝」，即始终按首次判定处理（不放宽），不影响向后兼容路径。
   */
  assessmentViolationOccurred?: (researchSessionId: string) => Promise<boolean>;
}

export interface ToolExecutorDeps extends Pick<ReadPageDeps, 'readWebpage'> {
  registry: ToolExecutorRegistryDeps;
  resolveResources: (input: ResolveResourcesInput) => Promise<ResourceDescriptor[]>;
  webAvailable: () => Promise<boolean>;
  searchBooks: (input: BookSearchInput) => Promise<NormalizedSearchResult[]>;
  searchWeb: (action: SearchAction) => Promise<WebSearchOutcome>;
}

export interface ExecuteTurnCall {
  toolUseId: string;
  tool: 'search_books' | 'search_web' | 'read_page';
  input: Record<string, unknown>;
  argumentError?: 'invalid_json';
  /**
   * 阶段 5（§3.7）：Runtime 合成动作的出身（TranscriptToolCall.acquisition.origin 原样透传）。
   * 只有 'coverage_policy' 会改变门禁行为：覆盖遍历动作服务整个 scope、不带 canonical gap，
   * 因此豁免「全部 required 已 supported 即禁止再检索」那道闸（与 turn 0 的 coverage
   * bootstrap 同一条豁免语义）。缺省=模型自主调用或与门禁无关的出身。
   */
  acquisitionOrigin?: AcquisitionOrigin;
  /** 该轮 assistant 消息内 1-based 位置，与 registryRecovery/actionId 的约定一致 */
  ordinal: number;
}

export interface ExecuteTurnInput {
  session: ResearchSessionV2;
  turnIndex: number;
  calls: ExecuteTurnCall[];
  /** Probe 在 begin_research 中建立的入口清单；旧会话缺失时不做结构冻结校验。 */
  entranceAssessment?: EvidenceAssessment;
  /** 当前 assistant 已落库的完整 transcript；归约器只消费已有 tool_result 的历史调用。 */
  transcript?: TranscriptEntry[];
  /** 测试可直接注入；生产路径从 transcript 归约。 */
  researchProgress?: ResearchProgress;
  /** 生产恒 true：canonical prior 缺失时拒绝 proposal，不走兼容 last-write-wins。 */
  requireCanonicalProgress?: boolean;
  /** 整轮研究的取消信号。可选——纯函数式测试无需构造一个恒不触发的 AbortController */
  signal?: AbortSignal;
}

/** 生产默认 resolveResources 绑定，供 BEV-372 组装 ToolExecutorDeps 时直接复用 */
export const defaultResolveResources = resolveResourcesReal;

// ── 超时 / 取消：ToolTimeoutError/ToolAbortedError/runWithTimeout 均从 tools/toolResultView.ts
// 导入（BEV-373 抽出，供 tools/readPage.ts 共用同一套超时/取消语义与错误类型）。

// ── 小工具 ───────────────────────────────────────────────────────────────

/** 模型给的 targetRefs（未经 scope 校验）解析成 book id 集合，仅用于拒绝记录的落库字段 */
function idsFromRawTargetRefs(input: Record<string, unknown>): string[] {
  const refs = Array.isArray(input.targetRefs)
    ? input.targetRefs.filter((v): v is string => typeof v === 'string')
    : [];
  const ids = new Set<string>();
  for (const ref of refs) {
    const parsed = parseRef(ref);
    if (parsed && (parsed.kind === 'book' || parsed.kind === 'chapter')) ids.add(parsed.id);
  }
  return [...ids];
}

/** attempt.targetRefs（落库时是 bookRef(id) 形式）反解回 book id，供 running 重试复用 */
function idsFromStoredRefs(refs: string[]): string[] {
  const ids = new Set<string>();
  for (const ref of refs) {
    const parsed = parseRef(ref);
    if (parsed && (parsed.kind === 'book' || parsed.kind === 'chapter')) ids.add(parsed.id);
  }
  return [...ids];
}

const FRESHNESS_VALUES = new Set(['day', 'week', 'month', 'year']);

function validFreshness(value: unknown): SearchAction['freshness'] {
  return typeof value === 'string' && FRESHNESS_VALUES.has(value)
    ? (value as SearchAction['freshness'])
    : undefined;
}

const TOPIC_VALUES = new Set(['general', 'news', 'finance']);

function validTopic(value: unknown): SearchAction['topic'] {
  return typeof value === 'string' && TOPIC_VALUES.has(value)
    ? (value as SearchAction['topic'])
    : undefined;
}

/**
 * 特斯拉方案 2：SearchAction 的 topic/freshness 在生产路径上一直是死字段——Gate 产 query
 * 之后，nextQueries 协议里没有这两项，call.input 上恒为 undefined，webSearchService 那条
 * 「topic=finance 强制 Tavily 主通道」的路由永远走不到。这里是它们**唯一的写入点**：模型
 * （或未来重新带上字段的 Gate）显式给了就一律尊重，只有 undefined 时才用代码侧的行情分类器
 * （tools/financeQuery.ts，纯关键词判定、不过模型）兜底。只对 search_web 生效——
 * search_books 走书内检索，两个参数对它没有意义。
 */
export function searchRouteHints(
  tool: 'search_books' | 'search_web',
  query: string,
  input: Record<string, unknown>,
): { freshness?: SearchAction['freshness']; topic?: SearchAction['topic'] } {
  const freshness = validFreshness(input.freshness);
  const topic = validTopic(input.topic);
  if (tool !== 'search_web') return { freshness, topic };

  const hints = financeSearchHints(query);
  return { freshness: freshness ?? hints.freshness, topic: topic ?? hints.topic };
}

/**
 * P0-2：queryLanguage 是可观测的意图信息，本轮只透传到 trace（见 traceAdapter.ts
 * ToolGateTraceInfo），不参与门禁判定、不落 SearchAttemptRecord。
 *
 * P0-3 更新：gapId 现在会参与门禁判定（research/tools/toolGate.ts 第 8 道闸，只在本次调用
 * 携带了合法解析的 assessment 时生效），这里仍然只是把它连同 assessment 摘要一起透传到
 * trace，不重复判定逻辑——判定结果（pass / gap_not_open / all_required_supported /
 * invalid_assessment_alias）已经体现在 traceV2ToolGate 的 verdict 字段里。
 */
function traceIntentFields(input: Record<string, unknown>): {
  queryLanguage?: string;
  gapId?: string;
  assessment?: EvidenceAssessmentSummary;
} {
  const queryLanguage = typeof input.queryLanguage === 'string' && input.queryLanguage.trim()
    ? input.queryLanguage.trim()
    : undefined;
  const gapId = typeof input.gapId === 'string' && input.gapId.trim() ? input.gapId.trim() : undefined;
  const assessment = parseEvidenceAssessment(input.assessment);
  return {
    ...(queryLanguage ? { queryLanguage } : {}),
    ...(gapId ? { gapId } : {}),
    ...(assessment ? { assessment: summarizeAssessment(assessment) } : {}),
  };
}

/** 薄包装：保留旧调用点签名（deps, sessionId），委托给 tools/toolResultView.ts 的共享实现 */
async function currentBudgetRemaining(
  deps: ToolExecutorDeps,
  researchSessionId: string,
): Promise<{ searchCalls: number; pageReads: number }> {
  return sharedCurrentBudgetRemaining(deps.registry.deriveBudgetState, researchSessionId);
}

// ── research_not_started 独立拒绝（无 session 陪伴的驱动器分支专用）────────

/** 无 session 即无预算真值：填 0/0 而非留空，调用方不必再对 budgetRemaining 做存在性判断 */
export function rejectNotStarted(toolUseId: string): SearchToolResult {
  return {
    toolUseId,
    status: 'rejected',
    rejection: {
      code: 'research_not_started',
      message: GENERIC_REJECTION_MESSAGES.research_not_started,
    },
    candidates: [],
    budgetRemaining: { searchCalls: 0, pageReads: 0 },
  };
}

// ── 单条调用：终态重放（跳过闸门与执行，直接从登记簿重建结果）──────────────
//
// 这条重放路径专门覆盖「settleAttempt 已落库、但 tool_result 消息还没写进 transcript
// 就崩溃」的窗口——重启后重建 candidates，不重新执行、不重新登记。
//
// B1-b：候选重建以 rawResultOf（settleAttempt 落库的原始 NormalizedSearchResult[]）为准，
// 按 raw 顺序逐条 candidateByResultId 查回登记行。**不能**用 candidatesByAction 当主路径：
// candidate 行只挂在「首次登记它的那个 action」名下，同一 resultId 被本会话更早的调用登记
// 过时（跨轮复用，或同轮两个调用命中同一 chunk），本次 attempt 名下一条候选都没有——重放
// 会写出候选整体丢失的 tool_result，模型看不到那批 src_N，后续引用/晋升直接缺料。
//
// 不去重：fresh 路径对同一 resultId 出现两次的 raw 会输出两条同别名候选（见 runExecuteEntry
// 的逐条 claim），重放必须逐条镜像同一形状，才谈得上「字节相同」。查库结果用局部 Map 缓存，
// 缓存的是查询而不是输出。查不到候选行（登记事故/外部改库）时 warn 后跳过该条，不阻塞重放。
//
// contextText（BEV-368 方案 D）与 notice（BEV-377 P0-1 直读断言）同样从 rawResults 重算，
// 判定口径与 runExecuteEntry 首次执行完全同源（allDirectReadHits/buildBookDeliveryContext）。
// rawResult 缺失或形状不符（老数据 raw_result 为 NULL）时**必须回落** candidatesByAction，
// 否则老会话 resume 会拿到空候选。

/**
 * rawResultOf 反序列化守卫：只做结构性最小校验（数组 + 每项带 resultRef/source），
 * 不逐字段复刻 NormalizedSearchResult——这里的消费方（buildBookDeliveryContext 与
 * directRead 判定）都对缺字段免疫，过度校验反而让旧格式数据整批作废。
 */
function asNormalizedResults(raw: unknown): NormalizedSearchResult[] | null {
  if (!Array.isArray(raw)) return null;
  const ok = raw.every(
    (item) => typeof item === 'object' && item !== null
      && typeof (item as { resultRef?: unknown }).resultRef === 'string'
      && typeof (item as { source?: unknown }).source === 'string',
  );
  return ok ? (raw as NormalizedSearchResult[]) : null;
}

/**
 * BEV-377 P0-1：全部命中都来自直读才下断言——混合命中（部分直读部分检索）说明这本书
 * 还有别的段落没被这次 query 覆盖到，"再搜没有新结果"不成立，不能附加这句提示。
 * 首次执行（runExecuteEntry）与终态重放（buildTerminalReplayResult）共用，保证两条
 * 路径对同一批结果给出同一个 notice。
 */
function allDirectReadHits(results: NormalizedSearchResult[]): boolean {
  return results.length > 0 && results.every(result => result.directRead === true);
}

function sourceCoverageOf(results: NormalizedSearchResult[]) {
  const byRef = new Map<string, NonNullable<NormalizedSearchResult['sourceCoverage']>>();
  for (const result of results) {
    if (result.sourceCoverage) byRef.set(result.sourceCoverage.sourceRef, result.sourceCoverage);
  }
  return [...byRef.values()];
}

function coverageContextOf(results: NormalizedSearchResult[]): string | undefined {
  const blocks = [...new Set(
    results.map(result => result.coverageContext).filter((value): value is string => Boolean(value)),
  )];
  return blocks.length > 0 ? blocks.join('\n\n') : undefined;
}

function isWholeBookStructuralBootstrap(results: NormalizedSearchResult[]): boolean {
  return results.length > 0 && results.every(result => {
    const coverage = result.sourceCoverage;
    return coverage?.reason === 'structural_sample'
      && parseRef(coverage.sourceRef)?.kind === 'book';
  });
}

/**
 * B1-b：按 raw 结果顺序逐条查回登记簿里的候选行（跨 attempt 复用的候选也能查到，
 * 因为 candidateByResultId 按 (session, resultId) 定位而不是按 action_id）。
 * 逐条输出、不去重——fresh 路径同 resultId 出现两次就输出两条，重放照样输出两条。
 */
async function rebuildCandidatesFromRaw(
  deps: ToolExecutorDeps,
  researchSessionId: string,
  rawResults: NormalizedSearchResult[],
): Promise<SearchCandidateRecord[]> {
  const looked = new Map<string, SearchCandidateRecord | null>();
  const candidates: SearchCandidateRecord[] = [];
  for (const result of rawResults) {
    let record = looked.get(result.resultRef);
    if (record === undefined) {
      record = await deps.registry.candidateByResultId(researchSessionId, result.resultRef);
      looked.set(result.resultRef, record);
    }
    if (!record) {
      console.warn('[agentV2] 终态重放：候选缺失，跳过该条', {
        researchSessionId,
        resultRef: result.resultRef,
      });
      continue;
    }
    candidates.push(record);
  }
  return candidates;
}

async function buildTerminalReplayResult(
  deps: ToolExecutorDeps,
  researchSessionId: string,
  index: number,
  toolUseId: string,
  attempt: SearchAttemptRecord,
  turnState: TurnExecutionState,
): Promise<SearchToolResult> {
  const budgetRemaining = await currentBudgetRemaining(deps, researchSessionId);
  if (attempt.status === 'rejected' || attempt.status === 'failed') {
    const code = (attempt.errorCode as RejectionCode | undefined)
      ?? (attempt.status === 'rejected' ? 'source_unavailable' : 'search_failed');
    return {
      toolUseId,
      status: attempt.status,
      rejection: { code, message: GENERIC_REJECTION_MESSAGES[code] ?? GENERIC_REJECTION_MESSAGES.search_failed },
      candidates: [],
      budgetRemaining,
    };
  }
  const status = attempt.status === 'empty' ? 'empty' : 'ok';
  const rawResults = asNormalizedResults(
    await deps.registry.rawResultOf(researchSessionId, attempt.actionId),
  );
  const candidates = rawResults
    ? await rebuildCandidatesFromRaw(deps, researchSessionId, rawResults)
    : await deps.registry.candidatesByAction(researchSessionId, attempt.actionId);

  // 交付层三件套（contextText/notice/sourceCoverage）留给阶段 2.5 顺序装配，这里只登记
  // 素材。rawResults 为 null（老数据）时登记空数组：与旧实现一致地产出 sourceCoverage: []，
  // 而 contextText/notice 对空输入本就恒为空。
  if (attempt.tool === 'search_books' && attempt.status === 'completed') {
    turnState.deliveryPending.set(index, { raw: rawResults ?? [], candidates });
  }
  return {
    toolUseId,
    status,
    candidates: candidates.map(toModelCandidate),
    budgetRemaining,
  };
}

// ── 单条调用：真正执行（阶段 2 + 3）─────────────────────────────────────────

interface ExecuteEntry {
  index: number;
  toolUseId: string;
  actionId: string;
  tool: 'search_books' | 'search_web';
  query: string;
  freshness?: SearchAction['freshness'];
  topic?: SearchAction['topic'];
  resolvedTargetIds: string[];
  resolvedTargetRefs: string[];
}

/** read_page 通过并发上限判定后待执行的调用；门禁/claim/抓取全在 executeReadPage 内部完成 */
interface ReadPageEntry {
  index: number;
  toolUseId: string;
  input: Record<string, unknown>;
  ordinal: number;
}

async function runReadPageEntry(
  entry: ReadPageEntry,
  deps: ReadPageDeps,
  session: ResearchSessionV2,
  turnIndex: number,
  results: SearchToolResult[],
  signal?: AbortSignal,
): Promise<void> {
  const call: ReadPageCall = { toolUseId: entry.toolUseId, input: entry.input, ordinal: entry.ordinal };
  results[entry.index] = await executeReadPage({ session, turnIndex, call }, deps, signal);
}

/**
 * BEV-380：认领（登记或复用）一个 resultId 对应的候选，同一轮内对同一 resultId 的并发
 * 认领请求共享同一个 Promise——见 TurnExecutionState.candidateClaims 头注释。
 * claims.get/claims.set 之间不能有 await：两次调用若都命中「未认领」，必须让先同步执行到
 * 这里的那次先把 Promise 塞进 map，另一次才能拿到同一个 Promise 而不是各自起一次注册。
 */
async function claimCandidateForResult(
  result: NormalizedSearchResult,
  actionId: string,
  researchSessionId: string,
  deps: ToolExecutorDeps,
  claims: Map<string, Promise<SearchCandidateRecord>>,
): Promise<SearchCandidateRecord> {
  const resultId = result.resultRef;
  const inFlight = claims.get(resultId);
  if (inFlight) return inFlight;

  const claim = (async (): Promise<SearchCandidateRecord> => {
    // 同 session 内已有同 resultId 的候选（别的 query 搜回同一 chunk/url，可能来自更早的
    // 轮次）：复用其 alias，不新建一条重复的候选行——alias 与已有引用保持一致，模型才不会
    // 看到同一段材料挂了两个不同编号。
    const existing = await deps.registry.candidateByResultId(researchSessionId, resultId);
    if (existing) return existing;
    const candidateRef = `cand_${fnv1a(`${actionId}|${resultId}`)}`;
    // BEV-378：web 摘要不再强制 citable=false——反爬/重 JS 行情页 read_page 必败，靠
    // read_page 晋升引用资格会造成「答案在 snippet 里却永远凑不出合法引用」的死锁
    // （见 tools/searchWeb.ts toResult：url 非空才 citable=true，摘要自带真实出处即可
    // 直接引用）。语义把关（主张是否真的被引文原文支持）完全交给终端审查环节，不再
    // 靠这道出身代理信号重复把关。book 侧沿用底层判定——有 CFI 才 true，不再覆盖。
    const citable = result.citable;
    // P0-1：coverage 骨架逐章条目（sourceCoverage.reason === 'skeleton_first_paragraph'）
    // 是结构占位证据（snippet 只是章节标题，正文只有随机首段）——打个标记随 sourceFacts
    // 落库，供 systemForcedSubmit 过滤，不让随机首段被系统代提交当成事实性主张的依据。
    // 不含 'structural_sample'：那是 resultsFromRead 产出的真实章节正文截断读取（精确章节
    // 读取被截断 / 低信息量目录降级分支的引言首章样本），snippet 是实打实的正文，不应被
    // 一并误伤——否则降级分支书籍的系统代提交会因候选全被滤空而产出空 draft（行为回归）。
    const structuralSample = result.sourceCoverage?.reason === 'skeleton_first_paragraph';
    // P0-3B：contextNote 不进 sourceFacts——那会把「可引用来源事实」和「不可引用导航注释」
    // 混在同一个 JSON blob 里，验真语料（quoteVerification.verificationCorpusOf）与晋升链路
    // 只读 sourceFacts.text，理论上不受影响，但混进去仍会让边界只靠"没人去读它"立住，不是
    // 类型层面的保证。单独摘出来，走独立列（registerCandidate 的顶层 contextNote 参数）。
    const { contextNote, ...bookFactsRest } = (result.book ?? {}) as unknown as
      Record<string, unknown> & { contextNote?: string };
    const sourceFacts = result.source === 'book'
      ? {
          ...bookFactsRest,
          ...(structuralSample ? { structuralSample: true } : {}),
        }
      // NormalizedWebResult 本身不带 title（title 在 NormalizedSearchResult 顶层）；
      // 补进 sourceFacts，否则复用/重放路径（只读 sourceFacts）拼不出 source 标签。
      : { ...(result.web as unknown as Record<string, unknown>), title: result.title };
    return deps.registry.registerCandidate({
      candidateRef,
      actionId,
      researchSessionId,
      sourceType: result.source,
      citable,
      resultId,
      snippet: result.snippet.slice(0, TRANSCRIPT_RESULT_MAX_CHARS),
      sourceFacts,
      // 检索摘要（无论书内还是联网）：origin 一律 'search'，与 read_page 抽取产物区分，
      // 供 tools/readPage.ts 的门禁判定「这个别名是不是已经读页产出的」。
      origin: 'search',
      // P0-3B：登记时固化本次交付用的注释；恢复/重放只读这一列（见 registry.ts
      // SearchCandidateRecord.contextNote 头注释），不重新截断——toResult() 已按
      // NOTE_MAX_CHARS_PER_CANDIDATE 截过，这里原样传递。
      ...(result.source === 'book' && contextNote ? { contextNote } : {}),
    });
  })();

  claims.set(resultId, claim);
  try {
    return await claim;
  } catch (error) {
    claims.delete(resultId); // 失败不缓存，允许同轮内后续同 resultId 的认领重试
    throw error;
  }
}

async function runExecuteEntry(
  entry: ExecuteEntry,
  deps: ToolExecutorDeps,
  researchSessionId: string,
  bookTitles: Map<string, string>,
  results: SearchToolResult[],
  turnState: TurnExecutionState,
  evidenceGoal: 'coverage' | 'relevance',
  signal?: AbortSignal,
): Promise<void> {
  try {
    const outcome = await runWithTimeout<{ results: NormalizedSearchResult[]; unavailable: boolean }>(
      async () => {
        if (entry.tool === 'search_books') {
          const action: SearchAction = {
            actionId: entry.actionId,
            // v2 自由工具循环没有 v1 的「问题」概念，questionId 只是满足 SearchAction 形状要求
            // 的占位值——searchBooks/searchWeb 内部都不读取它。
            questionId: 'loop',
            source: 'book',
            query: entry.query,
            targetRefs: entry.resolvedTargetRefs,
          };
          const bookResults = await deps.searchBooks({
            action,
            searchableBookIds: entry.resolvedTargetIds,
            bookTitles,
            evidenceGoal,
            resolvedTargetRefs: entry.resolvedTargetRefs,
          });
          return { results: bookResults, unavailable: false };
        }
        const action: SearchAction = {
          actionId: entry.actionId,
          questionId: 'loop',
          source: 'web',
          query: entry.query,
          ...(entry.freshness ? { freshness: entry.freshness } : {}),
          ...(entry.topic ? { topic: entry.topic } : {}),
        };
        return deps.searchWeb(action);
      },
      ACTION_TIMEOUT_MS,
      signal,
    );

    if (outcome.unavailable) {
      await deps.registry.settleAttempt(researchSessionId, entry.actionId, 'failed', 'source_unavailable');
      results[entry.index] = {
        toolUseId: entry.toolUseId,
        status: 'failed',
        rejection: { code: 'source_unavailable', message: GENERIC_REJECTION_MESSAGES.source_unavailable },
        candidates: [],
        budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
      };
      return;
    }

    if (outcome.results.length === 0) {
      await deps.registry.settleAttempt(researchSessionId, entry.actionId, 'empty', undefined, outcome.results);
      results[entry.index] = {
        toolUseId: entry.toolUseId,
        status: 'empty',
        candidates: [],
        budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
      };
      return;
    }

    const candidateRecords: SearchCandidateRecord[] = [];
    for (const result of outcome.results) {
      const record = await claimCandidateForResult(
        result,
        entry.actionId,
        researchSessionId,
        deps,
        turnState.candidateClaims,
      );
      candidateRecords.push(record);
    }

    await deps.registry.settleAttempt(
      researchSessionId,
      entry.actionId,
      'completed',
      undefined,
      outcome.results,
    );
    // BEV-368 方案 D + BEV-380 同轮去重：交付层上下文增强不在这里算——并行执行下多个
    // search_books 调用共享同一个 TurnDeliveryState，谁先跑到谁拿全文，归属随机。素材
    // 登记在 turnState.deliveryPending，由阶段 2.5 按 call 序单线程装配（见其头注释）。
    if (entry.tool === 'search_books') {
      turnState.deliveryPending.set(entry.index, { raw: outcome.results, candidates: candidateRecords });
    }
    results[entry.index] = {
      toolUseId: entry.toolUseId,
      status: 'ok',
      candidates: candidateRecords.map(toModelCandidate),
      budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
    };
  } catch (error) {
    // 超时与取消都归 'timeout'：对模型而言二者都是「这条检索没跑完」，取消不是一种
    // 独立的拒绝语义（见 RejectionCode 头注释，两者共用同一套 status='failed' 展示形状）。
    const code: RejectionCode = error instanceof ToolTimeoutError || error instanceof ToolAbortedError
      ? 'timeout'
      : 'search_failed';
    await deps.registry.settleAttempt(researchSessionId, entry.actionId, 'failed', code);
    results[entry.index] = {
      toolUseId: entry.toolUseId,
      status: 'failed',
      rejection: { code, message: GENERIC_REJECTION_MESSAGES[code] },
      candidates: [],
      budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
    };
  }
}

// ── 阶段 2.5：交付层上下文顺序装配 ────────────────────────────────────────

/**
 * B1-b2：contextText / notice / sourceCoverage 统一在这里算，不在 runExecuteEntry 或
 * buildTerminalReplayResult 里各算各的。
 *
 * 设计契约：
 *  - **归属由 call ordinal 唯一决定**。这些字段依赖跨调用的共享去重状态（短书全文同轮只附
 *    一次、长书邻接块跨候选去重），并行执行时「谁先跑完谁拿到全文」是竞态，同一批调用两次
 *    执行可能把全文挂到不同的 tool_result 上。改成按下标升序单线程装配后，同一批命中永远
 *    产出同一份归属，重放与首跑一致。
 *  - **部分重放的信息缺口接受「至多冗余」**。恢复时只有未落 transcript 的那些调用会重新
 *    装配，TurnDeliveryState 是全新的，早已落库的 tool_result 里带过的全文对它不可见——
 *    最坏情况是同一本短书的全文在整段 transcript 里重复交付一次（冗余、可读性略降），
 *    绝不会反过来产生「指向根本不存在的别名」的悬空短桩（fresh 状态起步，短桩只可能引用
 *    本次装配中真的附过全文的别名）。宁可多给一份原文，不可给一句指不到东西的提示。
 *  - 判定口径（isWholeBookStructuralBootstrap / coverageContextOf / allDirectReadHits /
 *    sourceCoverageOf）原样复用，拼接顺序与旧 fresh 路径逐字节一致：coverageContext 在前、
 *    交付上下文在后，'\n\n' 连接，空串不写字段。
 */
async function assembleDeliveryContexts(
  results: SearchToolResult[],
  turnState: TurnExecutionState,
): Promise<void> {
  const indexes = [...turnState.deliveryPending.keys()].sort((a, b) => a - b);
  for (const index of indexes) {
    const pending = turnState.deliveryPending.get(index);
    const result = results[index];
    if (!pending || !result || result.status !== 'ok') continue;
    const resultAliases = new Map(
      pending.candidates
        .filter((c): c is SearchCandidateRecord & { resultId: string } => Boolean(c.resultId))
        .map((c) => [c.resultId, aliasFor(c.aliasOrdinal)]),
    );
    // B1-c 修正：预算决策前移到装配时点。旧实现让交付上下文先按 3500 成型、再在
    // enforceCallBudget 里被 snippet 挤掉——既白做一遍重 IO，又让交付层常态失效。
    // 这里先算出 contextText 能用多少：单调用额度减去 snippet 与 contextNote 已占的部分
    // （P0-3B：note 计入同一份预算，否则装配阶段算出的额度会偏乐观，note 一进来就把
    // contextText 挤爆），coverageContext 与其分隔符一并从中扣除。
    //
    // RAG 邻接扩展 P0：这里曾有 CONTEXT_TEXT_FLOOR_CHARS 的 800 字保底席位，现已取消——
    // 保底会让「候选正文吃满 6900 + contextText 拿走 800」冲破 7000，而 enforceCallBudget
    // 的最后一段是从末位候选清 snippet，被清的恰好是刚晋升的邻接候选（有 alias 没内容的
    // 空壳）。新优先级：候选正文 > contextText > note，contextText 有多少空间用多少，
    // 可以被压到 0（额度不足时装配阶段直接跳过，不白做一遍重 IO）。
    const coverageContext = coverageContextOf(pending.raw);
    const snippetTotal = result.candidates.reduce((sum, c) => sum + c.snippet.length, 0);
    const noteTotal = result.candidates.reduce((sum, c) => sum + (c.contextNote?.length ?? 0), 0);
    const contextBudget = Math.max(0, TRANSCRIPT_CALL_MAX_CHARS - snippetTotal - noteTotal);
    const deliveryBudget = contextBudget - (coverageContext ? coverageContext.length + 2 : 0);
    const deliveryContext = isWholeBookStructuralBootstrap(pending.raw) || deliveryBudget <= 0
      ? undefined
      : await buildBookDeliveryContext(pending.raw, resultAliases, turnState.delivery, deliveryBudget);
    const contextText = [coverageContext, deliveryContext].filter(Boolean).join('\n\n');
    results[index] = {
      ...result,
      ...(contextText ? { contextText } : {}),
      ...(allDirectReadHits(pending.raw) ? { notice: DIRECT_READ_NOTICE } : {}),
      sourceCoverage: sourceCoverageOf(pending.raw),
    };
  }
}

/**
 * B1-c：单条 tool_result 的模型可见文本守 TRANSCRIPT_CALL_MAX_CHARS，
 * total = Σ candidates[].snippet.length + contextText.length。
 *
 * 两条修正：
 *  - contextText 此前完全不计入预算（它常常比全部 snippet 加起来还长），单轮真实回灌量
 *    可达账面的数倍；
 *  - 记账口径从「整轮聚合」改为「逐调用」，纯按字符长度、零跨调用状态。部分重放时批次
 *    变小不会改变任何一条已算过的结果，transcript 前缀因而稳定。
 *
 * 让位优先级（RAG 邻接扩展 P0 重排）：**候选正文 > contextText > note**。
 * contextText 的额度已经在阶段 2.5 装配时按同一口径分配好（见 assembleDeliveryContexts），
 * 这里只是兜底——coverageContext 不受装配预算约束，长得离谱时在这里按「候选正文之外的
 * 剩余额度」截一刀，可以截到 0；随后清 note，仍超限才轮到从末位候选清 snippet（保留 alias
 * 与 source，模型仍知道「这里有一条候选」）。
 *
 * 最后一段是纯兜底，正常账本下永远走不到：Σ snippet 上界 6900（见 limits.ts 账本）恒 < 7000，
 * 只有 snippet 自身吃穿上限才会触发。**清 snippet = 制造「有 alias 没内容」的空壳候选**，
 * 是这条链路最忌讳的事故形态，故 contextText 必须先让干净。
 */
function enforceCallBudget(result: SearchToolResult): void {
  // P0-3B：note 先过自己独立的总量上限（NOTE_TOTAL_BUDGET_CHARS），与下方整体记账无关——
  // note 不该无节制挤占单调用总预算。无注释候选 noteTotal 恒为 0，这一步是空操作。
  let noteTotal = result.candidates.reduce((sum, c) => sum + (c.contextNote?.length ?? 0), 0);
  for (let i = result.candidates.length - 1; i >= 0 && noteTotal > NOTE_TOTAL_BUDGET_CHARS; i--) {
    const note = result.candidates[i].contextNote;
    if (!note) continue;
    noteTotal -= note.length;
    result.candidates[i].contextNote = undefined;
  }

  const snippetTotal = result.candidates.reduce((sum, c) => sum + c.snippet.length, 0);
  let total = snippetTotal + noteTotal + (result.contextText?.length ?? 0);
  if (total <= TRANSCRIPT_CALL_MAX_CHARS) return;

  if (result.contextText !== undefined) {
    // 候选正文绝对优先：room 只取「上限减去正文与 note」，没有下限保底（旧的 800 保底
    // 原本是为了不让 note 把 contextText 挤光，note 预算清零后它只剩下反效果——顶着
    // 保底不切 contextText，就只能去清候选 snippet）。
    const room = Math.max(0, TRANSCRIPT_CALL_MAX_CHARS - snippetTotal - noteTotal);
    if (result.contextText.length > room) {
      result.contextText = sliceByCodePoints(result.contextText, room);
    }
    total = snippetTotal + noteTotal + result.contextText.length;
  }
  if (total <= TRANSCRIPT_CALL_MAX_CHARS) return;

  // 先清 note 再清 snippet——note 是辅助信息，不是引用来源，让位优先级更高。
  for (let i = result.candidates.length - 1; i >= 0 && total > TRANSCRIPT_CALL_MAX_CHARS; i--) {
    const note = result.candidates[i].contextNote;
    if (!note) continue;
    total -= note.length;
    result.candidates[i].contextNote = undefined;
  }
  if (total <= TRANSCRIPT_CALL_MAX_CHARS) return;

  for (let i = result.candidates.length - 1; i >= 0 && total > TRANSCRIPT_CALL_MAX_CHARS; i--) {
    total -= result.candidates[i].snippet.length;
    result.candidates[i].snippet = '';
  }
}

/**
 * P1-3a：同时记住 raw result 的来源长度与 enforceCallBudget 前的摘录长度，
 * 区分「来源 → 摘录」和「摘录 → 模型交付」两层截断，只记长度而不复制正文。
 */
function snapshotDeliverySizes(result: SearchToolResult, raw?: NormalizedSearchResult[]): {
  snippetSourceChars: number[];
  snippetExcerptChars: number[];
  noteSourceChars: Array<number | undefined>;
  noteExcerptChars: Array<number | undefined>;
  contextTextChars?: number;
} {
  return {
    snippetSourceChars: result.candidates.map((c, i) => raw?.[i]?.snippetSourceChars ?? c.snippet.length),
    snippetExcerptChars: result.candidates.map(c => c.snippet.length),
    // undefined=该候选本就没有 note（区别于「有 note 但被清空」）。
    noteSourceChars: result.candidates.map((c, i) => raw?.[i]?.contextNoteSourceChars ?? c.contextNote?.length),
    noteExcerptChars: result.candidates.map(c => c.contextNote?.length),
    contextTextChars: result.contextText?.length,
  };
}

function deliveryTraceInfoFor(
  result: SearchToolResult,
  before: {
    snippetSourceChars: number[];
    snippetExcerptChars: number[];
    noteSourceChars: Array<number | undefined>;
    noteExcerptChars: Array<number | undefined>;
    contextTextChars?: number;
  },
) {
  const contextTextDeliveredChars = result.contextText?.length ?? 0;
  return {
    toolUseId: result.toolUseId,
    candidates: result.candidates.map((c, i) => {
      const originalChars = before.snippetSourceChars[i] ?? c.snippet.length;
      const excerptChars = before.snippetExcerptChars[i] ?? c.snippet.length;
      const noteOriginalChars = before.noteSourceChars[i];
      const noteExcerptChars = before.noteExcerptChars[i];
      return {
        alias: c.alias,
        snippetOriginalChars: originalChars,
        snippetExcerptChars: excerptChars,
        snippetDeliveredChars: c.snippet.length,
        snippetTruncated: c.snippet.length < originalChars,
        // P0-3B：trace 记录 note 原始/交付长度与截断标志——只在该候选原本就带 note 时才写，
        // 与 contextText 的「只在原本存在时才记」口径一致。
        ...(noteOriginalChars !== undefined
          ? {
              noteOriginalChars,
              noteExcerptChars: noteExcerptChars ?? 0,
              noteDeliveredChars: c.contextNote?.length ?? 0,
              noteTruncated: (c.contextNote?.length ?? 0) < noteOriginalChars,
            }
          : {}),
      };
    }),
    ...(before.contextTextChars !== undefined
      ? { contextTextOriginalChars: before.contextTextChars, contextTextDeliveredChars }
      : {}),
    contextTextTruncated: before.contextTextChars !== undefined && contextTextDeliveredChars < before.contextTextChars,
  };
}

/**
 * #10：同一批检索调用是否对同一份证据状态「各说各话」。只比较能解析出 assessment 的调用
 * （缺 assessment 由闸门的 assessment_required 单独负责），比较用规范化签名——维度/别名顺序
 * 不同不算冲突，见 research/evidenceAssessment.ts assessmentSignature。
 */
function hasAssessmentMismatch(calls: ExecuteTurnCall[]): boolean {
  const signatures = new Set<string>();
  for (const call of calls) {
    if (call.tool !== 'search_books' && call.tool !== 'search_web') continue;
    const assessment = parseEvidenceAssessment(call.input.assessment);
    if (assessment) signatures.add(assessmentSignature(assessment));
  }
  return signatures.size > 1;
}

// ── 主入口 ───────────────────────────────────────────────────────────────

export async function executeSearchTurn(
  input: ExecuteTurnInput,
  deps: ToolExecutorDeps,
): Promise<SearchToolResult[]> {
  const { session, turnIndex, calls, signal, entranceAssessment } = input;
  const researchSessionId = session.researchSessionId;

  // GateContext 每轮组装一次，轮内共享：resolveResources → searchableBookIds → webAvailable
  // → seenEffectiveFingerprints → deriveBudgetState → knownAliasOrdinals（P0-3）。
  const scopeTargets = session.contract.resolvedScope.status === 'resolved'
    ? session.contract.resolvedScope.targets
    : [];
  const resources = await deps.resolveResources({ targets: scopeTargets });
  const searchableIds = searchableBookIds(resources);
  const webAvailable = await deps.webAvailable();
  const seenFingerprintsLocal = new Set(await deps.registry.seenEffectiveFingerprints(researchSessionId));
  // P1-1 → #10：gap 判重单位是「不同研究轮」，不是调用数——本轮多条不同 query 共用一次配额，
  // 所以这里把持久化的 turn_index 集合剔除当前轮后换算成轮数，批内**不再逐条递增**（递增会
  // 让同批的第二条 query 被自己刚登记的一次拦下）。剔除当前轮也是恢复一致性的关键：崩溃重放
  // 时本轮兄弟调用的 attempt 行已经落库，不剔除就会把同一轮误算成「此前已占用过一轮」。
  const gapTurnsByFingerprint = await deps.registry.consumedGapFingerprints?.(researchSessionId) ?? new Map<string, Set<number>>();
  const priorGapTurnCounts = new Map<string, number>();
  for (const [fingerprint, turns] of gapTurnsByFingerprint) {
    const priorTurns = [...turns].filter(turn => turn !== turnIndex).length;
    if (priorTurns > 0) priorGapTurnCounts.set(fingerprint, priorTurns);
  }
  // 方案 4b：第 7 道闸配额占满后要判「这条 query 是不是实质换了措辞」，需要该 gap 此前
  // 用过的 query 原文。同 priorGapTurnCounts 一样必须剔除当前轮——崩溃重放时本轮兄弟调用的
  // attempt 行已落库，不剔除会让一条 query 和它自己比出「实质相同」，把重放判成拒绝，
  // 破坏重放确定性。
  const gapQueriesByFingerprint = await deps.registry.consumedGapQueries?.(researchSessionId)
    ?? new Map<string, Array<{ turnIndex: number; query: string }>>();
  const priorGapQueries = new Map<string, string[]>();
  for (const [fingerprint, entries] of gapQueriesByFingerprint) {
    const queries = entries.filter(entry => entry.turnIndex !== turnIndex).map(entry => entry.query);
    if (queries.length > 0) priorGapQueries.set(fingerprint, queries);
  }
  const exhaustedSourceRefs = await deps.registry.completedSourceRefs?.(researchSessionId) ?? new Set<string>();
  // BEV-386 层 2：会话级事实，与本轮具体调用无关，算一次供本轮全部结果共享——同源判定见
  // tools/toolGate.ts allSourcesExhausted 头注释。
  const sourcesExhausted = allSourcesExhausted(session.contract, exhaustedSourceRefs);
  const pageReadPermanentlyUnavailable = session.contract.sourceConstraint.mode === 'book_only';
  const knownAliasOrdinalsLocal = await deps.registry.knownAliasOrdinals?.(researchSessionId) ?? new Set<number>();
  const researchProgress = input.researchProgress
    ?? (input.transcript ? deriveResearchProgress(input.transcript, knownAliasOrdinalsLocal) : undefined);
  // #16：防死锁一次性豁免开关的批内本地拷贝——同 seenFingerprintsLocal 的取舍：先查持久化
  // 基线，批内命中一次 assessment_required 拒绝后立即本地置位，保证同批后续调用也能看到。
  let assessmentViolatedLocal = await deps.registry.assessmentViolationOccurred?.(researchSessionId) ?? false;
  const initialBudget = await deps.registry.deriveBudgetState(researchSessionId);
  let remainingSearchCalls = Math.max(
    0,
    initialBudget.limits.searchCalls - initialBudget.spentSearchCalls,
  );
  const remainingPageReads = Math.max(
    0,
    initialBudget.limits.pageReads - initialBudget.spentPageReads,
  );

  const bookTitles = new Map<string, string>();
  for (const resource of resources) {
    const parsed = parseRef(resource.ref);
    if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) continue;
    if (parsed.kind === 'book' || !bookTitles.has(parsed.id)) bookTitles.set(parsed.id, resource.label);
  }

  const results: SearchToolResult[] = new Array(calls.length);
  const toExecute: ExecuteEntry[] = [];
  const toExecuteReadPage: ReadPageEntry[] = [];
  // BEV-380：本轮共享的短书全文去重 + 候选认领协调状态，见 TurnExecutionState 头注释。
  const turnState = createTurnExecutionState();
  // 旧 operation 兼容：历史检索调用若仍携带 assessment，同轮不一致时维持原拒绝语义。
  // 新 schema 不再暴露 assessment，正常新调用不会进入这个分支。
  const assessmentMismatch = hasAssessmentMismatch(calls);

  // ── 阶段 1：串行门禁 + claim ──
  //
  // 并发上限按「批内位置」判定（i >= MAX_BATCH_CONCURRENCY 即拒），而不是按实际执行数——
  // 这是刻意设计，不是偷懒：重放确定性要求同一批的拒绝结果与首跑一致。按实际执行数判定的话，
  // 首跑因前面几个调用真的跑起来而被拒的第 4 个调用，重放时前面的调用命中幂等直接返回、
  // 没有占用并发额度，第 4 个就会被放行——同一批同一轮，两次跑出不同的结果集，
  // attempt 行的身份判定（同 actionId 首跑 rejected、重放变 completed）随之失稳。
  for (let i = 0; i < calls.length; i += 1) {
    const call = calls[i];

    // read_page 不走检索七道闸——它的门禁需要先异步解析 alias 才能拿到 canonical URL，
    // 与 tool='read_page' 分派共享同一份并发上限计数（同一个 i），真正的门禁/claim/抓取
    // 全部挪到 tools/readPage.ts（阶段 2 一并执行，见文件头注释）。
    if (call.tool === 'read_page') {
      if (i >= MAX_BATCH_CONCURRENCY) {
        const alias = typeof call.input.alias === 'string' ? call.input.alias : '';
        const actionId = actionIdFor(researchSessionId, turnIndex, 'read_page', call.input, call.ordinal);
        await deps.registry.insertAttempt({
          actionId,
          researchSessionId,
          turnIndex,
          tool: 'read_page',
          query: alias,
          queryFingerprint: `alias:${alias}`,
          targetRefs: [],
          status: 'rejected',
          errorCode: 'concurrency_limit',
        });
        results[i] = {
          toolUseId: call.toolUseId,
          status: 'rejected',
          rejection: { code: 'concurrency_limit', message: GENERIC_REJECTION_MESSAGES.concurrency_limit },
          candidates: [],
          budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
        };
        traceV2ToolGate(researchSessionId, turnIndex, {
          tool: 'read_page',
          query: alias,
          verdict: 'concurrency_limit',
          budgetConsumed: false,
          remainingBudget: results[i].budgetRemaining,
          actionId,
        });
        continue;
      }
      toExecuteReadPage.push({
        index: i,
        toolUseId: call.toolUseId,
        input: call.input,
        ordinal: call.ordinal,
      });
      continue;
    }

    const query = typeof call.input.query === 'string' ? call.input.query : '';
    const actionId = actionIdFor(researchSessionId, turnIndex, call.tool, call.input, call.ordinal);

    if (i >= MAX_BATCH_CONCURRENCY) {
      const rawIds = idsFromRawTargetRefs(call.input);
      await deps.registry.insertAttempt({
        actionId,
        researchSessionId,
        turnIndex,
        tool: call.tool,
        query,
        queryFingerprint: attemptFingerprint(call.tool, query, rawIds),
        targetRefs: rawIds.map(bookRef),
        status: 'rejected',
        errorCode: 'concurrency_limit',
      });
      results[i] = {
        toolUseId: call.toolUseId,
        status: 'rejected',
        rejection: { code: 'concurrency_limit', message: GENERIC_REJECTION_MESSAGES.concurrency_limit },
        candidates: [],
        budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
      };
      traceV2ToolGate(researchSessionId, turnIndex, {
        tool: call.tool,
        query,
        verdict: 'concurrency_limit',
        budgetConsumed: false,
        remainingBudget: results[i].budgetRemaining,
        actionId,
        ...traceIntentFields(call.input),
      });
      continue;
    }

    const existing = await deps.registry.attemptById(researchSessionId, actionId);
    if (existing) {
      if (existing.status === 'running') {
        toExecute.push({
          index: i,
          toolUseId: call.toolUseId,
          actionId,
          tool: call.tool,
          query,
          ...searchRouteHints(call.tool, query, call.input),
          resolvedTargetIds: idsFromStoredRefs(existing.targetRefs),
          resolvedTargetRefs: existing.targetRefs,
        });
      } else {
        results[i] = await buildTerminalReplayResult(deps, researchSessionId, i, call.toolUseId, existing, turnState);
      }
      continue;
    }

    // #10：整批 assessment 不一致——在执行任何检索前拒掉本批全部检索调用，不进闸门、不占预算。
    if (assessmentMismatch) {
      const rawIds = idsFromRawTargetRefs(call.input);
      await deps.registry.insertAttempt({
        actionId,
        researchSessionId,
        turnIndex,
        tool: call.tool,
        query,
        queryFingerprint: attemptFingerprint(call.tool, query, rawIds),
        targetRefs: rawIds.map(bookRef),
        status: 'rejected',
        errorCode: 'assessment_mismatch',
      });
      results[i] = {
        toolUseId: call.toolUseId,
        status: 'rejected',
        rejection: { code: 'assessment_mismatch', message: GENERIC_REJECTION_MESSAGES.assessment_mismatch },
        candidates: [],
        budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
      };
      traceV2ToolGate(researchSessionId, turnIndex, {
        tool: call.tool,
        query,
        verdict: 'assessment_mismatch',
        budgetConsumed: false,
        remainingBudget: results[i].budgetRemaining,
        actionId,
        ...traceIntentFields(call.input),
      });
      continue;
    }

    // coverage 的结构 bootstrap 由代码构造（空 query、无 gapId）；其余新调用由 canonical
    // ResearchProgress 校验 gapId。requireAssessment 恒 false，仅保留 GateContext 的旧调用兼容位。
    const coverageBootstrapTurn = turnIndex === 0 && (session.contract.evidenceGoal ?? 'relevance') === 'coverage';
    // 阶段 5：Coverage Policy 合成的遍历检索（origin='coverage_policy'）与 bootstrap 同类——
    // 服务整个 scope、无 gapId，故同样豁免 canonical gap 闸；其余闸（scope/来源/语言/去重/
    // 预算）一条不少。
    const coverageTraversal = call.acquisitionOrigin === 'coverage_policy';
    const ctx: GateContext = {
      contract: session.contract,
      resources,
      searchableIds,
      webAvailable,
      seenFingerprints: seenFingerprintsLocal,
      consumedGapFingerprints: priorGapTurnCounts,
      consumedGapQueries: priorGapQueries,
      budgetRemaining: { searchCalls: remainingSearchCalls, pageReads: remainingPageReads },
      exhaustedSourceRefs,
      knownAliasOrdinals: knownAliasOrdinalsLocal,
      ...(call.argumentError ? { argumentError: call.argumentError } : {}),
      allowEmptyCoverageQuery: coverageBootstrapTurn,
      coverageTraversal,
      requireAssessment: false,
      // #10：Turn 0 的 assessment 必须是全 missing 的初始清单（coverage bootstrap 不带
      // assessment，这个标记对它无效）。
      initialAssessmentTurn: turnIndex === 0,
      ...(entranceAssessment ? { entranceAssessment } : {}),
      ...(researchProgress ? { researchProgress } : {}),
      requireCanonicalProgress: input.requireCanonicalProgress ?? false,
      turnIndex,
      priorAssessmentViolation: assessmentViolatedLocal,
    };
    const verdict = gateSearchCall(call.tool, call.input, ctx);
    if (!verdict.ok) {
      const rawIds = idsFromRawTargetRefs(call.input);
      await deps.registry.insertAttempt({
        actionId,
        researchSessionId,
        turnIndex,
        tool: call.tool,
        query,
        queryFingerprint: attemptFingerprint(call.tool, query, rawIds),
        targetRefs: rawIds.map(bookRef),
        status: 'rejected',
        errorCode: verdict.code,
      });
      // P0-3（BEV-368 §8.5 落库路径之二）：门禁因「全部 required 已 supported 却仍请求继续
      // 检索」拒绝本次调用，随之落 closureReason=semantic_sufficient——session 仍 active，
      // 下一轮模型仍从全量工具集里正常选择（不是被 Guard 强制换成收口专用工具集）。
      if (verdict.code === 'all_required_supported') {
        await deps.registry.markSemanticSufficientClosure?.(researchSessionId);
      }
      // 旧调用兼容：显式启用 presence 闸时仍保留原防死锁状态；新搜索路径不会命中。
      if (verdict.code === 'assessment_required') {
        assessmentViolatedLocal = true;
      }
      results[i] = {
        toolUseId: call.toolUseId,
        status: 'rejected',
        rejection: { code: verdict.code, message: verdict.message },
        candidates: [],
        budgetRemaining: await currentBudgetRemaining(deps, researchSessionId),
      };
      traceV2ToolGate(researchSessionId, turnIndex, {
        tool: call.tool,
        query,
        verdict: verdict.code,
        budgetConsumed: false,
        remainingBudget: results[i].budgetRemaining,
        actionId,
        ...traceIntentFields(call.input),
      });
      continue;
    }

    seenFingerprintsLocal.add(verdict.fingerprint);
    // #10：这里刻意**不**累加 gap 轮次——同一轮的多条不同 query 共用一次配额，本轮的占用由
    // attempt 行的 (turn_index, gap_fingerprint) 如实记录，下一轮重新聚合时自然只算一轮。
    // 完全相同的 query 仍由上面的 seenFingerprintsLocal 拦下，放宽的只是同 gap 的多角度取证。
    // P0-4b（BEV-368 §8.5「批次预算」）：coverage 会话 turn 0 的结构 bootstrap 不占模型自主
    // 补搜的预算——与 persistence/registryAttemptStore.ts deriveBudgetState 的 spentSearchCalls
    // 排除口径同一判据（tool==='search_books' && turnIndex===0 && evidenceGoal==='coverage'）。
    // 本批内的 remainingSearchCalls 是内存暂态，不自减才能让同批/后续调用看到与 deriveBudgetState
    // 一致的余量，也让 trace 的 remainingBudget 不虚报"已消耗"。
    const isBootstrapCall = call.tool === 'search_books'
      && turnIndex === 0
      && (session.contract.evidenceGoal ?? 'relevance') === 'coverage';
    if (!isBootstrapCall) remainingSearchCalls -= 1;
    await deps.registry.insertAttempt({
      actionId,
      researchSessionId,
      turnIndex,
      tool: call.tool,
      query,
      queryFingerprint: verdict.fingerprint,
      targetRefs: verdict.resolvedTargetRefs,
      status: 'running',
      ...(verdict.gapFingerprint ? { gapFingerprint: verdict.gapFingerprint } : {}),
    });
    traceV2ToolGate(researchSessionId, turnIndex, {
      tool: call.tool,
      query,
      verdict: 'pass',
      budgetConsumed: !isBootstrapCall,
      remainingBudget: { searchCalls: remainingSearchCalls, pageReads: remainingPageReads },
      actionId,
      ...traceIntentFields(call.input),
      ...(verdict.assessmentViolation ? { assessmentViolation: true } : {}),
    });
    toExecute.push({
      index: i,
      toolUseId: call.toolUseId,
      actionId,
      tool: call.tool,
      query,
      ...searchRouteHints(call.tool, query, call.input),
      resolvedTargetIds: verdict.resolvedTargetIds,
      resolvedTargetRefs: verdict.resolvedTargetRefs,
    });
  }

  // ── 阶段 2 + 3：并行执行 → 登记 → settle → 聚合。runExecuteEntry/executeReadPage 内部
  // 均吞掉自己的异常（落 failed 结果），allSettled 因而恒为 fulfilled——真正起隔离作用的是
  // 各自的内部 try/catch，allSettled 只是与本文件头注释「失败隔离」的措辞对齐。
  // read_page 与检索调用共享同一次 allSettled，互不连累、互不等待。
  await Promise.allSettled([
    ...toExecute.map(entry => runExecuteEntry(
      entry,
      deps,
      researchSessionId,
      bookTitles,
      results,
      turnState,
      // coverage 是任务级目标，但结构 bootstrap 只发生在固定 Turn 0；
      // 后续模型检索必须执行其真实 query，不能重复注入整份结构上下文。
      turnIndex === 0 ? session.contract.evidenceGoal ?? 'relevance' : 'relevance',
      signal,
    )),
    ...toExecuteReadPage.map(entry => runReadPageEntry(entry, deps, session, turnIndex, results, signal)),
  ]);

  // ── 阶段 2.5：交付层上下文按 call 序顺序装配（见 assembleDeliveryContexts 头注释）──
  await assembleDeliveryContexts(results, turnState);

  for (const [index, result] of results.entries()) {
    if (!result) continue;
    // BEV-386 层 2：会话级事实，本轮全部结果（含拒绝/失败）一视同仁附带，供 loopMessages.ts
    // 渲染 searchAvailability/pageReadAvailability 时叠加进「是否 closure_required」的判定，
    // 不再只看预算余量——拒绝消息与 availability 不得自相矛盾。
    if (sourcesExhausted) result.sourcesExhausted = true;
    if (pageReadPermanentlyUnavailable) result.pageReadPermanentlyUnavailable = true;
    const before = snapshotDeliverySizes(result, turnState.deliveryPending.get(index)?.raw);
    enforceCallBudget(result);
    if (result.status === 'ok' && (result.candidates.length > 0 || result.contextText !== undefined)) {
      traceV2ResearcherDelivery(researchSessionId, turnIndex, deliveryTraceInfoFor(result, before));
    }
  }
  return results;
}
