/**
 * traceRecordsToSpans.ts — 兜底层：把大平表事件流（TraceRecord NDJSON）转成 AgentPrism 的
 * TraceSpan 树。
 *
 * 这一层的承诺是**开放性**：每条事件无条件产出一个 span，raw 是整条事件的完整 JSON，标量
 * 字段机械进属性表——注册表没登记过的 kind、甚至 TraceRecord 类型里压根不存在的新 kind，
 * 照样是轨迹上一个完整可检查的节点。旧平台逐 kind 手写渲染、认不出就显示 120 字截断 JSON
 * 的病根，就断在这里。
 *
 * 三层分工：本文件（兜底）→ conventions.ts（认字段名）→ registry.ts（认 kind，可选皮肤）。
 *
 * 挂树口径沿用旧平台（index.html sectionOfEvent / attachResearchRounds）：一问一棵树，
 * 树根是 agent_invocation，根下是「开局 → 第 N 轮 … → 收口」。
 */

import type { TraceSpan, TraceSpanStatus } from "@evilmartians/agent-prism-types";

import {
  asRecord,
  eventAttributes,
  eventLabel,
  eventRound,
  eventTiming,
  eventTokens,
  eventTreeKey,
  str,
  type TraceEvent,
} from "./conventions";
import { buildLlmCallSpan, contextInputOf, groupLlmCalls, stitchContextMessages } from "./llmCalls";
import {
  lookupDecoration,
  type DecorationContext,
  type EvidenceAliasMap,
  type ToolCallRef,
} from "./registry";

/** kind='agent_loop' 的七个 stage 分属开局/收口，其余（guard、tool_context_compacted）带 round，进轮卡片 */
const SETUP_STAGES = new Set(["task_scope", "context_manifest", "recent_turns_trimmed"]);
const CLOSING_STAGES = new Set(["exit_check", "citation_promotion", "final"]);
/** 终局系事件：交付与摘要维护发生在所有轮次之后 */
const CLOSING_KINDS = new Set(["answer_finalize", "summary_maintenance"]);
const TERMINAL_RUNTIME_TYPES = new Set([
  "task_completed",
  "task_partial",
  "task_cancelled",
  "task_blocked",
  "task_failed",
]);

type Placement = { bucket: "root" | "setup" | "closing" } | { bucket: "round"; round: number };

/**
 * 别名原文按 researchSessionId 分册（server.mjs /api/evidence 的返回按会话查）：
 * 一份 trace 里可能有多个研究会话，展开时按事件自己的 researchSessionId 取册，不跨会话串。
 */
export interface TraceAdapterOptions {
  aliasesBySession?: Record<string, EvidenceAliasMap>;
}

export function traceRecordsToSpans(
  records: readonly unknown[],
  options: TraceAdapterOptions = {},
): TraceSpan[] {
  const events = records
    .map(record => asRecord(record) as TraceEvent | undefined)
    .filter((event): event is TraceEvent => event !== undefined)
    // 乱序落盘（并发写、时钟回拨）不能把轮次传播打乱：先按时间排稳，再挂树。
    .map((event, index) => ({ event, index }))
    .sort((a, b) => timeOf(a.event) - timeOf(b.event) || a.index - b.index)
    .map(entry => entry.event);

  const groups = new Map<string, TraceEvent[]>();
  for (const event of events) {
    const key = eventTreeKey(event);
    const bucket = groups.get(key);
    if (bucket) bucket.push(event);
    else groups.set(key, [event]);
  }

  return [...groups.entries()]
    .map(([key, groupEvents]) => buildTurnTree(key, groupEvents, options))
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
}

/**
 * 树内的工具调用索引：assistant 轮记录里记下的每次调用，供同轮 tool_result 认领输入侧。
 *
 * 两把键都放进同一张表：toolUseId 是本该配对的那把；`t<轮次>:<工具名>` 是兜底的那把——
 * 现管线两侧的 toolUseId 生成规则不同（见 registry.ts toolCallOf），只留前者等于恒配不上。
 */
function buildToolCallIndex(events: readonly TraceEvent[]): Map<string, ToolCallRef> {
  const index = new Map<string, ToolCallRef>();
  for (const event of events) {
    if (str(event.kind) !== "research_transcript") continue;
    const entry = asRecord(event.transcriptEntry);
    if (!entry || entry.kind !== "assistant") continue;
    const turnIndex = typeof entry.turnIndex === "number" ? entry.turnIndex : undefined;
    const calls = Array.isArray(entry.toolCalls) ? entry.toolCalls : [];
    for (const raw of calls) {
      const call = asRecord(raw);
      if (!call) continue;
      const tool = str(call.tool) ?? str(call.name);
      if (!tool) continue;
      const ref: ToolCallRef = { tool, input: call.input ?? call.arguments };
      const useId = str(call.toolUseId);
      if (useId) index.set(useId, ref);
      if (turnIndex !== undefined && !index.has(`t${turnIndex}:${tool}`)) {
        index.set(`t${turnIndex}:${tool}`, ref);
      }
    }
  }
  return index;
}

function timeOf(ev: TraceEvent): number {
  return eventTiming(ev).endTime.getTime();
}

/**
 * 一问一棵树。轮次归属的传播规则同旧平台 attachResearchRounds：自带轮次字段的事件说了算，
 * 不带的按到达顺序归到「最近一次出现的轮次」；第一个轮次出现之前的归开局，收口系事件出现
 * 之后的归收口。归不了轮的事件挂根下，不丢弃。
 */
function buildTurnTree(key: string, events: TraceEvent[], options: TraceAdapterOptions): TraceSpan {
  const setupChildren: TraceSpan[] = [];
  const closingChildren: TraceSpan[] = [];
  const rootChildren: TraceSpan[] = [];
  const rounds = new Map<number, TraceSpan[]>();

  let phase: "setup" | "rounds" | "closing" = "setup";
  let currentRound = 0;

  // 模型调用的配对与输入拼接按树内做：contextStreamKey 的累积不跨问题。
  const { calls, absorbed } = groupLlmCalls(events);
  const stitched = stitchContextMessages(events);
  const toolCalls = buildToolCallIndex(events);

  events.forEach((event, index) => {
    // 已并入某次调用的成员事件不再单独成节点，原始 JSON 在调用 span 的 Raw 面板里。
    if (absorbed.has(event)) return;
    const call = calls.get(event);
    const ctx = decorationContextOf(event, toolCalls, options);
    const span = call
      ? buildLlmCallSpan(call, `${key}-${index}`, stitched.get(event), ctx)
      : buildEventSpan(event, `${key}-${index}`, contextInputOf(event, stitched), ctx);
    const placement = placeEvent(event, phase, currentRound);
    if (placement.bucket === "round") {
      currentRound = placement.round;
      if (phase === "setup") phase = "rounds";
      const bucket = rounds.get(placement.round);
      if (bucket) bucket.push(span);
      else rounds.set(placement.round, [span]);
      return;
    }
    if (placement.bucket === "closing") {
      phase = "closing";
      closingChildren.push(span);
      return;
    }
    if (placement.bucket === "setup") {
      setupChildren.push(span);
      return;
    }
    rootChildren.push(span);
  });

  const children: TraceSpan[] = [...rootChildren];
  if (setupChildren.length > 0) {
    children.push(buildContainer(`${key}-setup`, "开局 · 冻结与上下文", "chain_operation", setupChildren));
  }
  for (const round of [...rounds.keys()].sort((a, b) => a - b)) {
    children.push(
      buildContainer(
        `${key}-round-${round}`,
        round === 0 ? "第 0 轮 · 启动" : `第 ${round} 轮`,
        "agent_invocation",
        rounds.get(round) ?? [],
      ),
    );
  }
  if (closingChildren.length > 0) {
    children.push(buildContainer(`${key}-closing`, "收口与交付", "chain_operation", closingChildren));
  }
  children.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

  const turnStart = events.find(event => event.kind === "turn_start");
  const userMsg = str(turnStart?.userMsg);
  const envelope = envelopeOf(children);

  return {
    id: key,
    title: userMsg ? `提问 · ${summarize(userMsg, 60)}` : `提问 · ${key}`,
    type: "agent_invocation",
    startTime: envelope.startTime,
    endTime: envelope.endTime,
    duration: envelope.duration,
    status: rollUpStatus(children),
    input: userMsg,
    tokensCount: sumTokens(children),
    attributes: eventAttributes(pickTurnMeta(events[0])),
    raw: JSON.stringify({ treeKey: key, eventCount: events.length }, null, 2),
    children,
  };
}

/** 事件归到哪个桶：显式轮次 > 开局/收口的 stage 与 kind > 沿用当前阶段 */
function placeEvent(
  ev: TraceEvent,
  phase: "setup" | "rounds" | "closing",
  currentRound: number,
): Placement {
  const kind = str(ev.kind);
  // turn_start 是这棵树的题头，不进任何环节分组（旧平台把它渲成顶部「提问」横幅）。
  if (kind === "turn_start") return { bucket: "root" };

  const stage = str(asRecord(ev.agentLoopInfo)?.stage);
  if (stage && SETUP_STAGES.has(stage)) return { bucket: "setup" };
  if (stage && CLOSING_STAGES.has(stage)) return { bucket: "closing" };

  if (kind && CLOSING_KINDS.has(kind)) return { bucket: "closing" };
  const runtimeType = str(asRecord(ev.runtimeEvent)?.type);
  if (runtimeType && TERMINAL_RUNTIME_TYPES.has(runtimeType)) return { bucket: "closing" };

  const round = eventRound(ev);
  if (round !== undefined) return { bucket: "round", round };

  if (phase === "setup") return { bucket: "setup" };
  if (phase === "closing") return { bucket: "closing" };
  return { bucket: "round", round: currentRound };
}

/**
 * 单条事件 → span。注册表有登记就用它的分类/标题/输入输出/状态，没有就走兜底：
 * 标题 = kind（agent_loop 带上 stage）+ label，分类 unknown，状态 success。
 */
export function buildEventSpan(
  ev: TraceEvent,
  id: string,
  inputOverride?: string,
  ctx: DecorationContext = {},
): TraceSpan {
  const decoration = lookupDecoration(ev);
  const { startTime, endTime, duration } = eventTiming(ev);

  return {
    id,
    title: decoration?.title?.(ev, ctx) || fallbackTitle(ev),
    type: decoration?.category ?? "unknown",
    startTime,
    endTime,
    duration,
    status: decoration?.status?.(ev, ctx) ?? "success",
    input: inputOverride ?? decoration?.input?.(ev, ctx),
    // 没登记的 kind 也说一句话，而不是端出一个空白面板——登记过的条目必须自己给出
    // In/Out（registryCoverage.test.ts 的不变量盯着这一点），这句只兜未登记的那一档。
    output: decoration ? decoration.output?.(ev, ctx) : UNREGISTERED_OUTPUT,
    tokensCount: eventTokens(ev),
    attributes: eventAttributes(ev),
    // 整条事件原样进 Raw 面板，不截断——认不出的字段也能在这里逐个核对。
    raw: JSON.stringify(ev, null, 2),
  };
}

const UNREGISTERED_OUTPUT =
  "这个 kind 还没在注册表登记：标量字段见 Attributes，整条记录见 Raw——想要语义化的输入输出，去 registry.ts 加一条。";

/** 一条事件的装饰上下文：工具调用索引全树共用，别名册按它自己的 researchSessionId 取 */
function decorationContextOf(
  ev: TraceEvent,
  toolCalls: Map<string, ToolCallRef>,
  options: TraceAdapterOptions,
): DecorationContext {
  const sessionId = str(ev.researchSessionId);
  return {
    toolCalls,
    aliases: sessionId ? options.aliasesBySession?.[sessionId] : undefined,
  };
}

function fallbackTitle(ev: TraceEvent): string {
  const kind = str(ev.kind) ?? "unknown";
  const stage = str(asRecord(ev.agentLoopInfo)?.stage);
  const label = eventLabel(ev);
  return `${kind}${stage ? ` · ${stage}` : ""}${label ? ` · ${label}` : ""}`;
}

/** 父 span：起止取子节点包络，token 取子节点求和，状态取子孙里最重的一档 */
function buildContainer(
  id: string,
  title: string,
  type: TraceSpan["type"],
  children: TraceSpan[],
): TraceSpan {
  const ordered = [...children].sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const envelope = envelopeOf(ordered);
  return {
    id,
    title,
    type,
    startTime: envelope.startTime,
    endTime: envelope.endTime,
    duration: envelope.duration,
    status: rollUpStatus(ordered),
    tokensCount: sumTokens(ordered),
    raw: JSON.stringify({ container: title, spanCount: ordered.length }, null, 2),
    children: ordered,
  };
}

const STATUS_RANK: Record<TraceSpanStatus, number> = { success: 0, pending: 0, warning: 1, error: 2 };

/**
 * 状态上浮：容器取子孙里最重的一档（error > warning > 其余）。子容器构造时已经上浮过，
 * 所以只看直接子节点即可。折叠着也能看出这棵树里有没有护栏拦截、写操作、失败。
 */
function rollUpStatus(spans: TraceSpan[]): TraceSpanStatus {
  let worst: TraceSpanStatus = "success";
  for (const span of spans) {
    if (STATUS_RANK[span.status] > STATUS_RANK[worst]) worst = span.status;
  }
  return worst;
}

function envelopeOf(spans: TraceSpan[]): { startTime: Date; endTime: Date; duration: number } {
  if (spans.length === 0) {
    const zero = new Date(0);
    return { startTime: zero, endTime: zero, duration: 0 };
  }
  const start = Math.min(...spans.map(span => span.startTime.getTime()));
  const end = Math.max(...spans.map(span => span.endTime.getTime()));
  return { startTime: new Date(start), endTime: new Date(end), duration: end - start };
}

function sumTokens(spans: TraceSpan[]): number | undefined {
  const total = spans.reduce((acc, span) => acc + (span.tokensCount ?? 0), 0);
  return total > 0 ? total : undefined;
}

/** 树根属性表只放关联键，不放第一条事件的业务字段（那是它自己 span 的事） */
function pickTurnMeta(ev: TraceEvent | undefined): TraceEvent {
  if (!ev) return {};
  const meta: TraceEvent = {};
  for (const key of ["turn", "runId", "questionId", "agentVersion", "conversationId", "taskId"]) {
    const value = ev[key];
    if (typeof value === "string" || typeof value === "number") meta[key] = value;
  }
  return meta;
}

function summarize(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}
