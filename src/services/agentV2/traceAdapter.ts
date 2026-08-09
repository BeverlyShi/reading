/**
 * traceAdapter.ts — Agent V2 运行事件 → 开发态 trace（BEV-363 落盘 / BEV-366 console）
 *
 * 落盘：全部事件经 sinkAgentRuntimeEvent 写 NDJSON（与 BEV-365 评测口径对齐）。
 * console：BEV-366 切换后 V1 的 aiChatTrace 打点不再执行，这里补 V2 的 console 翻译，
 * 沿用同一套开关约定——DEV 且 `window.__chatTrace !== false`；`answer_stream` 不打
 * （token 级噪音），事件本身照常落盘。
 */

import type {
  AgentRuntimeEvent, EvidenceAssessmentSummary, ProbeContext, ProbeDecision, RefLabel,
  RejectionCode, SemanticReviewResult, TranscriptEntry,
} from './protocol';
import type { AnswerGateOutcome } from './answer/answerGate';
import type { SufficiencyGateSkipReason } from './research/sufficiencyCheckpoint';
import type { AgentEventSink } from './services';
import {
  setTraceBaseCorrelation,
  sinkAgentRuntimeEvent, sinkAnswerFinalize, sinkAnswerGateIO, sinkAnswerRepairIO, sinkAnswerReviewIO,
  sinkProbeIO, sinkResearcherDelivery, sinkResearchPromptBudget, sinkResearchToolGate, sinkResearchTranscript,
  sinkSufficiencyGateIO, sinkSufficiencyGateSkipped,
  sinkSummaryMaintenance, sinkTurnStart,
  traceRecordingEnabled,
  type SufficiencyGateTraceInfo,
  withSummaryTraceCorrelation,
} from '../aiChatTraceSink';

function consoleEnabled(): boolean {
  return import.meta.env.DEV
    && (typeof window === 'undefined' || window.__chatTrace !== false);
}

/** 一次提问所归属的会话/任务——appEntry.ts buildFrozenTask 冻结后手里就有这三样。 */
export interface TurnCorrelation {
  conversationId: string;
  taskId: string;
  runId: string;
}

/**
 * 一次 V2 提问开始：console 分隔横幅 + 落盘 turn_start（推进 turn 计数）。
 * BEV-368：先落基础关联（conversationId/taskId/runId），本轮后续所有打点（无论是否
 * 携带自己的关联字段）都会被 appendLine 合并进这份关联——普通对话由此在平台可按对话/
 * 任务查询 trace，见 aiChatTraceSink.ts setTraceBaseCorrelation 头注释。
 */
export function traceV2TurnStart(userMessage: string, correlation: TurnCorrelation): void {
  setTraceBaseCorrelation(correlation);
  if (consoleEnabled()) {
    console.log('\n════════ Agent V2 Trace ════════');
    console.log(`[提问] ${userMessage.length > 200 ? `${userMessage.slice(0, 200)}…` : userMessage}`);
  }
  void sinkTurnStart(userMessage);
}

/** 为 fire-and-forget 摘要冻结启动时关联；模型级 trace 与维护结果共用该作用域。 */
export function withV2SummaryTraceCorrelation<T>(
  correlation: TurnCorrelation,
  run: () => Promise<T>,
): Promise<T> {
  return withSummaryTraceCorrelation(correlation, run);
}

const SELECTION_PREVIEW_MAX = 300;

function fmtRef(item?: RefLabel): string {
  return item ? item.label : '无';
}

function fmtScope(scope: ProbeDecision['resolvedScope']): string {
  if (scope.status === 'none') return 'none';
  if (scope.status === 'ambiguous') {
    return `ambiguous[${scope.candidates.map(c => `${c.type}:${c.label}`).join('、')}]`;
  }
  return `resolved/${scope.confidence}[${scope.targets.map(t => `${t.type}:${t.label}`).join('、')}]`;
}

/**
 * 探测环输入/输出打点（研究环自我迭代 §3.7 trace 补盲的探测环部分）。
 * console 打人读摘要，NDJSON 落全量——「消解到哪本书、confidence 高低」此前
 * 只能翻 SQLite agent_tasks 才看得到。
 */
export function traceV2ProbeIO(context: ProbeContext, decision: ProbeDecision): void {
  const focus = context.focus ?? {};
  if (consoleEnabled()) {
    const selection = focus.selection
      ? `${focus.selection.preview.length}字${focus.selection.sourceBook ? `（来源 ${focus.selection.sourceBook.label}）` : ''}`
      : '无';
    console.log(
      `[探测输入] currentBook=${fmtRef(focus.currentBook)} · currentChapter=${fmtRef(focus.currentChapter)}`
      + ` · currentTopic=${fmtRef(focus.currentTopic)} · 点名资源=${focus.mentionedResources?.length ?? 0}项 · 选区=${selection}`,
    );
    console.log(
      `[探测输出] ${decision.kind} · scope=${fmtScope(decision.resolvedScope)} · constraint=${decision.sourceConstraint.mode}`,
    );
    if (decision.resolvedQuestion) console.log(`[探测输出] resolvedQuestion: ${decision.resolvedQuestion}`);
    if (decision.kind === 'clarify') console.log(`[探测输出] clarificationQuestion: ${decision.clarificationQuestion}`);
  }
  const focusForSink = focus.selection && focus.selection.preview.length > SELECTION_PREVIEW_MAX
    ? {
        ...focus,
        selection: {
          ...focus.selection,
          preview: `${focus.selection.preview.slice(0, SELECTION_PREVIEW_MAX)}…`,
        },
      }
    : focus;
  void sinkProbeIO(focusForSink, context.task.userMessage, decision);
}

/** 归一空白后截前 max 字，超长补「…」——与 SELECTION_PREVIEW_MAX 同口径的通用预览工具 */
function preview(text: string, max: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

/** toolUseId 取尾 6 位，供 tool_result entry 在拿不到工具名时兜底展示 */
function toolUseIdTail(toolUseId: string): string {
  return toolUseId.length > 6 ? toolUseId.slice(-6) : toolUseId;
}

/**
 * research/loopLand.ts 每条新写入 transcript entry 的打点（BEV-368：researcher loop 逐轮
 * trace 补盲）。只挂在 upsertTranscriptEntry 的写入缝上——loopMessages.assembleMessages
 * 重放整个 transcript 给模型时不会再经过这里，resume 因而不会重复打历史。
 */
export function traceV2Transcript(researchSessionId: string, entry: TranscriptEntry): void {
  if (consoleEnabled()) {
    if (entry.kind === 'assistant') {
      const toolsSummary = entry.toolCalls.length > 0
        ? entry.toolCalls.map(c => `${c.tool}(${preview(JSON.stringify(c.input), 120)})`).join('、')
        : '';
      console.log(
        `[轮记录] 第${entry.turnIndex}轮 assistant`
        + ` · ${entry.text ? preview(entry.text, SELECTION_PREVIEW_MAX) : '无正文'}`
        + (toolsSummary ? ` · 工具调用: ${toolsSummary}` : ''),
      );
    } else {
      console.log(
        `[轮记录] 第${entry.turnIndex}轮 结果#${entry.ordinal} · toolUseId尾=${toolUseIdTail(entry.toolUseId)}`
        + ` · ${preview(entry.content, SELECTION_PREVIEW_MAX)}`
        + (entry.isError ? ' · isError' : '')
        + (entry.errorCode ? ` · errorCode=${entry.errorCode}` : ''),
      );
    }
  }
  void sinkResearchTranscript(
    researchSessionId,
    entry.turnIndex,
    entry.ordinal,
    entry,
    entry.kind === 'tool_result' ? entry.rawResultRef : undefined,
  );
}

/** research/toolExecutor.ts / research/tools/readPage.ts 的检索工具边界闸裁决打点（BEV-368）。 */
export interface ToolGateTraceInfo {
  tool: string;
  /** search_books/search_web 的 query，read_page 的 alias 或 canonical URL */
  query: string;
  verdict: 'pass' | RejectionCode;
  budgetConsumed: boolean;
  /** 该处若已顺带算出剩余预算就带上；不为了打点单独多查一次库（见 toolExecutor.ts 接线） */
  remainingBudget?: { searchCalls: number; pageReads: number };
  actionId?: string;
  /**
   * P0-2：search_books/search_web 模型透传的可观测意图信息，原样落 trace。read_page 没有
   * 这两个字段。P0-3 起 gapId 会参与门禁判定（见 research/tools/toolGate.ts 第 8 道闸），
   * 但判定结果体现在 verdict 字段，这里仍只是原样透传，不重复判定逻辑。
   */
  queryLanguage?: string;
  gapId?: string;
  /** P0-3：本次调用若携带了可解析的 Evidence Assessment，附带摘要（维度数/required missing 数/verdict）——不整体复制 assessment。 */
  assessment?: EvidenceAssessmentSummary;
  /**
   * #16：本次调用本应因缺 assessment/gapId 被拒绝，但命中防死锁豁免（本会话此前已发生过
   * 一次 assessment_required 拒绝）而放行执行——供「携带率/违规率」观测，见 research/tools/
   * toolGate.ts 第 9 道闸。缺省/false 表示未命中豁免（含 verdict 本身就不是 assessment_required
   * 拒绝的全部情形）。
   */
  assessmentViolation?: boolean;
}

export function traceV2ToolGate(researchSessionId: string, turnIndex: number, info: ToolGateTraceInfo): void {
  if (consoleEnabled()) {
    const budgetLabel = info.remainingBudget
      ? ` · 剩余预算 searchCalls=${info.remainingBudget.searchCalls}/pageReads=${info.remainingBudget.pageReads}`
      : '';
    const intentLabel = [
      info.queryLanguage ? `queryLanguage=${info.queryLanguage}` : '',
      info.gapId ? `gapId=${info.gapId}` : '',
      info.assessment
        ? `assessment(dims=${info.assessment.dimensionCount},missing=${info.assessment.requiredMissingCount},verdict=${info.assessment.verdict})`
        : '',
      info.assessmentViolation ? 'assessmentViolation' : '',
    ].filter(Boolean).join(' ');
    console.log(
      info.verdict === 'pass'
        ? `[闸门] ${info.tool} "${info.query}" 放行${budgetLabel}${intentLabel ? ` · ${intentLabel}` : ''}`
        : `[闸门] ${info.tool} "${info.query}" 拒绝(${info.verdict}) · ${info.budgetConsumed ? '扣预算' : '不扣预算'}${budgetLabel}${intentLabel ? ` · ${intentLabel}` : ''}`,
    );
  }
  void sinkResearchToolGate(researchSessionId, turnIndex, info);
}

/**
 * P1-3a：模型实际收到的交付层内容打点（research/toolExecutor.ts assembleDeliveryContexts /
 * enforceCallBudget 之后）——只记长度与截断标志，不复制正文本身，用于区分「候选已进入
 * 检索结果」与「候选正文真的交付给了模型」，排查 context_text 参与检索但被预算挤掉的情况。
 */
export interface ResearcherDeliveryTraceInfo {
  toolUseId: string;
  candidates: Array<{
    alias: string;
    snippetOriginalChars: number;
    /** 检索工具从来源正文截出的摘录长度，可与 original/delivered 分层对比。 */
    snippetExcerptChars?: number;
    snippetDeliveredChars: number;
    snippetTruncated: boolean;
    /** P0-3B（BEV-368 §8.4）：只在该候选原本带 contextNote 时才出现，口径同 contextText 三件套 */
    noteOriginalChars?: number;
    noteExcerptChars?: number;
    noteDeliveredChars?: number;
    noteTruncated?: boolean;
  }>;
  contextTextOriginalChars?: number;
  contextTextDeliveredChars?: number;
  contextTextTruncated: boolean;
}

export function traceV2ResearcherDelivery(
  researchSessionId: string,
  turnIndex: number,
  info: ResearcherDeliveryTraceInfo,
): void {
  if (consoleEnabled()) {
    const truncatedCandidates = info.candidates.filter(c => c.snippetTruncated).length;
    console.log(
      `[交付] toolUseId=${info.toolUseId} · 候选 ${info.candidates.length} 条（截断 ${truncatedCandidates} 条）`
      + (info.contextTextDeliveredChars !== undefined
        ? ` · contextText ${info.contextTextDeliveredChars}字${info.contextTextTruncated ? '（已截断）' : ''}`
        : ''),
    );
  }
  void sinkResearcherDelivery(researchSessionId, turnIndex, info);
}

/**
 * C1-c：研究环单轮 prompt 的分区估算打点。总量由 withLlmTrace 的 prompt_estimate 覆盖，
 * 这里补「涨的是哪一段」——研究环每轮重放全量 transcript，总量涨得快是必然，只有
 * system / contract / transcript 三分区能区分「系统提示词写胖了」和「历史攒太多了」。
 * 分区按消息位置切（assembleMessages 恒定产出 [system, contract, ...transcript]）。
 */
export interface ResearchPromptBudgetTraceInfo {
  totalTokens: number;
  systemTokens: number;
  contractTokens: number;
  transcriptTokens: number;
  messageCount: number;
}

/**
 * F12：分区估算的**前置**开关——算 info 要扫全量 messages（研究环每轮重放 ⇒ O(transcript²)），
 * 生产环境 console 与 sink 都关，这份扫描纯属白做。调用方（loopDriver）先问这里再算 info。
 * 口径 = traceV2ResearchPromptBudget 内部两个消费方的并集，两者任一开着都照常出数。
 */
export function researchPromptBudgetTraceEnabled(): boolean {
  return consoleEnabled() || traceRecordingEnabled();
}

export function traceV2ResearchPromptBudget(
  researchSessionId: string,
  turnIndex: number,
  info: ResearchPromptBudgetTraceInfo,
): void {
  if (consoleEnabled()) {
    console.log(
      `[提示词预算] 第${turnIndex}轮 · 合计约 ${info.totalTokens} token`
      + ` · system=${info.systemTokens} / contract=${info.contractTokens} / transcript=${info.transcriptTokens}`
      + ` · 消息 ${info.messageCount} 条`,
    );
  }
  void sinkResearchPromptBudget(researchSessionId, turnIndex, info);
}

/** 严格协议校验后的 Evidence Sufficiency Gate 判定；不解析或推导模型原文。 */
export function traceV2SufficiencyGate(
  researchSessionId: string,
  info: SufficiencyGateTraceInfo,
): void {
  if (consoleEnabled()) {
    console.log(
      `[证据充分性判定] revision=${info.evidenceRevisionId} · ${info.verdict} → ${info.action}`
      + ` · supported=${info.dimensions.filter(item => item.status === 'supported').length}`
      + ` / missing=${info.dimensions.filter(item => item.status === 'missing').length}`
      + ` · nextAcquisitions=${info.nextAcquisitions.length}`,
    );
  }
  void sinkSufficiencyGateIO(researchSessionId, info);
}

/**
 * 阶段 5（§3.7 末段第 4 条）：Gate 因模式或前置条件被跳过时的结构化原因。与判定打点分开
 * 落盘（kind='sufficiency_gate_skipped'），不污染"问了几次判官"的评测口径。
 */
export function traceV2SufficiencyGateSkipped(
  researchSessionId: string,
  info: { evidenceRevisionId?: string; reason: SufficiencyGateSkipReason },
): void {
  if (consoleEnabled()) {
    console.log(
      `[证据充分性判定] 跳过（${info.reason}）`
      + (info.evidenceRevisionId ? ` · revision=${info.evidenceRevisionId}` : ''),
    );
  }
  void sinkSufficiencyGateSkipped(researchSessionId, info);
}

/** answerActorsV2.ts validateAnswer 的 Answer Gate 裁决打点（BEV-368）。 */
export function traceV2AnswerGate(researchSessionId: string, outcome: AnswerGateOutcome): void {
  if (consoleEnabled()) {
    const detail = outcome.verdict === 'low_risk' || outcome.verdict === 'needs_review'
      ? `引用 ${outcome.promotion.citations.length} 条 · 引用校验问题 ${outcome.promotion.issues.length} 个`
      : outcome.verdict === 'mechanical_fail'
      ? `机械问题 ${outcome.issues.length} 个`
      : outcome.verdict === 'fallback'
      ? `原因：${outcome.reason}`
      : outcome.message;
    console.log(`[作答闸门] ${outcome.verdict} · ${detail}`);
  }
  void sinkAnswerGateIO(researchSessionId, outcome);
}

/**
 * answerActorsV2.ts reviewAnswer 的语义审查结果打点（BEV-368 R1/R2/R4）。checks 只含
 * violation 条目（空数组=通过），degraded=true 表示审查器本身不可用（走既有 fallback）。
 */
export function traceV2AnswerReview(researchSessionId: string, result: SemanticReviewResult): void {
  if (consoleEnabled()) {
    if (result.degraded) {
      console.log('[作答审查] 审查器降级（截断/解析失败两次尝试均未成功）→ 走 fallback 证据摘要');
    } else {
      const material = result.checks.filter(c => c.severity === 'material');
      const minor = result.checks.filter(c => c.severity === 'minor');
      console.log(
        `[作答审查] 违规 ${result.checks.length} 项 · material ${material.length} · minor ${minor.length}`
        + (result.checks.length > 0 ? `（${result.checks.map(v => v.code).join('、')}）` : ''),
      );
    }
  }
  void sinkAnswerReviewIO(researchSessionId, result);
}

/** answerActorsV2.ts repairAnswer 的编排决策打点：触发原因 + repairCount（模型 I/O 见 llm_output，BEV-368）。 */
export interface AnswerRepairTraceInfo {
  trigger: 'gate_mechanical_fail' | 'review_blocking';
  repairCount: number;
  issueCount: number;
}

export function traceV2AnswerRepair(researchSessionId: string, info: AnswerRepairTraceInfo): void {
  if (consoleEnabled()) {
    console.log(`[作答修复] 触发=${info.trigger} · repairCount=${info.repairCount} · 问题数=${info.issueCount}`);
  }
  void sinkAnswerRepairIO(researchSessionId, info);
}

/** answerActorsV2.ts finalizeAnswer/fallbackAnswerV2 的最终归宿打点（BEV-368；BEV-360 增 salvage）。 */
export interface AnswerFinalizeTraceInfo {
  destination: 'finalize' | 'fallback' | 'salvage' | 'no_evidence_blocked';
  coverage?: 'complete' | 'partial';
}

export function traceV2AnswerFinalize(researchSessionId: string, info: AnswerFinalizeTraceInfo): void {
  if (consoleEnabled()) {
    console.log(`[作答终局] ${info.destination}${info.coverage ? ` · coverage=${info.coverage}` : ''}`);
  }
  void sinkAnswerFinalize(researchSessionId, info);
}

/**
 * 滚动摘要维护打点（A3-d）。摘要链此前是纯黑箱：模型产出的 patch 有多少被拒收、
 * 一次维护打了几批、裁剪后 state 有多大，出问题只能靠「摘要为什么是空的」倒推。
 * 模型级 token/耗时由 withLlmTrace('滚动摘要') 覆盖，此处不重复。
 */
export interface SummaryMaintenanceTraceInfo {
  result: 'updated' | 'rebuilt' | 'skipped' | 'failed';
  /** 本次实际打了几批（= 几次模型调用）；skipped 时为 0 */
  batches?: number;
  /** 各字段命中条数（跨批累加） */
  fieldCounts?: Record<string, number>;
  /** 元素级外形校验拒收数（跨批累加） */
  rejectedByShape?: number;
  /** ref 真值校验拒收数（跨批累加） */
  rejectedByRef?: number;
  /** 被 trimState 条数上界挤出 state 的元素数（跨批累加，A3-e） */
  droppedByLimit?: number;
  /** 裁剪后落库 state 的估算 token（观测硬兜底是否在生效） */
  stateTokens?: number;
}

export function traceV2SummaryMaintenance(
  conversationId: string,
  info: SummaryMaintenanceTraceInfo,
): void {
  if (consoleEnabled()) {
    const detail = [
      info.batches !== undefined ? `批数=${info.batches}` : null,
      info.rejectedByShape ? `外形拒收=${info.rejectedByShape}` : null,
      info.rejectedByRef ? `ref拒收=${info.rejectedByRef}` : null,
      info.droppedByLimit ? `上限挤出=${info.droppedByLimit}` : null,
      info.stateTokens !== undefined ? `state≈${info.stateTokens}token` : null,
    ].filter(Boolean).join(' · ');
    console.log(`[摘要维护] ${info.result}${detail ? ` · ${detail}` : ''}`);
  }
  void sinkSummaryMaintenance(conversationId, info);
}

function describe(event: AgentRuntimeEvent): string | null {
  switch (event.type) {
    case 'task_started':
      return `[任务] 启动 · taskId=${event.taskId}`;
    case 'phase_started':
      return `[阶段] ${event.phase} 开始`;
    case 'phase_completed':
      return `[阶段] ${event.phase} 完成`;
    case 'probe_ref_rejected':
      return `[探测] 模型编造的 ref 已剔除：${event.ref}（${event.reason}）`;
    case 'first_turn_violation':
      return `[探测] 首轮工具调用违规：${event.violation}（丢弃 ${event.dropped} 个）`;
    case 'decision_required':
      return `[决策] 等待用户（${event.decisionKind}）· decisionId=${event.decisionId}`;
    case 'decision_resolved':
      return `[决策] 已解决 · decisionId=${event.decisionId}`;
    case 'research_progress':
      return `[研究] ${event.message}`;
    // research_round 是 v1 固定阶段链遗留事件类型，BEV-372 起无发射点——保留分支会读到永远
    // 走不到的 event 字段（TypeScript 仍可窄化，但运行时不会出现），故不再翻译，NDJSON 落盘
    // 兼容旧数据的口径不受影响（sinkAgentRuntimeEvent 仍按 kind='research_round' 落盘）。
    case 'research_loop_started':
      return `[研究环] 启动 · ${event.scopeSummary}`;
    case 'research_turn_started':
      return `[研究轮] 第 ${event.turnIndex} 轮开始`;
    // Trace v2（§3.10）：相位与失败边。字段全是结构化枚举/序号，不含模型文本，
    // console 与落盘都按结构化渲染，不做任何 HTML 注入。
    case 'research_agent_phase_started':
      return `[研究相位] ${event.phase}`
        + (event.acquisitionIndex !== undefined ? ` · 取证#${event.acquisitionIndex}` : '')
        + (event.evidenceRevisionId ? ` · revision=${event.evidenceRevisionId}` : '')
        + (event.acquisitionOrigin ? ` · origin=${event.acquisitionOrigin}` : '');
    case 'research_tool_started':
      return `[工具] ${event.tool} 开始 · ${event.summary}`;
    case 'research_tool_finished':
      return `[工具] ${event.tool} ${event.status} · ${event.summary}`;
    case 'research_forced_closure':
      return `[研究环] 强制收口（换收口工具集）${event.reason ? ` · reason=${event.reason}` : ''}`;
    case 'research_answer_pending':
      return `[研究环] submit_answer 已受理 · coverage=${event.coverage}`;
    case 'research_turn_violation':
      return `[研究环] 轮内违规 ${event.violation} · 丢弃 ${event.dropped} 个调用`;
    case 'task_completed':
      return '[终态] completed';
    case 'task_partial':
      return '[终态] partial（带证据边界交付）';
    case 'task_blocked':
      return `[终态] blocked · ${event.blocked.reasonCode} · ${event.blocked.message}`;
    case 'task_failed':
      return `[终态] failed · ${event.failure.code} · ${event.failure.message}`;
    case 'task_cancelled':
      return '[终态] cancelled';
    case 'answer_stream':
      return null;
    default:
      return null;
  }
}

export class AgentV2TraceEventSink implements AgentEventSink {
  emit(event: AgentRuntimeEvent): void {
    if (consoleEnabled()) {
      const line = describe(event);
      if (line) console.log(line);
    }
    void sinkAgentRuntimeEvent(event);
  }
}
