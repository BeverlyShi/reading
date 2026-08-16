/**
 * llmCalls.ts — 把「一次模型调用」散落的几条事件聚合成一个 llm_call span。
 *
 * 轨迹上最该看清的一件事是**这次调用到底喂了什么给模型**：system 提示、历史、工具结果、
 * 当前提问，一条不少。埋点侧这几样分在 context（输入侧）、timing / usage（耗时与 token）、
 * llm_output（返回）四类事件里，散着看等于看不见。
 *
 * 两个口径都照搬旧平台（index.html attachFullMessages / attachLlmCalls），只搬口径不搬代码：
 *  1. 输入侧拼接：kind=context 按 contextStreamKey 累积——full 整体替换，incremental 接在
 *     同流上一条的前 contextBaseCount 条之后。
 *  2. 调用配对：context（携带 contextLabel）恒先落盘开一次调用，随后同 label 的
 *     prompt_estimate / timing / usage / llm_output 依次归入，llm_output 到达即封口。
 *
 * 配不上对的照旧走兜底层单独成节点——老数据没有 contextLabel / contextStreamKey、
 * summary 档 trace 没落全文，都是「少一层聚合」，不是「少一个节点」。
 */

import type { TraceSpan } from "@evilmartians/agent-prism-types";

import {
  asRecord,
  eventAttributes,
  eventTiming,
  eventTokens,
  num,
  str,
  type TraceEvent,
} from "./conventions";
import { lookupDecoration, type DecorationContext } from "./registry";

/** 归入调用的成员事件 kind（context 是锚点，不在此列） */
const CALL_PART_KINDS = new Set(["prompt_estimate", "timing", "usage", "llm_output"]);

/** 一次模型调用：锚点（context）+ 按 kind 归位的成员事件 */
export interface LlmCall {
  label: string;
  anchor: TraceEvent;
  parts: Map<string, TraceEvent>;
}

export interface LlmCallGrouping {
  /** 锚点事件 → 这次调用。锚点仍在事件流里，挂树时由它代表整次调用 */
  calls: Map<TraceEvent, LlmCall>;
  /** 已并入某次调用的成员事件（不含锚点）：挂树时跳过，它们的原始 JSON 进合并后的 raw */
  absorbed: Set<TraceEvent>;
}

/**
 * 按 label 配对。同一 label 的多次调用天然不交错（每轮一次），open 表按 label 覆盖即可。
 * 只有真收到成员事件的 context 才算一次调用——孤零零的 context 仍是它自己的节点。
 */
export function groupLlmCalls(events: readonly TraceEvent[]): LlmCallGrouping {
  const open = new Map<string, LlmCall>();
  const calls = new Map<TraceEvent, LlmCall>();
  const absorbed = new Set<TraceEvent>();

  for (const event of events) {
    const kind = str(event.kind);
    if (kind === "context") {
      const label = str(event.contextLabel);
      if (label) open.set(label, { label, anchor: event, parts: new Map() });
      continue;
    }
    if (!kind || !CALL_PART_KINDS.has(kind)) continue;
    const label = str(event.label);
    if (!label) continue;
    const call = open.get(label);
    if (!call || call.parts.has(kind)) continue;
    call.parts.set(kind, event);
    absorbed.add(event);
    calls.set(call.anchor, call);
    if (kind === "llm_output") open.delete(label);
  }

  return { calls, absorbed };
}

/** 拼回的一条消息：字段名沿用 OpenAI 消息体（role / content / tool_calls） */
type ContextMessage = Record<string, unknown>;

/**
 * 输入侧拼接：每条 context 事件对应「这次调用喂给模型的完整消息列表」。
 * 无 contextMode（老数据 / summary 档 trace）→ 不进表，由调用方降级成体积统计。
 */
export function stitchContextMessages(
  events: readonly TraceEvent[],
): Map<TraceEvent, ContextMessage[]> {
  const streamAccum = new Map<string, ContextMessage[]>();
  const stitched = new Map<TraceEvent, ContextMessage[]>();

  events.forEach((event, index) => {
    if (str(event.kind) !== "context") return;
    const mode = str(event.contextMode);
    if (!mode) return;
    // 无 streamKey 的调用点每次都落全量，各自成流（见 sinkContext）。
    const key = str(event.contextStreamKey) ?? `__nokey__${index}`;
    const incoming = messagesOf(event.contextNewMessages);
    if (mode === "full") {
      streamAccum.set(key, incoming);
    } else {
      const base = (streamAccum.get(key) ?? []).slice(0, num(event.contextBaseCount) ?? 0);
      streamAccum.set(key, [...base, ...incoming]);
    }
    stitched.set(event, streamAccum.get(key) ?? []);
  });

  return stitched;
}

function messagesOf(value: unknown): ContextMessage[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => asRecord(item) ?? { content: item });
}

/**
 * 模型输入侧的可读文本。消息多、正文长都不截断——右侧面板本身可滚动，而截断正是旧平台
 * 「看不出模型到底吃了什么」的病根。
 */
export function formatContextInput(
  ev: TraceEvent,
  messages: ContextMessage[] | undefined,
): string | undefined {
  if (messages && messages.length > 0) {
    const header = `共 ${messages.length} 条消息${
      num(ev.contextTotalCount) !== undefined && num(ev.contextTotalCount) !== messages.length
        ? `（本次调用落盘 ${num(ev.contextTotalCount)} 条）`
        : ""
    }`;
    return [header, ...messages.map((message, index) => formatMessage(message, index, messages.length))].join("\n\n");
  }
  return contextVolumeText(ev);
}

function formatMessage(message: ContextMessage, index: number, total: number): string {
  const role = str(message.role) ?? "unknown";
  const content = typeof message.content === "string" ? message.content : "";
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const callText = toolCalls
    .map(call => {
      const record = asRecord(call);
      const fn = asRecord(record?.function);
      const name = str(record?.name) ?? str(fn?.name) ?? "?";
      const args = str(record?.arguments) ?? str(fn?.arguments) ?? "";
      return `${name}(${args})`;
    })
    .join("\n");
  const body = [content || (callText ? "" : "（无正文）"), callText && `工具调用：\n${callText}`]
    .filter(Boolean)
    .join("\n");
  return `── ${index + 1}/${total} · ${role} ──\n${body}`;
}

/**
 * 全文没落盘时的降级：把体积统计摆出来并挑明原因，不留空白面板。
 * 日常对话 trace 默认 summary 档（只有 ctx* 体积字段），这是常态而非异常。
 */
function contextVolumeText(ev: TraceEvent): string | undefined {
  const count = num(ev.ctxMsgCount) ?? num(ev.contextTotalCount);
  const total = num(ev.ctxTotalChars);
  if (count === undefined && total === undefined) return undefined;
  const parts = [
    count !== undefined ? `${count} 条消息` : undefined,
    total !== undefined ? `${total} 字` : undefined,
  ].filter(Boolean);
  const breakdown = [
    num(ev.ctxSystemChars) !== undefined ? `system ${num(ev.ctxSystemChars)} 字` : undefined,
    num(ev.ctxHistoryChars) !== undefined ? `历史 ${num(ev.ctxHistoryChars)} 字` : undefined,
    num(ev.ctxUserChars) !== undefined ? `当前提问 ${num(ev.ctxUserChars)} 字` : undefined,
  ].filter(Boolean);
  return [
    "全文未落盘（summary 档），以下是体积统计：",
    parts.join(" · "),
    breakdown.length > 0 ? breakdown.join(" / ") : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * 一次调用 → 一个 llm_call span：输入是拼好的完整消息列表，输出是模型完整返回，
 * token 与耗时取自同调用的 usage / timing，合并前的各条事件原样进 raw 数组。
 */
export function buildLlmCallSpan(
  call: LlmCall,
  id: string,
  messages: ContextMessage[] | undefined,
  ctx: DecorationContext = {},
): TraceSpan {
  const members = [call.anchor, ...call.parts.values()];
  const usage = call.parts.get("usage");
  const timing = call.parts.get("timing");
  const output = call.parts.get("llm_output");

  const endTime = Math.max(...members.map(member => eventTiming(member).endTime.getTime()));
  const duration =
    num(timing?.elapsedMs) ??
    num(output?.elapsedMs) ??
    Math.max(0, endTime - eventTiming(call.anchor).startTime.getTime());

  const merged: TraceEvent = Object.assign({}, ...members, {
    llmCallLabel: call.label,
    llmCallParts: ["context", ...call.parts.keys()].join(" + "),
  });

  return {
    id,
    title: `模型调用 · ${call.label}`,
    type: "llm_call",
    startTime: new Date(endTime - duration),
    endTime: new Date(endTime),
    duration,
    status: "success",
    input: formatContextInput(call.anchor, messages),
    // 输出侧仍走 llm_output 的注册表条目：合并只是换了个壳，输出口径不该在这里分叉。
    output: output
      ? lookupDecoration(output)?.output?.(output, ctx)
      : "这次调用还没落到 llm_output（超时/报错，或 trace 只落了输入侧与用量）。",
    tokensCount: (usage ? eventTokens(usage) : undefined) ?? (output ? eventTokens(output) : undefined),
    attributes: eventAttributes(merged),
    // 合并前的原始事件逐条留在 Raw 面板：聚合是给人看的，取证还得看原文。
    raw: JSON.stringify(members, null, 2),
  };
}

/** 单独成节点的 context 事件也吃拼接结果——少一层聚合，不少一份输入 */
export function contextInputOf(
  ev: TraceEvent,
  stitched: Map<TraceEvent, ContextMessage[]>,
): string | undefined {
  if (str(ev.kind) !== "context") return undefined;
  return formatContextInput(ev, stitched.get(ev));
}
