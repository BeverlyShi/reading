/**
 * registry.ts — 注册表层：给认识的 kind 加一层语义外观（分类、标题、输入输出、状态）。
 *
 * 三条规矩：
 *  1. 只有数据和小函数，没有一行 React——渲染是 AgentPrism 的事，这里只产出 span 上的字段。
 *  2. 条目少而准。没登记的 kind 走兜底层（traceRecordsToSpans.ts），照样是轨迹上一个完整
 *     可检查的节点；为了「全覆盖」把 30 种 kind 全抄进来，等于把旧平台逐 kind 手写渲染的
 *     病根搬到新平台。
 *  3. 想给某个 kind 一副更像样的皮，来这里加一行；不加也不会看不见。
 *
 * key 形状：kind 本身，或 `kind:变体`（变体见 eventVariant——agent_loop 的 stage、
 * research_transcript 的 entry.kind、agent_runtime 的 runtimeEvent.type）。
 */

import type { TraceSpanCategory, TraceSpanStatus } from "@evilmartians/agent-prism-types";

import { asRecord, num, str, type TraceEvent } from "./conventions";

export interface SpanDecoration {
  category: TraceSpanCategory;
  title?: (ev: TraceEvent) => string | undefined;
  input?: (ev: TraceEvent) => string | undefined;
  output?: (ev: TraceEvent) => string | undefined;
  status?: (ev: TraceEvent) => TraceSpanStatus | undefined;
}

/** 复合 key 的变体：三个已知的判别字段，取到哪个算哪个（实际不会并存） */
export function eventVariant(ev: TraceEvent): string | undefined {
  return (
    str(asRecord(ev.agentLoopInfo)?.stage) ??
    str(asRecord(ev.transcriptEntry)?.kind) ??
    str(asRecord(ev.runtimeEvent)?.type)
  );
}

export function lookupDecoration(ev: TraceEvent): SpanDecoration | undefined {
  const kind = str(ev.kind);
  if (!kind) return undefined;
  const variant = eventVariant(ev);
  return (variant ? SPAN_REGISTRY[`${kind}:${variant}`] : undefined) ?? SPAN_REGISTRY[kind];
}

function summarize(text: string | undefined, limit = 80): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function withLabel(base: string, ev: TraceEvent): string {
  const label = str(ev.label) ?? str(ev.contextLabel);
  return label ? `${base} · ${label}` : base;
}

export const SPAN_REGISTRY: Record<string, SpanDecoration> = {
  turn_start: {
    category: "agent_invocation",
    title: ev => `提问${str(ev.userMsg) ? ` · ${summarize(str(ev.userMsg), 40)}` : ""}`,
    input: ev => str(ev.userMsg),
  },

  context: {
    category: "event",
    title: ev => withLabel("上下文", ev),
    output: ev => {
      const total = num(ev.ctxTotalChars);
      const count = num(ev.ctxMsgCount) ?? num(ev.ctxTotalCount);
      if (total === undefined && count === undefined) return undefined;
      return `${count ?? "?"} 条消息 · ${total ?? "?"} 字`;
    },
  },

  timing: { category: "span", title: ev => withLabel("耗时", ev) },

  usage: {
    category: "llm_call",
    title: ev => withLabel("token 用量", ev),
    output: ev => {
      const model = str(ev.model);
      const parts = `${num(ev.promptTokens) ?? "?"} + ${num(ev.completionTokens) ?? "?"} = ${num(ev.totalTokens) ?? "?"} token`;
      return model ? `${parts} · ${model}` : parts;
    },
  },

  /**
   * 输入侧（同一次调用的 context 事件）本批不做关联——那需要按 label 配对五件套，
   * 见 index.html attachLlmCalls；先把输出侧完整落到轨迹上。
   */
  llm_output: {
    category: "llm_call",
    title: ev => withLabel("模型输出", ev),
    output: ev => {
      const content = str(ev.llmOutputContent);
      const calls = Array.isArray(ev.llmOutputToolCalls) ? ev.llmOutputToolCalls : [];
      const callSummary = calls
        .map(call => `${str(asRecord(call)?.name) ?? "?"}(${summarize(str(asRecord(call)?.arguments), 60)})`)
        .join("\n");
      return [content, callSummary && `工具调用：\n${callSummary}`].filter(Boolean).join("\n\n") || undefined;
    },
  },

  retrieval: {
    category: "retrieval",
    title: ev => withLabel("检索", ev),
    input: ev => str(ev.query),
    output: ev => {
      const hits = Array.isArray(ev.hits) ? ev.hits : [];
      const first = summarize(str(asRecord(hits[0])?.preview), 120);
      return `命中 ${hits.length} 条${first ? ` · ${first}` : ""}`;
    },
  },

  retrieval_pipeline: {
    category: "retrieval",
    title: () => "检索管线",
    input: ev => str(asRecord(ev.pipelineTrace)?.naturalQuery),
    output: ev => {
      const trace = asRecord(ev.pipelineTrace);
      if (!trace) return undefined;
      const pool = Array.isArray(trace.pool) ? trace.pool.length : 0;
      return `候选 ${pool}/${num(trace.poolTotal) ?? pool} 条 · 精排${trace.rerankApplied ? "生效" : "未生效"}${trace.degraded ? " · 已降级" : ""}`;
    },
  },

  action: {
    category: "tool_execution",
    title: ev => `工具 · ${str(ev.actionTool) ?? "?"}`,
    input: ev => str(ev.actionArgs),
    output: ev => str(ev.actionResultPreview),
  },

  "research_transcript:assistant": {
    category: "llm_call",
    title: ev => `assistant · 第 ${num(asRecord(ev.transcriptEntry)?.turnIndex) ?? "?"} 轮`,
    output: ev => {
      const entry = asRecord(ev.transcriptEntry);
      const calls = Array.isArray(entry?.toolCalls) ? entry.toolCalls : [];
      const names = calls.map(call => str(asRecord(call)?.name) ?? "?").join("、");
      return [str(entry?.text), names && `工具调用：${names}`].filter(Boolean).join("\n\n") || undefined;
    },
  },

  "research_transcript:tool_result": {
    category: "tool_execution",
    title: ev => `工具结果 · 第 ${num(asRecord(ev.transcriptEntry)?.turnIndex) ?? "?"} 轮`,
    output: ev => str(asRecord(ev.transcriptEntry)?.content),
    status: ev => (asRecord(ev.transcriptEntry)?.isError === true ? "error" : undefined),
  },

  /**
   * 护栏只在拦下点什么的时候才落（去重、预算/轮次/页数耗尽、token 封顶、导入封顶，
   * 见 agent/guards.ts），所以恒是 warning——模型原地打转、被掐早了，都从这条看出来。
   */
  "agent_loop:guard": {
    category: "guardrail",
    title: ev => `护栏 · ${str(asRecord(ev.agentLoopInfo)?.kind) ?? "?"}`,
    output: ev => str(asRecord(ev.agentLoopInfo)?.detail),
    status: () => "warning",
  },

  "agent_loop:tool_context_compacted": {
    category: "chain_operation",
    title: () => "工具原文压缩",
    output: ev => {
      const info = asRecord(ev.agentLoopInfo);
      const receipts = Array.isArray(info?.receipts) ? info.receipts.length : 0;
      return `${receipts} 组 → 回执 · ${num(info?.beforeTokens) ?? "?"}→${num(info?.afterTokens) ?? "?"} token`;
    },
  },

  agent_runtime: {
    category: "event",
    title: ev => `运行时 · ${str(asRecord(ev.runtimeEvent)?.type) ?? "?"}`,
  },

  /** 循环里唯一的写操作：做错了必须留痕，所以既登记成工具执行，又恒标 warning */
  "agent_runtime:books_imported": {
    category: "tool_execution",
    title: ev => `导入落地 · ${importedCount(ev)} 本`,
    output: ev => {
      const books = asRecord(ev.runtimeEvent)?.books;
      const titles = Array.isArray(books) ? books.map(book => str(asRecord(book)?.title) ?? "?") : [];
      return `处理 ${num(asRecord(ev.runtimeEvent)?.processed) ?? "?"} 条${titles.length > 0 ? ` · ${titles.join("、")}` : ""}`;
    },
    status: () => "warning",
  },

  "agent_runtime:research_forced_closure": {
    category: "event",
    title: ev => `强制收口 · ${str(asRecord(ev.runtimeEvent)?.reason) ?? "?"}`,
    status: () => "warning",
  },
};

function importedCount(ev: TraceEvent): number {
  const books = asRecord(ev.runtimeEvent)?.books;
  return Array.isArray(books) ? books.length : 0;
}
