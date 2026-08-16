/**
 * conventions.ts — 约定层：只认字段名，不认 kind。
 *
 * 平台不该为每种事件写一遍「时长在哪、token 在哪、属于第几轮」。埋点侧只要沿用惯用字段名
 * （ts / elapsedMs / label / turn / round / token 三件套），这里就机械识别出来——新 kind
 * 不改平台也能有时长条、token 徽标和正确的轮次归属，注册表（registry.ts）只负责锦上添花。
 */

import type { TraceSpanAttribute } from "@evilmartians/agent-prism-types";

import type { TraceRecord } from "@/services/aiChatTraceSink";

/**
 * 平台侧看到的一条事件：TraceRecord 的字段全部可选 + 允许未知字段。
 * 历史 NDJSON 缺新字段、未来 NDJSON 带没见过的字段，两头都不能把视图炸掉。
 */
export type TraceEvent = Partial<TraceRecord> & Record<string, unknown>;

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * 骨架字段：已经被 span 的结构字段（时间轴、标题）表达，不必再进属性表。
 * 其余字段一律照进——包括还没人见过的新字段，这正是「新埋点自动可见」的兜底面。
 */
const SKELETON_KEYS = new Set(["ts", "kind", "elapsedMs"]);

/** 属性值的展示上限：正文全量恒在 Raw 面板，属性表只做速览，不重演 120 字截断的老毛病 */
const ATTRIBUTE_VALUE_LIMIT = 2000;

/**
 * 时间轴：ts 是 ISO 字符串。带 elapsedMs 的事件是「完成时打点」，start = ts - elapsedMs；
 * 不带的是瞬时点，start = end = ts（时长 0，时间轴上是一根竖线）。
 */
export function eventTiming(ev: TraceEvent): {
  startTime: Date;
  endTime: Date;
  duration: number;
} {
  const parsed = typeof ev.ts === "string" ? Date.parse(ev.ts) : Number.NaN;
  const end = Number.isFinite(parsed) ? parsed : 0;
  const elapsed = Math.max(0, num(ev.elapsedMs) ?? 0);
  return { startTime: new Date(end - elapsed), endTime: new Date(end), duration: elapsed };
}

/** token 三件套：优先 totalTokens，缺它就把 prompt/completion 补起来 */
export function eventTokens(ev: TraceEvent): number | undefined {
  const total = num(ev.totalTokens);
  if (total !== undefined) return total;
  const prompt = num(ev.promptTokens);
  const completion = num(ev.completionTokens);
  if (prompt === undefined && completion === undefined) return undefined;
  return (prompt ?? 0) + (completion ?? 0);
}

export function eventLabel(ev: TraceEvent): string | undefined {
  return str(ev.label) ?? str(ev.contextLabel);
}

/** 0 起（runtime turnIndex 口径）的轮次字段 */
const TURN_INDEX_KEYS = [
  "transcriptTurnIndex",
  "toolGateTurnIndex",
  "promptBudgetTurnIndex",
  "deliveryTurnIndex",
] as const;

/** 1 起（驱动器 round 口径）的轮次字段 */
const DRIVER_ROUND_KEYS = ["round", "retrievalRound", "actionRound", "planRound"] as const;

/**
 * 轮次归属，统一到 runtime 的 turnIndex 口径（从 0 起）。
 *
 * 驱动器的 round 从 1 起、runtime 的 turnIndex 从 0 起（见 index.html attachResearchRounds
 * 头注释与 agentRunEventAdapter.js adaptDriverEvent）——不减这个一，护栏与压缩会整体错位
 * 一轮，而错位一轮的记账比不记账更害人。凡是名字里叫 round 的按驱动器口径减一，叫
 * turnIndex 的按 runtime 口径直接用。
 */
export function eventRound(ev: TraceEvent): number | undefined {
  const loopRound = num(asRecord(ev.agentLoopInfo)?.round);
  if (loopRound !== undefined) return Math.max(0, loopRound - 1);

  for (const key of TURN_INDEX_KEYS) {
    const value = num(ev[key]);
    if (value !== undefined) return Math.max(0, value);
  }

  const runtimeTurn = num(asRecord(ev.runtimeEvent)?.turnIndex);
  if (runtimeTurn !== undefined) return Math.max(0, runtimeTurn);

  for (const key of DRIVER_ROUND_KEYS) {
    const value = num(ev[key]);
    if (value !== undefined) return Math.max(0, value - 1);
  }

  return undefined;
}

/** 一条事件归哪棵树：评测态按 questionId，日常对话按 turn 序号 */
export function eventTreeKey(ev: TraceEvent): string {
  return str(ev.questionId) ?? `turn-${num(ev.turn) ?? 0}`;
}

/**
 * 标量字段机械转属性表：string / number / boolean 照单全收（骨架字段除外）。
 * 结构化字段（对象/数组）不进属性表——它们在 Raw 面板里带着层次，压成一行反而看不清。
 */
export function eventAttributes(ev: TraceEvent): TraceSpanAttribute[] | undefined {
  const attributes: TraceSpanAttribute[] = [];
  for (const [key, value] of Object.entries(ev)) {
    if (SKELETON_KEYS.has(key)) continue;
    if (typeof value === "boolean") {
      attributes.push({ key, value: { boolValue: value } });
    } else if (typeof value === "number" && Number.isInteger(value)) {
      attributes.push({ key, value: { intValue: String(value) } });
    } else if (typeof value === "number" || typeof value === "string") {
      attributes.push({ key, value: { stringValue: clip(String(value)) } });
    }
  }
  return attributes.length > 0 ? attributes : undefined;
}

function clip(text: string): string {
  return text.length > ATTRIBUTE_VALUE_LIMIT
    ? `${text.slice(0, ATTRIBUTE_VALUE_LIMIT)}…（完整内容见 Raw）`
    : text;
}
