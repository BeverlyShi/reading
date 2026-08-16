/**
 * traceAdapter.ts — Agent V2 运行事件 → 开发态 trace（BEV-363 落盘 / BEV-366 console）
 *
 * 落盘：全部事件经 sinkAgentRuntimeEvent 写 NDJSON（与 BEV-365 评测口径对齐）。
 * console：BEV-366 切换后 V1 的 aiChatTrace 打点不再执行，这里补 V2 的 console 翻译，
 * 沿用同一套开关约定——DEV 且 `window.__chatTrace !== false`；`answer_stream` 不打
 * （token 级噪音），事件本身照常落盘。
 */

import type {
  AgentRuntimeEvent,
  ContextManifest,
  RetrievalGrant,
  TaskScope,
  TranscriptEntry,
} from './protocol';
import type { EvidenceReceipt } from './agent/toolContextCompactor';
import type { AgentEventSink } from './services';
import type { LlmUsage } from '../llm/types';
import {
  setTraceBaseCorrelation,
  sinkAgentLoop, sinkAgentRuntimeEvent, sinkAnswerFinalize,
  sinkResearchTranscript,
  sinkSummaryMaintenance, sinkTurnStart,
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
 * 每轮 agent 循环的记录打点（BEV-368 起的五锚点之一，schema 不变）。硬切阶段 4 起发射点
 * 换成 agentAnswerActor.ts 的驱动器事件适配——旧管线是 transcript 的写库缝，新管线不落
 * transcript 表，只借同一个壳记录「第几轮 assistant 发了哪些工具调用 / 拿到哪些证据」。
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

// [硬切阶段 4 删除] 检索工具边界闸（traceV2ToolGate / ToolGateTraceInfo）、模型交付层长度
//   打点（traceV2ResearcherDelivery）、证据充分性判定（traceV2SufficiencyGate /
//   traceV2SufficiencyGateSkipped）、作答闸门与定向修复（traceV2AnswerGate /
//   traceV2AnswerRepair）随 Gate/Compose 管线整体拆除——它们的发射点已不存在。
//   历史 NDJSON 里的对应 kind 仍可被评测平台读取，落盘侧的 kind 联合类型未收窄。

/**
 * agent 循环的过程打点（护栏 / 出口引用校验 / 终局 / 引用晋升）。
 *
 * 存在的理由：这四类信息此前全在接线层被丢弃——「答案没有角标」既可能是模型压根没写
 * [[cite:src_N]]（exit_check.zeroCitation），也可能是写了但晋升时被剥掉（promotion.issues），
 * 两者在 trace 里长得一模一样。只落 NDJSON，不发 runtime 事件：runtime 事件语义已冻结，
 * 且禁止携带内部 id。
 */
export type AgentLoopTraceInfo =
  | { stage: 'exit_check'; citedAliases: string[]; zeroCitation: boolean; invalidIds: string[]; mismatchedAliases: string[] }
  | { stage: 'final'; status: 'answer' | 'error'; rounds: number; usageTotal: LlmUsage; message?: string }
  | { stage: 'guard'; kind: string; detail: string; round: number }
  | {
      stage: 'citation_promotion';
      promoted: number;
      issues: Array<{ alias: string; code: string; message: string }>;
    }
  /**
   * 本轮起始上下文的记账单（上下文架构方案 §4.4）。落这条的理由与上面四类同源：
   * 「答案没提到那本书」既可能是摘要里压根没有、也可能是有但被预算砍了，
   * 没有 Manifest 时两者在 trace 里长得一模一样。
   */
  | { stage: 'context_manifest'; manifest: ContextManifest }
  /**
   * 旧工具原文被压成回执（方案 §4.5）。没有这条时「模型为什么突然说不出那段原文」查不出是
   * 它自己忘了，还是那一组已经被压掉、而它没去 read_evidence 捞回来。
   */
  | {
      stage: 'tool_context_compacted';
      round: number;
      receipts: EvidenceReceipt[];
      beforeTokens: number;
      afterTokens: number;
    }
  /**
   * 近期原文窗口裁剪。这一刀发生在 context provider 流水线之前，被砍掉的轮次连
   * context_manifest 都记不上账——没有这条时「模型为什么不记得上一轮」查不出是压根没读到、
   * 还是读到了被预算砍了。
   */
  | {
      stage: 'recent_turns_trimmed';
      loaded: number;
      kept: number;
      dropped: number;
      droppedMessageIds: string[];
    }
  /**
   * 本轮范围解析（方案 §4.3）。没有这条时「模型为什么没搜那本书」查不出是范围定歪了、
   * 还是模型自己没选它——沙箱是运行时强制的，被拦掉的调用在别处不留痕。
   */
  | {
      stage: 'task_scope';
      scope: TaskScope;
      grant: RetrievalGrant;
      reason: string;
      rejectedIds: string[];
      degraded: boolean;
    };

function describeAgentLoop(info: AgentLoopTraceInfo): string {
  switch (info.stage) {
    case 'exit_check':
      return `[出口校验] 引用=${info.citedAliases.join('、') || '无'}`
        + (info.zeroCitation ? ' · 零引用' : '')
        + (info.invalidIds.length > 0 ? ` · 非法别名=${info.invalidIds.join('、')}` : '')
        + (info.mismatchedAliases.length > 0 ? ` · 对不上原文=${info.mismatchedAliases.join('、')}` : '');
    case 'final':
      return `[循环终局] ${info.status} · ${info.rounds} 轮 · ${info.usageTotal.totalTokens} token`
        + (info.message ? ` · ${info.message}` : '');
    case 'guard':
      return `[护栏] 第${info.round}轮 ${info.kind} · ${info.detail}`;
    case 'citation_promotion':
      return `[引用晋升] ${info.promoted} 条`
        + (info.issues.length > 0
          ? ` · 剥离 ${info.issues.map(issue => `${issue.alias || '?'}(${issue.code})`).join('、')}`
          : '');
    case 'recent_turns_trimmed':
      return `[近期原文] 读到 ${info.loaded} 条 · 保留 ${info.kept} 条`
        + (info.dropped > 0 ? ` · 砍掉 ${info.dropped} 条=${info.droppedMessageIds.join('、')}` : '');
    case 'task_scope': {
      const named = [...info.scope.topicIds, ...info.scope.bookIds].join('、') || '无';
      return `[范围] ${info.scope.mode} · 指名=${named}`
        + ` · 可搜 ${info.grant.allowedBookIds.length} 本`
        + ` · 建议优先 ${info.grant.preferredBookIds?.length ?? 0} 本`
        + ` · 联网=${info.grant.webAllowed}`
        + (info.degraded ? ' · 已降级' : '')
        + (info.rejectedIds.length > 0 ? ` · 验真丢弃=${info.rejectedIds.join('、')}` : '')
        + ` · ${info.reason}`;
    }
    case 'context_manifest': {
      const { budget, entries } = info.manifest;
      const included = entries.filter(entry => entry.status === 'included');
      const excluded = entries.length - included.length;
      const byProvider = new Map<string, number>();
      for (const entry of included) {
        byProvider.set(entry.provider, (byProvider.get(entry.provider) ?? 0) + entry.tokens);
      }
      const breakdown = [...byProvider].map(([provider, tokens]) => `${provider}=${tokens}`).join(' · ');
      return `[上下文] ${included.length} 段 / ${budget.used} token${budget.limit > 0 ? `（上限 ${budget.limit}）` : ''}`
        + (breakdown ? ` · ${breakdown}` : '')
        + (excluded > 0 ? ` · 排除 ${excluded} 段` : '');
    }
    case 'tool_context_compacted': {
      const aliases = info.receipts.flatMap(receipt => receipt.evidenceAliases);
      return `[工具压缩] 第${info.round}轮 ${info.receipts.length} 组 → 回执`
        + ` · ${info.beforeTokens}→${info.afterTokens} token`
        + (aliases.length > 0 ? ` · 别名 ${aliases.join('、')}` : '');
    }
  }
}

export function traceV2AgentLoop(researchSessionId: string, info: AgentLoopTraceInfo): void {
  if (consoleEnabled()) console.log(describeAgentLoop(info));
  void sinkAgentLoop(researchSessionId, info);
}

/**
 * agentAnswerActor.ts 的最终归宿打点（BEV-368 起的五锚点之一，schema 不变）。
 * 'fallback' / 'salvage' / 'no_evidence_blocked' 三个 destination 仅为历史 trace 保留可解析性
 * ——兜底摘要与草稿抢救随 Gate 管线拆除，新写入恒为 'finalize'。
 */
export interface AnswerFinalizeTraceInfo {
  destination: 'finalize' | 'fallback' | 'salvage' | 'no_evidence_blocked';
  coverage?: 'complete' | 'partial';
  /** 实际交付给用户的答案全文（FinalAnswer.body，渲染后的最终形态） */
  answerBody?: string;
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
  /** 模型自产 scope 被丢弃的元素数（跨批累加，§4.2：范围只许代码盖章） */
  rejectedScopes?: number;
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
      info.rejectedScopes ? `模型自产scope=${info.rejectedScopes}` : null,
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
    case 'research_progress':
      return `[研究] ${event.message}`;
    // research_round 是 v1 固定阶段链遗留事件类型，BEV-372 起无发射点——保留分支会读到永远
    // 走不到的 event 字段（TypeScript 仍可窄化，但运行时不会出现），故不再翻译，NDJSON 落盘
    // 兼容旧数据的口径不受影响（sinkAgentRuntimeEvent 仍按 kind='research_round' 落盘）。
    case 'research_loop_started':
      return `[研究环] 启动 · ${event.scopeSummary}`;
    case 'research_scope_decided':
      return `[研究环] 范围已定 · ${event.scopeSummary}`;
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
    case 'books_imported':
      return `[导入] ${event.books.length} 条落地 · ${event.books.map(b => b.title).join('、')}`;
    case 'outline_changed':
      return `[大纲] ${event.change.status} · ${event.change.items.length} 项 · plan=${event.change.planId}`;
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
