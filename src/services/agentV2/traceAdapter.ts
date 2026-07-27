/**
 * traceAdapter.ts — Agent V2 运行事件 → 开发态 trace（BEV-363 落盘 / BEV-366 console）
 *
 * 落盘：全部事件经 sinkAgentRuntimeEvent 写 NDJSON（与 BEV-365 评测口径对齐）。
 * console：BEV-366 切换后 V1 的 aiChatTrace 打点不再执行，这里补 V2 的 console 翻译，
 * 沿用同一套开关约定——DEV 且 `window.__chatTrace !== false`；`answer_stream` 不打
 * （token 级噪音），事件本身照常落盘。
 */

import type {
  AgentRuntimeEvent, ProbeContext, ProbeDecision, RefLabel,
  ResearchPlan, ResearchSupervisorDecision, SearchActionOutcome,
} from './protocol';
import type { AgentEventSink } from './services';
import {
  sinkAgentRuntimeEvent, sinkProbeIO, sinkTurnStart,
  sinkResearchPlannerIO, sinkResearchSearchBatch, sinkResearchSupervisorIO,
} from '../aiChatTraceSink';

function consoleEnabled(): boolean {
  return import.meta.env.DEV
    && (typeof window === 'undefined' || window.__chatTrace !== false);
}

/** 一次 V2 提问开始：console 分隔横幅 + 落盘 turn_start（推进 turn 计数） */
export function traceV2TurnStart(userMessage: string): void {
  if (consoleEnabled()) {
    console.log('\n════════ Agent V2 Trace ════════');
    console.log(`[提问] ${userMessage.length > 200 ? `${userMessage.slice(0, 200)}…` : userMessage}`);
  }
  void sinkTurnStart(userMessage);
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

export interface PlannerTraceInput {
  resolvedQuestion?: string;
  resourceLabels: string[];
  allowedSources: readonly string[];
  budget: { searchCalls: number; timeMs: number };
}

/** 研究环 Planner 输入/输出打点。console 打摘要，NDJSON 落全量 plan。 */
export function traceV2PlannerIO(input: PlannerTraceInput, plan: ResearchPlan): void {
  if (consoleEnabled()) {
    console.log(
      `[规划输入] resolvedQuestion=${input.resolvedQuestion ?? '无'}`
      + ` · 资源=${input.resourceLabels.length}项${input.resourceLabels.length > 0 ? `（${input.resourceLabels.join('、')}）` : ''}`
      + ` · 来源=${input.allowedSources.join('/') || '无'} · 预算=${input.budget.searchCalls}次/${Math.round(input.budget.timeMs / 1000)}s`,
    );
    console.log(
      `[规划输出] ${plan.planType} · ${plan.questions.length}问题 · 初始动作 ${plan.initialActions.length}个`,
    );
    plan.questions.forEach((q, i) => {
      console.log(`[规划] q${i + 1}: ${q.question.length > 120 ? `${q.question.slice(0, 120)}…` : q.question}`);
    });
    plan.initialActions.forEach(a => {
      console.log(`[规划] → ${a.source} "${a.query}"`);
    });
  }
  void sinkResearchPlannerIO(input, plan);
}

/** 每轮检索批打点。console 打 query→命中数，NDJSON 落 outcome（原文截 300 字）。 */
export function traceV2SearchBatch(round: number, batch: SearchActionOutcome[]): void {
  if (consoleEnabled()) {
    console.log(`[检索批] 第 ${round} 轮 · ${batch.length} 个动作`);
    batch.forEach(o => {
      const tag = o.status === 'ok' ? `${o.results.length}命中` : o.status; // empty / failed
      console.log(`[检索] ${o.action.source} "${o.action.query}" → ${tag}`);
    });
  }
  const trimmed = batch.map(o => ({
    action: o.action,
    status: o.status,
    ...(o.error ? { error: o.error } : {}),
    results: o.results.map(r => ({
      resultRef: r.resultRef,
      questionId: r.questionId,
      source: r.source,
      title: r.title,
      snippet: r.snippet,
      citable: r.citable,
      ...(r.book ? { book: { ...r.book, text: r.book.text.length > SELECTION_PREVIEW_MAX ? `${r.book.text.slice(0, SELECTION_PREVIEW_MAX)}…` : r.book.text } } : {}),
      ...(r.web ? { web: { ...r.web, excerpt: r.web.excerpt && r.web.excerpt.length > SELECTION_PREVIEW_MAX ? `${r.web.excerpt.slice(0, SELECTION_PREVIEW_MAX)}…` : r.web.excerpt } } : {}),
    })),
  }));
  void sinkResearchSearchBatch(round, trimmed);
}

/** 研究环 Supervisor 输入/输出打点。输入（本批命中）已由 traceV2SearchBatch 打过，此处只打决策。 */
export function traceV2SupervisorIO(round: number, decision: ResearchSupervisorDecision): void {
  if (consoleEnabled()) {
    console.log(
      `[督导] 第 ${round} 轮 · ${decision.kind} · 评估 ${decision.questionEvaluations.length}`
      + ` · 新证据 ${decision.evidenceRegistrations.length} · nextActions ${decision.nextActions.length}`
      + `${decision.planPatch ? ` · 追加问题 ${decision.planPatch.addQuestions.length}` : ''}`,
    );
    decision.questionEvaluations.forEach(e => {
      console.log(`[督导] ${e.questionId} → ${e.status}/${e.outcome}${e.findingSummary ? ` · ${e.findingSummary.slice(0, 80)}` : ''}`);
    });
    decision.evidenceRegistrations.forEach(r => {
      console.log(`[督导证据] ${r.resultRef} ${r.relation}: ${r.claim.length > 80 ? `${r.claim.slice(0, 80)}…` : r.claim}`);
    });
    if (decision.message) console.log(`[督导] message: ${decision.message}`);
  }
  void sinkResearchSupervisorIO(round, decision);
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
    case 'research_round':
      return `[研究轮] 第 ${event.round} 轮 · ${event.planType} · 问题 ${event.questionCount} · `
        + `行动 ${event.actionCount}（失败 ${event.failedActions}/空 ${event.emptyActions}）· `
        + `新证据 ${event.newEvidenceCount} · 决策 ${event.decision} · `
        + `剩余检索 ${event.remainingSearchCalls} · ${Math.round(event.elapsedMs)}ms`;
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
