/**
 * aiChatTraceSink.ts — 对话 Agent 开发态 trace 的 NDJSON 文件落盘 sink（BEV-315）
 *
 * 设计约束：
 *  - 只在 dev + Tauri 环境下激活；pnpm dev（纯浏览器）下 no-op；生产构建 tree-shake。
 *  - sink 是旁路，不阻塞主循环；文件写入 fire-and-forget。
 *  - 落点：$APPDATA/dev-logs/chat-trace/，一个会话一个文件（会话启动时戳时间）。
 *  - 格式：NDJSON（每行一个 JSON 记录），记录包含 ts、turn、phase、kind 及各打点类型特定字段。
 *  - 队列串行化 append，保证行记录完整性（无交错/半行）。
 *  - 动态 import @tauri-apps/plugin-fs，避免在纯浏览器环境下被迫 polyfill。
 */

import type { SemanticSearchHit } from './semanticSearchService';
import type { RetrievalPipelineTrace } from './retrieval/ports';
import type { AgentRuntimeEvent } from './agentV2/protocol';
import type { LlmMessage } from './llm/types';
import { isTauri } from './env';

// ── 全局状态 ──

/** 当前会话的日志文件绝对路径（懒初始化） */
let currentSessionFile: string | null = null;

/** turn 计数（从 0 开始，每次提问 +1）*/
let turnCounter = 0;

/** append 队列：Promise 链保证串行写入 */
let appendQueue: Promise<void> = Promise.resolve();

export type TracePhase = 'probe' | 'research' | 'answer' | 'review' | null;

export interface TraceCorrelation {
  runId: string;
  questionId: string;
  agentVersion: string;
}

/**
 * BEV-368：日常对话的关联键——与评测的 TraceCorrelation 并存，但语义不同：这里落的是
 * 「这条记录属于哪个会话/哪次任务」（供平台侦对话），不参与评测按 runId/questionId 过滤。
 * agentV2 每次 turn 开始（traceAdapter.ts traceV2TurnStart）设置一次，覆盖上一轮的值。
 */
export interface TraceBaseCorrelation {
  conversationId: string;
  taskId: string;
  runId: string;
}

export interface SufficiencyGateTraceInfo {
  operationId: string;
  /** 阶段 5：coverage 分批判定的批次号（relevance 恒缺省），与幂等键的第三段同值。 */
  batchId?: string;
  /**
   * 阶段 2（方案 §3.10「目标态补充 evidenceRevisionId」）：判定绑定的 Evidence Revision。
   * 取代原先的 sourceTurn——触发单位已经不是 source turn，留着那个字段只会让评测按轮次
   * 错配 revision。
   */
  evidenceRevisionId: string;
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: Array<{
    id: string;
    /** 主线 B 起三态：confirmed_absent = 证据积极表明内容不在可及来源中（终止态，非缺口） */
    status: 'supported' | 'missing' | 'confirmed_absent';
    supportingAliases: string[];
    analysis: string;
  }>;
  /**
   * P2-1：Gate 的输出契约从判别 union `nextAcquisitions`（search | expand_page，WP-9）收窄回
   * 纯 search 的 `nextQueries`。字段与 SufficiencyGateResult.nextQueries 逐字同形，Trace 只做
   * 旁路转发。
   */
  nextQueries: Array<{ gapId: string; query: string; queryLanguage: string; rationale: string }>;
  /**
   * 判官判定之后 Runtime 实际做了什么。阶段 6（§五-阶段6 第 3 项）随语义改名：
   * `package_complete`（判足 → Runtime 直接打包出口）、`resolve_action`（不足但意图映射不出
   * 动作 → 进 RESOLVE_NEXT_ACTION）。**旧字面量 `submit_answer_only` / `continue_researcher`
   * 保留在联合类型里**：历史 NDJSON 已经落了这两个值，评测平台读的是同一份数据，收窄类型
   * 会让旧 Trace 变成非法值。生产只再产出新名。
   */
  action:
    | 'package_complete'
    | 'auto_search'
    | 'auto_read_page'
    | 'resolve_action'
    | 'submit_answer_only'
    | 'continue_researcher';
  /**
   * P2-4：本次判定是第几次原地修正尝试——0/缺省是首判，非 0 是 loopDriver.ts repairAssessment
   * 的第几次重问（同一 revision 的第几个 `:repairN` operationId）。配合
   * sufficiency_gate_skipped 的同名字段，验收能从 trace 直接看出一次收口是"预算耗尽"还是
   * "协议修复耗尽"，不必再去反查 operation 表数 attempt。
   */
  attempt?: number;
  /**
   * P2-5：本次判定调用 evidenceSufficiencyJudge 时是否开启了 thinking。生产路径固定为
   * `true`（见 sufficiencyGate.ts defaultCompletion），由调用点直接标注配置值（不是从
   * ChatResult 反推），供离线比较开启前后的假阴性率、重复 query 率与延迟；不影响未传
   * 该字段的历史 NDJSON（可选字段）。
   */
  thinking?: boolean;
}

let traceCorrelation: TraceCorrelation | null = null;
let traceBaseCorrelation: TraceBaseCorrelation | null = null;
let traceObserver: ((record: TraceRecord) => void) | null = null;

interface SummaryTraceScope {
  base: TraceBaseCorrelation;
  evaluation: TraceCorrelation | null;
}

let activeSummaryTraceScope: SummaryTraceScope | null = null;
let summaryTraceQueue: Promise<void> = Promise.resolve();

export function setTraceCorrelation(correlation: TraceCorrelation | null): void {
  traceCorrelation = correlation;
}

export function setTraceBaseCorrelation(correlation: TraceBaseCorrelation | null): void {
  traceBaseCorrelation = correlation;
}

/**
 * 摘要维护是 fire-and-forget：调用时冻结基础/评测关联，并串行执行同标签的摘要调用。
 * appendLine 只对 summary_maintenance 与 label='滚动摘要' 使用该作用域，因此期间开始的
 * 正常任务仍读取最新全局关联，不会反向继承旧摘要的 task。
 */
export async function withSummaryTraceCorrelation<T>(
  correlation: TraceBaseCorrelation,
  run: () => Promise<T>,
): Promise<T> {
  const scope: SummaryTraceScope = {
    base: { ...correlation },
    evaluation: traceCorrelation ? { ...traceCorrelation } : null,
  };
  const previous = summaryTraceQueue;
  let release!: () => void;
  summaryTraceQueue = new Promise<void>(resolve => { release = resolve; });
  await previous;
  activeSummaryTraceScope = scope;
  try {
    return await run();
  } finally {
    activeSummaryTraceScope = null;
    release();
  }
}

export function setTraceObserver(observer: ((record: TraceRecord) => void) | null): void {
  traceObserver = observer;
}

export function isTraceCaptureActive(): boolean {
  return traceCorrelation !== null;
}

// ── Window 全局挂载 ──

declare global {
  interface Window {
    /** 开关文件落盘（独立于 console，默认开）；可在控制台敲 `window.__chatTraceSink = false` 禁用 */
    __chatTraceSink?: boolean;
    /** 当前文件绝对路径（只读，方便复制）*/
    __chatTraceFile?: string;
    /**
     * BEV-368 手动后门：不经评测关联也能强制打开「全文模式」——探测/研究/作答各环节的
     * context 全文、probe/turn_start 的用户消息全文等会落盘（否则维持原有截断/仅体积）。
     * 控制台敲 `window.__chatTraceFullContext = true` 开启，`= false` 或删除关闭。
     * 与评测采集器的自动全文模式（见 fullTraceEnabled()）二选一即可满足。
     */
    __chatTraceFullContext?: boolean;
  }
}

// ── 内部工具 ──

/** 总开关：DEV && Tauri && 未被运行时关闭 */
function sinkEnabled(): boolean {
  return (
    import.meta.env.DEV &&
    isTauri() &&
    (typeof window === 'undefined' || window.__chatTraceSink !== false)
  );
}

/**
 * F12：给调用方的**前置**判定——记录最终会不会被消费（落盘 或 被 observer 采走）。
 *
 * 存在的理由是性能而非语义：sinkPromptEstimate / sinkResearchPromptBudget 的 payload 要先
 * 扫全量 prompt 估算 token（O(transcript)，研究环每轮重放 ⇒ 整体 O(transcript²)），而生产
 * 环境 sinkEnabled() 恒 false，这份扫描百分百白做。调用方先问这里，false 就连估算都不算。
 *
 * 口径必须与 appendLine 的消费条件一致：observer（评测采集器）在 sinkEnabled() 之前就拿到
 * 记录，所以这里也要把 observer 算进去，否则评测模式下会静默丢记录。
 */
export function traceRecordingEnabled(): boolean {
  return sinkEnabled() || traceObserver !== null;
}

/**
 * BEV-368：全文模式门控。sinkEnabled()（dev + Tauri + 未被手动关闭）时默认开——日常对话
 * 也要看得到全文；手动后门 `window.__chatTraceFullContext = false`（见上方 Window 声明）
 * 可显式关闭，回到只落体积字段。开启后：context 记录落完整消息（增量去重，见
 * planContextDump）、probe/turn_start 的用户消息与 sinkFinal 的正文不再截断——用 tf()
 * 替代 truncate() 的字段统一遵守这个门控。评测关联激活时 sinkEnabled() 恒真，全文默认开，
 * 评测模式原有行为不受影响。
 */
export function fullTraceEnabled(): boolean {
  return sinkEnabled() && (typeof window === 'undefined' || window.__chatTraceFullContext !== false);
}

// ── 记录类型 ──

export interface TraceRecord {
  ts: string; // ISO 时间戳
  turn: number; // 提问序号（自增）
  phase: TracePhase;
  kind: 'turn_start' | 'route' | 'retrieval' | 'retrieval_pipeline' | 'final' | 'exit' | 'gate' | 'verify' | 'answer_summary' | 'exit_bounce' | 'context' | 'plan' | 'action' | 'web_search' | 'web_read' | 'escalation' | 'decision' | 'timing' | 'usage' | 'research_round' | 'evidence_summary' | 'agent_runtime' | 'probe_io' | 'llm_output' | 'research_transcript' | 'research_tool_gate' | 'sufficiency_gate_io' | 'sufficiency_gate_skipped' | 'answer_gate_io' | 'answer_review_io' | 'answer_repair_io' | 'answer_finalize' | 'prompt_estimate' | 'research_prompt_budget' | 'summary_maintenance' | 'researcher_delivery';
  runId?: string;
  questionId?: string;
  agentVersion?: string;
  // BEV-368：日常对话关联键（setTraceBaseCorrelation 落入，见 appendLine 头注释）——
  // 与评测的 runId/questionId 并存，评测激活时评测字段覆盖同名 runId，conversationId/
  // taskId 不受影响，供平台按对话/任务查询本条记录。
  conversationId?: string;
  taskId?: string;
  turnType?: 'first' | 'followup'; // BEV-326 S8：首轮 vs 追问分类（verify/answer_summary/gate/exit_bounce 时填）
  userMsg?: string; // kind=turn_start
  query?: string; // kind=retrieval：模型检索词（不截断）
  crossBook?: boolean; // kind=retrieval/route
  targetBookId?: string; // kind=route
  hits?: Array<{
    chunkId: string;
    score: number;
    rerank?: number;
    bookId: string;
    bookLang?: string;
    preview: string;
    // P1-3b：ftsRank 已删除（此前字段名不实——BM25-only 命中时实际是 RRF 融合分，不是名次）；
    // 名次语义由 vectorRank/bm25Rank 承接，分数语义由 rrfScore 承接。
    vectorRank?: number; // 向量路候选列表中的名次（0 起），P1-3b 透传
    bm25Rank?: number; // 本书 BM25 候选列表中的名次（0 起），P1-3b 透传
    bm25Score?: number; // BM25 原始分（已取负，越大越相关），P1-3b 透传
    rrfScore?: number; // RRF 融合分数，P1-3b 透传
    fusedRank?: number; // 本书 RRF 融合列表中的名次（0 起），P1-3a 透传
    matchedBy?: Array<'vector' | 'bm25' | 'direct_read'>; // 命中来源（可多路并存），P1-3b 新增
    directRead?: boolean; // 短文档直读命中，P1-3a 透传
    contextPreview?: string; // chunk.contextText 截断预览（AI 上下文注释），P1-3a 新增
    lexicalQuery?: string; // P1-2：本书 BM25 实际使用的 lexical query（英文书经停用词过滤）
    rulesApplied?: string[]; // P1-2：派生 lexicalQuery 时套用的规则标识，如 ['nfkc','stopwords_en']
    lexicalFallback?: 'vector_only'; // P1-2：lexicalQuery 派生为空，跳过 BM25 只走向量召回
  }>; // kind=retrieval; BEV-328：增 rerank/bookLang
  retrievalRound?: number; // kind=retrieval：研究环轮次编号（BEV-317 D2-②）
  queryLang?: string; // kind=retrieval：查询语言（BEV-328）
  rerankDegraded?: boolean; // kind=retrieval：精排降级标记（BEV-328）
  filteredLowCount?: number; // kind=retrieval：低分过滤数量（BEV-328，生产观测用）
  content?: string; // kind=final：前 500 字
  reason?: string; // kind=exit：退出原因
  // kind=context 的字段（探测轮上下文体积，BEV-317 D1）
  ctxMsgCount?: number; // 消息条数
  ctxSystemChars?: number; // system 消息字符数
  ctxHistoryChars?: number; // 历史消息字符数
  ctxUserChars?: number; // 当前 user 消息字符数
  ctxTotalChars?: number; // 总字符数
  // kind=context 的全文字段（BEV-368：仅 fullTraceEnabled() 时填充，见 sinkContext/planContextDump）
  contextLabel?: string; // 调用点 label 原文（如"探测轮·上下文"/"研究轮·上下文（第 2 圈）"）
  contextStreamKey?: string; // 增量去重用的流标识（有则来自调用点，如 researchSessionId；无则不落此字段，恒为 full）
  contextMode?: 'full' | 'incremental'; // 本条是全量落盘还是只落新增尾部
  contextBaseCount?: number; // contextMode=incremental 时：前 N 条见同流上一条记录（N=本字段）
  contextNewMessages?: Array<{ role: string; content: string | null; tool_calls?: unknown }>; // 全量时为全部消息；增量时为新增尾部
  contextTotalCount?: number; // 本次调用的消息总数（不管 full/incremental 恒填）
  // kind=gate 的字段（BEV-324 S6-③ 结构判据）
  gateWhere?: 'direct' | 'answer'; // 守门发生位置（直接作答/作答环）
  gateWouldIntercept?: boolean; // 若守门开启会拦此条
  gateValidECount?: number; // BEV-326 S8：有效 E 数量（用于复用率计算）
  gateIntercepted?: boolean; // 是否被拦截（true=拦截，false=放行）
  gateSearchedThisTurn?: boolean; // 本轮发生过检索
  // kind=verify 的字段（校验事件，BEV-326 S8）
  verifySegKey?: string; // 段 key（intro/body/etc）
  verifySupported?: number; // 支撑的 claim 数
  verifyPartial?: number; // 部分支撑的 claim 数
  verifyUnsupported?: number; // 无支撑的 claim 数
  verifyAction?: 'pass' | 'rewrite' | 'delete' | 'fallback'; // 动作
  // kind=answer_summary 的字段（作答汇总，BEV-326 S8）
  answerTotalClaims?: number; // 总 claim 数
  answerDeletedClaims?: number; // 被删除的 claim 数
  answerRewrittenSegs?: number; // 重写的段数
  answerSegmentCount?: number; // 总段数
  // kind=exit_bounce 的字段（退出闸门打回，BEV-326 S8）
  exitBounceOpenQIds?: string[]; // 未闭合的子问题 ID 列表
  // kind=plan 的字段（拆解清单落盘，BEV-317 D2-②）
  planRound?: number; // 研究轮次编号
  planQuestions?: Array<{ id: string; text: string; status: string; missing?: string }>; // 问题清单
  // kind=action 的字段（工具行动落盘，BEV-317 D2-②）
  actionTool?: string; // 工具名称（read_section）
  actionRound?: number; // 研究轮次编号
  actionArgs?: string; // 工具参数摘要
  actionResultChars?: number; // 结果字符数
  actionResultPreview?: string; // 结果前 120 字预览
  // kind=web_search 的字段（BEV-329）
  provider?: string; // kind=web_search：服务商（tavily/bocha）
  resultCount?: number; // kind=web_search：返回结果数
  isWeakHit?: boolean; // kind=web_search：是否弱命中
  // kind=web_read 的字段（BEV-329）
  url?: string; // kind=web_read：网页 URL
  contentLength?: number; // kind=web_read：内容字符数
  truncated?: boolean; // kind=web_read：是否截断
  // kind=web_search/web_read/escalation 的共用字段（BEV-329）
  round?: number; // 轮次编号
  // kind=escalation 的字段（BEV-329）
  escalationTrigger?: 'book_weak_escalate' | 'web_unavailable' | 'web_weak_exhausted'; // 升级触发类型
  escalationQIds?: string[]; // 相关子问题 ID 列表
  label?: string;
  elapsedMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** kind=usage：实际调用所用模型名（BEV-378，可选、老记录无此字段） */
  model?: string;
  finishReason?: string;
  toolNames?: string[];
  evidenceCount?: number;
  sufficiencyLevel?: string;
  runtimeEvent?: AgentRuntimeEvent;
  // kind=probe_io 的字段（Agent V2 探测环输入/输出）
  probeUserMessage?: string; // 本轮用户消息
  probeFocus?: unknown; // 冻结的焦点（selection.preview 已截断）
  probeDecision?: unknown; // 归一化后的 ProbeDecision 全量
  // kind=llm_output 的字段（BEV-368：模型调用输出侧，与 context/usage/timing 同源同调用）
  llmOutputContent?: string; // 正文全量
  llmOutputToolCalls?: Array<{ name: string; arguments: string }>; // toolCalls 全量
  // kind=research_transcript / research_tool_gate / sufficiency_gate_io / answer_gate_io /
  // answer_review_io / answer_repair_io / answer_finalize 共用（BEV-368：researcher loop 逐轮 trace 补盲）
  researchSessionId?: string;
  // kind=research_transcript 的字段（loopLand.ts 新写入的每条 transcript entry）
  transcriptTurnIndex?: number;
  transcriptOrdinal?: number;
  transcriptEntry?: unknown; // TranscriptEntry 全量（content 不截断）
  transcriptRawResultRef?: string;
  // kind=research_tool_gate 的字段（toolExecutor.ts/readPage.ts 的闸门裁决）
  toolGateTurnIndex?: number;
  toolGateInfo?: unknown;
  // kind=sufficiency_gate_skipped 的字段（Gate 因模式/前置条件跳过，阶段 5 §3.7 末段第 4 条）。
  // 刻意与 sufficiency_gate_io 分成两个 kind：评测按 sufficiency_gate_io 的条数统计"问了几次
  // 判官"（见 __evals__/agentV2TraceEvaluator.ts），跳过记录混进去会把这个口径污染成假调用。
  sufficiencyGateSkip?: { evidenceRevisionId?: string; reason: string };
  // kind=sufficiency_gate_io 的字段（严格协议校验后的 Evidence Sufficiency Gate 判定）
  sufficiencyGateRevisionId?: string;
  sufficiencyGateInfo?: SufficiencyGateTraceInfo;
  // kind=answer_gate_io 的字段（answerActorsV2.ts validateAnswer 的 Gate 裁决全量）
  answerGateOutcome?: unknown;
  // kind=answer_review_io 的字段（answerActorsV2.ts reviewAnswer 的语义审查结果全量）
  answerReviewResult?: unknown;
  // kind=answer_repair_io 的字段（answerActorsV2.ts repairAnswer 的编排决策，不含模型 I/O）
  answerRepairInfo?: unknown;
  // kind=answer_finalize 的字段（answerActorsV2.ts finalizeAnswer/fallbackAnswerV2 的最终归宿；
  // 含 answerBody=实际交付给用户的答案全文，见 traceAdapter.ts AnswerFinalizeTraceInfo）
  answerFinalizeInfo?: unknown;
  // kind=prompt_estimate 的字段（C1-c：traceLlm.ts 在模型调用前算出的 prompt 总量估算）
  promptEstimate?: unknown;
  // kind=research_prompt_budget 的字段（C1-c：研究环单轮 prompt 的 system/contract/transcript 分区）
  promptBudgetTurnIndex?: number;
  promptBudgetInfo?: unknown;
  // kind=summary_maintenance 的字段（A3-d：滚动摘要维护结果与 patch 命中/拒收计数）
  summaryMaintenanceInfo?: unknown;
  // kind=researcher_delivery 的字段（P1-3a：toolExecutor.ts 交付层长度/截断打点）
  deliveryTurnIndex?: number;
  deliveryInfo?: unknown;
  // kind=retrieval_pipeline 的字段（P1-3b：pipeline.ts onPipelineTrace 回调透传的紧凑候选谱系，
  // 与 kind=retrieval 互补——那边有 preview 正文，这边是纯数字归因，不重复正文）
  pipelineTrace?: RetrievalPipelineTrace;
}

/** 初始化会话文件：仅第一次调用时生成时间戳文件名，后续复用 */
async function ensureSessionFile(): Promise<string> {
  if (currentSessionFile) return currentSessionFile;

  try {
    // 动态 import，避免在纯浏览器环境下报错
    const { mkdir, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    const { appDataDir, join } = await import('@tauri-apps/api/path');

    // 生成会话文件名：ISO 时间戳去掉 : 和 .（合法化文件名）
    const now = new Date();
    const isoTime = now.toISOString(); // e.g. "2026-07-08T16:05:00.123Z"
    const filename = `chat-trace-${isoTime.replace(/[:.]/g, '-')}.ndjson`;

    // 确保目录存在
    const logDir = 'dev-logs/chat-trace';
    try {
      await mkdir(logDir, { baseDir: BaseDirectory.AppData, recursive: true });
    } catch (e) {
      // 目录可能已存在，忽略错误
      console.warn(`[chatTraceSink] mkdir 失败（可能已存在）:`, e);
    }

    // 写入用相对路径（配 baseDir: AppData）；展示用真实绝对路径（用户要能照着找到文件）
    currentSessionFile = `${logDir}/${filename}`;
    const absPath = await join(await appDataDir(), logDir, filename);

    // 打印真实绝对路径到控制台（方便用户找文件）
    console.log(`\n[chatTraceSink] 对话 trace 已启用，日志落盘至：\n  ${absPath}\n`);

    // 挂到 window，方便用户复制
    if (typeof window !== 'undefined') {
      window.__chatTraceFile = absPath;
    }

    return currentSessionFile;
  } catch (e) {
    console.error('[chatTraceSink] 初始化失败，sink 禁用:', e);
    // 失败后禁用 sink
    if (typeof window !== 'undefined') {
      window.__chatTraceSink = false;
    }
    throw e;
  }
}

/**
 * 追加一行 JSON 到日志文件（通过队列保证串行）。
 * 合并顺序：基础关联（conversationId/taskId/runId，BEV-368）→ 记录自身字段 → 评测关联——
 * 评测的 runId/questionId/agentVersion 优先级最高，激活时完全按原有行为覆盖，评测采集器
 * 的过滤逻辑（见 __evals__/investmentCoverageTrace.ts）不受影响。
 */
async function appendLine(record: TraceRecord): Promise<void> {
  const summaryScope = record.kind === 'summary_maintenance' || record.label === '滚动摘要'
    ? activeSummaryTraceScope
    : null;
  const enriched: TraceRecord = {
    ...(summaryScope?.base ?? traceBaseCorrelation ?? {}),
    ...record,
    ...((summaryScope ? summaryScope.evaluation : traceCorrelation) ?? {}),
  };
  traceObserver?.(enriched);
  if (!sinkEnabled()) return;

  appendQueue = appendQueue.then(async () => {
    try {
      const { writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
      const filepath = await ensureSessionFile();
      const line = JSON.stringify(enriched) + '\n';

      await writeTextFile(filepath, line, {
        baseDir: BaseDirectory.AppData,
        append: true,
        create: true,
      });
    } catch (e) {
      console.error('[chatTraceSink] append 失败:', e);
      // 失败后禁用 sink 以避免频繁错误
      if (typeof window !== 'undefined') {
        window.__chatTraceSink = false;
      }
    }
  });

  // 等待本行写入完成（火就走，但队列要串）
  await appendQueue;
}

/** 截取字符串前 N 字 */
function truncate(text: string | null | undefined, maxLen: number): string {
  if (!text) return '';
  const t = (text ?? '').trim();
  return t.length <= maxLen ? t : t.slice(0, maxLen) + '…';
}

/**
 * BEV-368：条件截断——fullTraceEnabled() 时原样返回全文，否则退化为既有 truncate()。
 * 全文模式关闭时的行为与 truncate(text, maxLen) 逐字节一致，不改变日常对话的落盘体积。
 */
function tf(text: string | null | undefined, maxLen: number): string {
  return fullTraceEnabled() ? (text ?? '') : truncate(text, maxLen);
}

// ── Sink 打点函数 ──

/**
 * 一次提问开始：turn 计数 +1
 */
export async function sinkTurnStart(userMsg: string, turnType?: 'first' | 'followup'): Promise<void> {
  turnCounter += 1;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'turn_start',
    userMsg: tf(userMsg, 500),
    ...(turnType ? { turnType } : {}),
  };

  await appendLine(record);
}

/**
 * Agent V2 探测环输入/输出落盘。输入取「焦点 + 用户消息」这份结构化视角
 * （LLM 原文上下文已有 kind=context 的体积打点，全文进 console）；输出是归一化后的
 * ProbeDecision 全量——resolvedScope 消解到哪本书、confidence 高低，此前只能翻
 * SQLite agent_tasks 才看得到。
 */
export async function sinkProbeIO(
  focus: unknown,
  userMessage: string,
  decision: unknown,
): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'probe',
    kind: 'probe_io',
    probeUserMessage: tf(userMessage, 500),
    probeFocus: focus,
    probeDecision: decision,
  });
}

/** BEV-368：模型调用输出侧落盘。phase/label 与同一次调用的 timing/usage 记录同口径。 */
export async function sinkLlmOutput(
  phase: TracePhase,
  label: string,
  content: string,
  toolCalls: Array<{ name: string; arguments: string }> | undefined,
  finishReason: string,
): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase,
    kind: 'llm_output',
    label,
    llmOutputContent: content,
    ...(toolCalls && toolCalls.length > 0 ? { llmOutputToolCalls: toolCalls } : {}),
    finishReason,
  });
}

/**
 * research/loopLand.ts 每条新写入的 transcript entry 落盘（BEV-368）。只挂在写入缝上，
 * 不挂在 assembleMessages 的读取/重放路径——见 traceAdapter.ts 的 traceV2Transcript 头注释。
 */
export async function sinkResearchTranscript(
  researchSessionId: string,
  turnIndex: number,
  ordinal: number,
  entry: unknown,
  rawResultRef?: string,
): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'research_transcript',
    researchSessionId,
    transcriptTurnIndex: turnIndex,
    transcriptOrdinal: ordinal,
    transcriptEntry: entry,
    ...(rawResultRef ? { transcriptRawResultRef: rawResultRef } : {}),
  });
}

/** research/toolExecutor.ts / research/tools/readPage.ts 的检索工具边界闸裁决落盘（BEV-368）。 */
export async function sinkResearchToolGate(
  researchSessionId: string,
  turnIndex: number,
  info: unknown,
): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'research_tool_gate',
    researchSessionId,
    toolGateTurnIndex: turnIndex,
    toolGateInfo: info,
  });
}

/** 严格校验后的 Evidence Sufficiency Gate 判定；模型原文仍由 llm_output 单独保留。 */
export async function sinkSufficiencyGateIO(
  researchSessionId: string,
  info: SufficiencyGateTraceInfo,
): Promise<void> {
  if (!traceRecordingEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'sufficiency_gate_io',
    researchSessionId,
    sufficiencyGateRevisionId: info.evidenceRevisionId,
    sufficiencyGateInfo: info,
  });
}

/**
 * Gate 被跳过（模式/前置条件不满足）的结构化原因；不是一次模型调用，故独立 kind。
 *
 * P2-4：`reason='protocol_validation_failed'` 时额外携带 attempt/validationError/
 * remainingBudget——那不是「结构性跳过」，是「真的问了但输出协议校验失败」，字段供验收区分
 * 「预算耗尽」与「协议修复耗尽」两类收口（见 sufficiencyCheckpoint.SufficiencyGateSkipReason）。
 */
export async function sinkSufficiencyGateSkipped(
  researchSessionId: string,
  info: {
    evidenceRevisionId?: string;
    reason: string;
    attempt?: number;
    validationError?: string;
    remainingBudget?: { searchCalls: number; pageReads: number };
  },
): Promise<void> {
  if (!traceRecordingEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'sufficiency_gate_skipped',
    researchSessionId,
    ...(info.evidenceRevisionId ? { sufficiencyGateRevisionId: info.evidenceRevisionId } : {}),
    sufficiencyGateSkip: info,
  });
}

/** research/toolExecutor.ts 交付给模型的候选长度/截断打点（P1-3a，见 traceAdapter.ts ResearcherDeliveryTraceInfo）。 */
export async function sinkResearcherDelivery(
  researchSessionId: string,
  turnIndex: number,
  info: unknown,
): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'researcher_delivery',
    researchSessionId,
    deliveryTurnIndex: turnIndex,
    deliveryInfo: info,
  });
}

/** answerActorsV2.ts validateAnswer 的 Answer Gate 裁决全量落盘（BEV-368）。 */
export async function sinkAnswerGateIO(researchSessionId: string, outcome: unknown): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'answer',
    kind: 'answer_gate_io',
    researchSessionId,
    answerGateOutcome: outcome,
  });
}

/** answerActorsV2.ts reviewAnswer 的语义审查结果全量落盘（BEV-368）。 */
export async function sinkAnswerReviewIO(researchSessionId: string, result: unknown): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'review',
    kind: 'answer_review_io',
    researchSessionId,
    answerReviewResult: result,
  });
}

/** answerActorsV2.ts repairAnswer 的编排决策落盘（模型 I/O 已由 llm_output 覆盖，BEV-368）。 */
export async function sinkAnswerRepairIO(researchSessionId: string, info: unknown): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'answer',
    kind: 'answer_repair_io',
    researchSessionId,
    answerRepairInfo: info,
  });
}

/** answerActorsV2.ts finalizeAnswer/fallbackAnswerV2 的最终归宿落盘（BEV-368）。 */
export async function sinkAnswerFinalize(researchSessionId: string, info: unknown): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'answer',
    kind: 'answer_finalize',
    researchSessionId,
    answerFinalizeInfo: info,
  });
}

/**
 * C1-c：一次模型调用的 prompt 总量估算落盘（traceLlm.ts withLlmTrace 在调用**之前**打）。
 *
 * 与 kind='usage' 的真实 promptTokens 互补而非重复：usage 只有调用成功才有，超时/报错的
 * 调用在 trace 里恰好没有任何 prompt 规模信息，而那正是最需要知道「是不是喂太大了」的时候。
 * phase 留 null，与同为 label 口径的 kind='context' 一致（评测侧按 label 前缀筛阶段）。
 */
export async function sinkPromptEstimate(label: string, estimate: unknown): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'prompt_estimate',
    label,
    promptEstimate: estimate,
  });
}

// [阶段 6 删除] sinkResearchPromptBudget（C1-c 研究环单轮 prompt 分区估算落盘）：唯一调用方
//   traceAdapter.traceV2ResearchPromptBudget 已随旧 Researcher 决策面删除。TraceRecord 的
//   kind 联合仍保留 'research_prompt_budget'——历史 NDJSON 里有这些行，评测平台照常读。

/**
 * 滚动摘要维护结果落盘（A3-d）：patch 命中/拒收计数、批数、裁剪后 state 体积与维护结论。
 * phase 记 null——摘要维护是提问结束后 fire-and-forget 的旁路，不属于任何一个作答阶段。
 * 模型级 token/耗时已由 withLlmTrace('滚动摘要') 覆盖，这里不重复。
 */
export async function sinkSummaryMaintenance(conversationId: string, info: unknown): Promise<void> {
  if (!sinkEnabled()) return;
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'summary_maintenance',
    conversationId,
    summaryMaintenanceInfo: info,
  });
}

/** Agent V2 统一运行事件；沿用 BEV-365 的 runId/questionId/agentVersion 关联字段。 */
export async function sinkAgentRuntimeEvent(event: AgentRuntimeEvent): Promise<void> {
  // BEV-363：研究轮次额外按 V1 的 research_round 口径落一份顶层字段（下方 kind 判断，
  // 供关注 V1/V2 对比口径的读者直接筛 kind='research_round'）。
  const isResearchRound = event.type === 'research_round';
  // BEV-360 修复：appendLine 的 enriched 合并是 `{...traceCorrelation, ...record}`——record
  // 字段总是覆盖 correlation。这里若无条件塞入 event 自己的 runId/taskId，会在评测采集器
  // （__evals__/investmentCoverageTrace.ts 的 setTraceCorrelation+observe）激活时，把评测传入的
  // runId/questionId 覆盖回 agent 内部随机生成的 taskId/runId——observe() 按 runId/questionId
  // 过滤，永远匹配不上，这条 agent_runtime/research_round 记录对评测采集器天然不可见（BEV-360
  // 验收报告发现 researchRounds/toolCalls 恒为 0/1 的根因）。isTraceCaptureActive() 为真时让
  // correlation 的 runId/questionId/agentVersion 生效，不被这里覆盖；生产环境（无评测采集）
  // 仍保留 event 自身的 runId/taskId，行为不变。
  const correlated = isTraceCaptureActive();
  // Trace v2 的 research_agent_phase_started 也带 phase 字段，但那是 Research Agent 的相位
  // （precheck/acquiring/…），不是顶层 TracePhase 的四值枚举——只有 phase_started/
  // phase_completed 的 phase 能直接落这一列，相位事件按它所属的阶段落 'research'。
  const phase: TracePhase = isResearchRound || event.type === 'research_agent_phase_started'
    ? 'research'
    : event.type === 'phase_started' || event.type === 'phase_completed'
      ? event.phase
      : null;
  await appendLine({
    ts: event.timestamp,
    turn: turnCounter,
    phase,
    kind: isResearchRound ? 'research_round' : 'agent_runtime',
    ...(isResearchRound ? { round: event.round } : {}),
    ...(correlated ? {} : { runId: event.runId, questionId: event.taskId, agentVersion: 'v2' }),
    runtimeEvent: event,
  });
}

export async function sinkDecision(
  phase: TracePhase,
  finishReason: string,
  toolNames: string[],
): Promise<void> {
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase,
    kind: 'decision',
    finishReason,
    toolNames,
  });
}

export async function sinkTiming(phase: TracePhase, label: string, elapsedMs: number): Promise<void> {
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase,
    kind: 'timing',
    label,
    elapsedMs: Math.round(elapsedMs),
  });
}

export async function sinkUsage(
  phase: TracePhase,
  label: string,
  usage: { promptTokens: number; completionTokens: number; totalTokens: number },
  model?: string,
): Promise<void> {
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase,
    kind: 'usage',
    label,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    ...(model ? { model } : {}),
  });
}

export async function sinkResearchRound(round: number): Promise<void> {
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'research_round',
    round,
  });
}

export async function sinkEvidenceSummary(
  reason: string,
  rounds: number,
  totalTokens: number,
  evidenceCount: number,
  sufficiencyLevel: string,
): Promise<void> {
  await appendLine({
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'evidence_summary',
    reason,
    round: rounds,
    totalTokens,
    evidenceCount,
    sufficiencyLevel,
  });
}

/**
 * 路由决策：跨书/单书 + 目标书 ID
 */
export async function sinkRoute(crossBook: boolean, targetBookId: string): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'route',
    crossBook,
    targetBookId,
  };

  await appendLine(record);
}

/**
 * 语义检索：query + hits。BEV-317 D2-②：支持 round 参数。BEV-328：支持精排分数和语言。
 */
export async function sinkRetrieval(
  query: string,
  hits: SemanticSearchHit[],
  crossBook: boolean,
  round?: number,
  queryLang?: string,
  rerankDegraded?: boolean,
  filteredCount?: number,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'retrieval',
    query: truncate(query, 99999), // query 不截断（诊断核心）
    crossBook,
    ...(round !== undefined ? { retrievalRound: round } : {}),
    ...(queryLang ? { queryLang } : {}),
    ...(rerankDegraded ? { rerankDegraded } : {}),
    ...(filteredCount !== undefined ? { filteredLowCount: filteredCount } : {}),
    hits: hits.map((h) => ({
      chunkId: h.chunk.id,
      score: h.score,
      ...(h.rerankScore !== undefined ? { rerank: h.rerankScore } : {}),
      bookId: h.chunk.bookId,
      ...(h.bookLang ? { bookLang: h.bookLang } : {}),
      preview: truncate(h.chunk.text, 300),
      ...(h.vectorRank !== undefined ? { vectorRank: h.vectorRank } : {}),
      ...(h.bm25Rank !== undefined ? { bm25Rank: h.bm25Rank } : {}),
      ...(h.bm25Score !== undefined ? { bm25Score: h.bm25Score } : {}),
      ...(h.rrfScore !== undefined ? { rrfScore: h.rrfScore } : {}),
      ...(h.fusedRank !== undefined ? { fusedRank: h.fusedRank } : {}),
      ...(h.matchedBy && h.matchedBy.length > 0 ? { matchedBy: h.matchedBy } : {}),
      ...(h.directRead ? { directRead: true } : {}),
      ...(h.chunk.contextText ? { contextPreview: truncate(h.chunk.contextText, 200) } : {}),
      ...(h.lexicalQuery !== undefined ? { lexicalQuery: h.lexicalQuery } : {}),
      ...(h.lexicalRulesApplied && h.lexicalRulesApplied.length > 0 ? { rulesApplied: h.lexicalRulesApplied } : {}),
      ...(h.lexicalFallback ? { lexicalFallback: h.lexicalFallback } : {}),
    })),
  };

  await appendLine(record);
}

/**
 * P1-3b：检索管线的紧凑候选谱系（kind='retrieval_pipeline'）——由 pipeline.ts 的
 * onPipelineTrace 回调触发，记录 query 变换 + 每个入池 chunk 的 vectorRank/bm25Rank/
 * rrfScore/fusedRank/rerankScore/rerankRank/matchedBy，以及降级/异常/空结果信号。
 * 不带正文（preview 已在 kind='retrieval' 事件里，不重复）。触发点见 aiChatTrace.ts
 * traceRetrievalPipeline，与 sinkRetrieval 同一 phase='research' 语义分组。
 */
export async function sinkRetrievalPipeline(trace: RetrievalPipelineTrace): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: 'research',
    kind: 'retrieval_pipeline',
    pipelineTrace: trace,
  };

  await appendLine(record);
}

/**
 * 最终答案
 */
export async function sinkFinal(content: string): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'final',
    content: tf(content, 500),
  };

  await appendLine(record);
}

/**
 * 循环退出原因
 */
export async function sinkExit(reason: string): Promise<void> {
  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'exit',
    reason: truncate(reason, 200),
  };

  await appendLine(record);
}

/**
 * BEV-324 S6-③ / BEV-326 S8：守门信号——放行/拦截都记，增加 turnType 与复用率指标
 */
export async function sinkGate(
  where: 'direct' | 'answer',
  wouldIntercept: boolean,
  turnType: 'first' | 'followup',
  validECount: number,
  intercepted: boolean,
  searchedThisTurn: boolean,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'gate',
    turnType,
    gateWhere: where,
    gateWouldIntercept: wouldIntercept,
    gateValidECount: validECount,
    gateIntercepted: intercepted,
    gateSearchedThisTurn: searchedThisTurn,
  };

  await appendLine(record);
}

/**
 * BEV-326 S8：段校验事件——每段蕴含校验后落
 */
export async function sinkVerify(
  turnType: 'first' | 'followup',
  segKey: string,
  supported: number,
  partial: number,
  unsupported: number,
  action: 'pass' | 'rewrite' | 'delete' | 'fallback',
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'verify',
    turnType,
    verifySegKey: segKey,
    verifySupported: supported,
    verifyPartial: partial,
    verifyUnsupported: unsupported,
    verifyAction: action,
  };

  await appendLine(record);
}

/**
 * BEV-326 S8：作答汇总——answerPhase 结束落
 */
export async function sinkAnswerSummary(
  turnType: 'first' | 'followup',
  totalClaims: number,
  deletedClaims: number,
  rewrittenSegs: number,
  segmentCount: number,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'answer_summary',
    turnType,
    answerTotalClaims: totalClaims,
    answerDeletedClaims: deletedClaims,
    answerRewrittenSegs: rewrittenSegs,
    answerSegmentCount: segmentCount,
  };

  await appendLine(record);
}

/**
 * BEV-326 S8：研究环退出闸门打回——researchPhase 退出闸门打回时落
 */
export async function sinkExitBounce(
  turnType: 'first' | 'followup',
  openQIds: string[],
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'exit_bounce',
    turnType,
    exitBounceOpenQIds: openQIds,
  };

  await appendLine(record);
}

// ── BEV-368：context 全文落盘的增量判定（纯逻辑，可独立单测，不依赖 sinkEnabled/appendLine）──

/** 增量流落盘用的最小消息形状——只取 role/content 参与前缀比对与落盘，不携带其余协议字段 */
export interface ContextDumpMessage {
  role: string;
  content: string | null;
  tool_calls?: unknown;
}

/** 某个流上一次落盘后留下的「指纹」：条数 + 首尾消息的 role + 内容前 100 字 */
export interface ContextStreamState {
  count: number;
  firstRole: string;
  firstContentPrefix: string;
  lastRole: string;
  lastContentPrefix: string;
}

export type ContextDumpPlan =
  | { mode: 'full'; newMessages: ContextDumpMessage[] }
  | { mode: 'incremental'; baseCount: number; newMessages: ContextDumpMessage[] };

/** 前缀判定只看首尾消息内容的前 N 字（够用且避免整段大文本逐字比较） */
const CONTEXT_PREFIX_CHECK_CHARS = 100;

function contentPrefix(content: string | null): string {
  return (content ?? '').slice(0, CONTEXT_PREFIX_CHECK_CHARS);
}

/** 由本次消息数组派生「指纹」，供下次调用比对（空数组无指纹可言） */
export function contextStateFromMessages(messages: ContextDumpMessage[]): ContextStreamState | undefined {
  if (messages.length === 0) return undefined;
  const first = messages[0];
  const last = messages[messages.length - 1];
  return {
    count: messages.length,
    firstRole: first.role,
    firstContentPrefix: contentPrefix(first.content),
    lastRole: last.role,
    lastContentPrefix: contentPrefix(last.content),
  };
}

/**
 * 研究环每轮重放全部历史上下文，直接全存会重复几十遍——这里判定本次消息数组是否
 * 「以上次落盘的指纹为前缀」：长度不小于上次、且首条/上次末条位置的 role+内容前缀均一致。
 * 成立 → 只落新增尾部（incremental）；不成立（含 prior 缺失，即该流首次落盘或上下文被
 * 重构）→ 全量落盘（full）。纯函数，不读写模块状态，真正的状态由调用方（sinkContext）维护。
 */
export function planContextDump(
  prior: ContextStreamState | undefined,
  messages: ContextDumpMessage[],
): ContextDumpPlan {
  if (prior && prior.count > 0 && messages.length >= prior.count) {
    const first = messages[0];
    const priorLastPos = messages[prior.count - 1];
    const prefixHolds =
      first.role === prior.firstRole
      && contentPrefix(first.content) === prior.firstContentPrefix
      && priorLastPos.role === prior.lastRole
      && contentPrefix(priorLastPos.content) === prior.lastContentPrefix;
    if (prefixHolds) {
      return { mode: 'incremental', baseCount: prior.count, newMessages: messages.slice(prior.count) };
    }
  }
  return { mode: 'full', newMessages: messages };
}

/** 每个流（streamKey）上一次落盘后的指纹；resetSink() 清空，供测试隔离 */
const contextStreamStates = new Map<string, ContextStreamState>();

function toContextDumpMessages(messages: LlmMessage[]): ContextDumpMessage[] {
  return messages.map(m => ({
    role: m.role,
    content: m.content,
    ...(m.tool_calls && m.tool_calls.length > 0 ? { tool_calls: m.tool_calls } : {}),
  }));
}

/**
 * BEV-317 D1：探测轮上下文体积打点（非全文模式下的现状，逐字节保持不变）。
 * BEV-368：fullTraceEnabled() 时对任意调用点（不限于探测轮）额外落 context 全文，
 * 按 streamKey 增量去重（见 planContextDump）；无 streamKey 的调用点每次都落全量，
 * 记录里 contextMode 恒为 'full'（不参与去重，也不占用 contextStreamStates）。
 * 非全文模式下无 streamKey/无 label 含"探测轮" → 不落盘，与改造前完全一致。
 */
export async function sinkContext(
  label: string,
  messages: LlmMessage[],
  turnType?: 'first' | 'followup',
  streamKey?: string,
): Promise<void> {
  if (!sinkEnabled()) return;

  const isProbeRound = label.includes('探测轮');
  const full = fullTraceEnabled();
  if (!isProbeRound && !full) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'context',
    ...(turnType ? { turnType } : {}),
  };

  if (isProbeRound) {
    const systemChars = (messages[0]?.content ?? '').length;
    const userChars = (messages[messages.length - 1]?.content ?? '').length;
    let historyChars = 0;
    for (let i = 1; i < messages.length - 1; i++) {
      historyChars += (messages[i]?.content ?? '').length;
    }
    record.ctxMsgCount = messages.length;
    record.ctxSystemChars = systemChars;
    record.ctxHistoryChars = historyChars;
    record.ctxUserChars = userChars;
    record.ctxTotalChars = systemChars + historyChars + userChars;
  }

  if (full) {
    const dumpMessages = toContextDumpMessages(messages);
    const prior = streamKey ? contextStreamStates.get(streamKey) : undefined;
    const plan = planContextDump(prior, dumpMessages);
    if (streamKey) {
      const nextState = contextStateFromMessages(dumpMessages);
      if (nextState) contextStreamStates.set(streamKey, nextState);
      else contextStreamStates.delete(streamKey);
      record.contextStreamKey = streamKey;
    }
    record.contextLabel = label;
    record.contextMode = plan.mode;
    record.contextTotalCount = messages.length;
    record.contextNewMessages = plan.newMessages;
    if (plan.mode === 'incremental') record.contextBaseCount = plan.baseCount;
  }

  await appendLine(record);
}

/**
 * BEV-317 D2-②：拆解清单落盘
 */
export async function sinkPlan(
  round: number,
  questions: Array<{ id: string; text: string; status: string; missing?: string }>,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'plan',
    planRound: round,
    planQuestions: questions,
  };

  await appendLine(record);
}

/**
 * BEV-317 D2-②：read_section 工具行动落盘
 */
export async function sinkAction(
  tool: string,
  round: number,
  argsSummary: string,
  resultText: string,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: TraceRecord = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'action',
    actionTool: tool,
    actionRound: round,
    actionArgs: truncate(argsSummary, 100),
    actionResultChars: resultText.length,
    actionResultPreview: truncate(resultText, 120),
  };

  await appendLine(record);
}

/**
 * BEV-329：联网搜索事件落盘
 */
export async function sinkWebSearch(
  query: string,
  provider: string,
  resultCount: number,
  isWeakHit: boolean,
  round?: number,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: any = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'web_search',
    query: truncate(query, 99999),
    provider,
    resultCount,
    isWeakHit,
    ...(round !== undefined ? { round } : {}),
  };

  await appendLine(record);
}

/**
 * BEV-329：网页读取事件落盘
 */
export async function sinkWebRead(
  url: string,
  contentLength: number,
  truncated: boolean,
  round?: number,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: any = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'web_read',
    url: truncate(url, 99999),
    contentLength,
    truncated,
    ...(round !== undefined ? { round } : {}),
  };

  await appendLine(record);
}

/**
 * BEV-329：升级链事件落盘（升级指令/防死锁/认怂闭合）
 */
export async function sinkEscalation(
  trigger: 'book_weak_escalate' | 'web_unavailable' | 'web_weak_exhausted',
  qIds?: string[],
  round?: number,
): Promise<void> {
  if (!sinkEnabled()) return;

  const record: any = {
    ts: new Date().toISOString(),
    turn: turnCounter,
    phase: null,
    kind: 'escalation',
    escalationTrigger: trigger,
    ...(qIds && qIds.length > 0 ? { escalationQIds: qIds } : {}),
    ...(round !== undefined ? { round } : {}),
  };

  await appendLine(record);
}

/**
 * 重置 sink 状态（用于测试或手动清理）
 */
export function resetSink(): void {
  currentSessionFile = null;
  turnCounter = 0;
  appendQueue = Promise.resolve();
  contextStreamStates.clear();
  traceBaseCorrelation = null;
  activeSummaryTraceScope = null;
  summaryTraceQueue = Promise.resolve();
}
