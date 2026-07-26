/**
 * traceAdapter.ts — Agent V2 运行事件 → 开发态 trace（BEV-363 落盘 / BEV-366 console）
 *
 * 落盘：全部事件经 sinkAgentRuntimeEvent 写 NDJSON（与 BEV-365 评测口径对齐）。
 * console：BEV-366 切换后 V1 的 aiChatTrace 打点不再执行，这里补 V2 的 console 翻译，
 * 沿用同一套开关约定——DEV 且 `window.__chatTrace !== false`；`answer_stream` 不打
 * （token 级噪音），事件本身照常落盘。
 */

import type { AgentRuntimeEvent, ProbeContext, ProbeDecision, RefLabel } from './protocol';
import type { AgentEventSink } from './services';
import { sinkAgentRuntimeEvent, sinkProbeIO, sinkTurnStart } from '../aiChatTraceSink';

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
