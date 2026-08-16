/**
 * registry.ts — 注册表层：给认识的 kind 加一层语义外观（分类、标题、输入输出、状态）。
 *
 * 三条规矩：
 *  1. 只有数据和小函数，没有一行 React——渲染是 AgentPrism 的事，这里只产出 span 上的字段。
 *  2. **凡是底层数据里能找到输入/输出的环节，都要接到 In/Out 面板上**。这一条压过「条目少而
 *     准」：轨迹的价值就是每个环节都能当场看清喂了什么、拿回什么，挑几类重点等于让其余环节
 *     继续只能翻 Raw。两侧都实在没有的（纯计时/纯计数），output 里放一句说明，不留空白面板。
 *  3. 没登记的 kind 仍走兜底层（traceRecordsToSpans.ts），照样是轨迹上一个完整可检查的节点——
 *     全量登记是为了「已知的都接上」，不是把未知挡在门外。
 *
 * key 形状：kind 本身，或 `kind:变体`（变体见 eventVariant——agent_loop 的 stage、
 * research_transcript 的 entry.kind、agent_runtime 的 runtimeEvent.type）。
 *
 * ───────────────────────────── In/Out 对照表（本注册表的活文档）─────────────────────────────
 *
 * 盘点口径：逐条读 src/services/aiChatTraceSink.ts 的 TraceRecord 字段注释、
 * src/services/agentV2/traceAdapter.ts 的 AgentLoopTraceInfo、
 * src/services/agentV2/protocol/runtime.ts 的 AgentRuntimeEvent。改埋点时同步改这张表。
 *
 * ① kind 级（TraceRecord.kind）
 *   kind                     | In                              | Out
 *   -------------------------|---------------------------------|--------------------------------
 *   turn_start               | userMsg（提问全文）              | turnType/会话关联（无输出侧时挑明）
 *   route                    | —                               | crossBook + targetBookId
 *   retrieval                | query + queryLang + crossBook   | hits 完整命中列表（逐条全字段）
 *   retrieval_pipeline       | pipelineTrace.naturalQuery      | 候选谱系（池大小/精排/降级）
 *   final                    | —                               | content（最终答案正文）
 *   exit                     | —                               | reason（退出原因）
 *   gate                     | gateWhere + turnType + 本轮检索过 | 判决（拦/放 + 有效 E 数）
 *   verify                   | verifySegKey（段 key）           | 支撑/部分/无支撑 + action
 *   answer_summary           | —                               | claim 总数/删除/重写/段数
 *   exit_bounce              | —                               | exitBounceOpenQIds（未闭合子问题）
 *   context                  | 拼接后的完整消息列表（llmCalls.ts）| 体积统计（条数/字数）
 *   plan                     | —                               | planQuestions 问题清单（逐条）
 *   action                   | actionTool + actionArgs         | actionResultPreview + 字符数
 *   web_search               | query + provider                | resultCount + 弱命中标记
 *   web_read                 | url                             | contentLength + 是否截断
 *   escalation               | —                               | trigger + escalationQIds
 *   decision                 | —                               | finishReason + toolNames
 *   timing                   | —                               | 无（纯计时：时长在时间轴上）
 *   usage                    | —                               | token 三件套 + model
 *   research_round           | —                               | 轮次计量（有 runtimeEvent 时全量）
 *   evidence_summary         | —                               | reason/轮数/证据数/充分度/token
 *   probe_io                 | probeUserMessage + probeFocus   | probeDecision（归一化后全量）
 *   llm_output               | —（输入侧由同调用的 context 承载）| 正文 + toolCalls 全量
 *   research_transcript      | 见 ② 的两个变体                  | 见 ②
 *   research_tool_gate       | toolGateInfo 里的工具/参数        | toolGateInfo 全量裁决
 *   answer_finalize          | —                               | destination + coverage + 答案全文
 *   prompt_estimate          | —                               | promptEstimate 分区估算
 *   research_prompt_budget   | —                               | promptBudgetInfo 分区（历史数据）
 *   summary_maintenance      | —                               | 维护结论 + 命中/拒收计数
 *   researcher_delivery      | —                               | deliveryInfo 交付长度/截断
 *   agent_loop               | 见 ③                            | 见 ③
 *   agent_runtime            | 见 ④                            | 见 ④
 *
 * ② research_transcript 的两个变体
 *   assistant   | In：本轮起始上下文见同轮模型调用节点 | Out：正文 + 发起的工具调用（含完整参数）
 *   tool_result | In：**配对**同轮 assistant 的那次调用（工具名 + 完整参数 JSON）；
 *               |     配不上时注明「未找到对应调用」  | Out：content + src_N 别名原文就地展开
 *
 * ③ agent_loop 的 8 个 stage（口径对齐旧平台 index.html agentLoopDetailHtml，那里字段语义是对的）
 *   task_scope             | In：scope（模式 + 指名资源）   | Out：grant（硬边界/软偏好/联网/降级）
 *   context_manifest       | In：预算上限 + 候选段数        | Out：included / dropped_budget /
 *                          |                              |      filtered_scope / filtered_untrusted 四档分开
 *   recent_turns_trimmed   | In：读到 N 条                 | Out：保留/砍掉 + 被砍消息 id
 *   guard                  | —                            | Out：拦截类型 + 详情（恒 warning）
 *   tool_context_compacted | In：压缩前 token              | Out：回执逐条 + 压缩后 token
 *   exit_check             | In：答案引用的别名             | Out：零引用/非法别名/对不上原文/全通过
 *   citation_promotion     | —                            | Out：晋升条数 + 被剥离的逐条 issue
 *   final                  | —                            | Out：终局状态 + 轮数 + 累计用量
 *
 * ④ agent_runtime 的 runtimeEvent.type（protocol/runtime.ts）
 *   task_started              | In：冻结任务的关联键（runId/taskId/会话）。**注意**：事件本身
 *                             |     只有这三样，冻结包正文不在 trace 里——提问全文见 turn_start，
 *                             |     范围与上下文见 agent_loop 的 task_scope / context_manifest。
 *   phase_started/completed   | — / phase
 *   research_progress         | — / message
 *   research_loop_started     | — / scopeSummary（事前范围：本轮沙箱里的书）
 *   research_scope_decided    | — / scopeSummary（模型第一轮实际搜了哪几本）
 *   research_turn_started     | — / 轮次序号（纯打点，说明写在 output）
 *   research_agent_phase_started | — / phase + 取证序号 + revision + origin
 *   research_tool_started     | In：tool + summary（query/url） / 说明（结果见 finished）
 *   research_tool_finished    | In：tool / Out：status + summary + hits
 *   research_forced_closure   | — / reason + 轮次 + 未闭合缺口 + 预算快照
 *   books_imported            | — / processed + 落地书目（唯一的写操作，恒 warning）
 *   research_answer_pending   | — / coverage
 *   research_turn_violation   | — / violation + dropped（warning）
 *   answer_stream             | — / chunk（token 级流式片段）
 *   task_completed/partial/cancelled | — / terminalKind
 *   task_blocked              | — / blocked.reasonCode + message（error）
 *   task_failed               | — / failure.code + message（error）
 *   未登记的新 type            | — / runtimeEvent 载荷全量（base 条目兜底，见 agent_runtime）
 *
 * ⑤ In/Out 双缺的事件（output 里放说明，不留空白面板）
 *   timing                          纯计时：一次调用的耗时，值已经画在时间轴上
 *   agent_runtime:research_turn_started  纯序号打点：这一轮开始了，本身不带载荷
 *   agent_runtime:task_started       只有关联键（见 ④ 的注）
 *   research_round（无 runtimeEvent） 纯计数：第几轮，无载荷
 */

import type { TraceSpanCategory, TraceSpanStatus } from "@evilmartians/agent-prism-types";

import { asRecord, num, str, type TraceEvent } from "./conventions";

/** src_N → 库里那条候选证据（server.mjs /api/evidence 供给，会话记录清理后查不到） */
export interface EvidenceAlias {
  snippet?: string;
  sourceFacts?: unknown;
  sourceType?: string;
  citable?: boolean;
}

export type EvidenceAliasMap = Record<string, EvidenceAlias>;

/** 同轮 assistant 记下的一次工具调用：工具结果节点的输入侧就是它 */
export interface ToolCallRef {
  tool: string;
  input: unknown;
}

/**
 * 装饰函数能拿到的树内上下文。两样都是**跨事件**才凑得齐的东西，所以不能塞进单条事件：
 * 工具调用要跟同轮 assistant 配对，别名原文要跨进程去库里捞。缺任何一样都只是少一层展开，
 * 不影响节点本身成立（见各处的降级文案）。
 */
export interface DecorationContext {
  /** toolUseId → 调用；另附 `t<轮次>:<工具名>` 兜底键，见 traceRecordsToSpans.buildToolCallIndex */
  toolCalls?: Map<string, ToolCallRef>;
  aliases?: EvidenceAliasMap;
}

export interface SpanDecoration {
  category: TraceSpanCategory;
  title?: (ev: TraceEvent, ctx: DecorationContext) => string | undefined;
  input?: (ev: TraceEvent, ctx: DecorationContext) => string | undefined;
  output?: (ev: TraceEvent, ctx: DecorationContext) => string | undefined;
  status?: (ev: TraceEvent, ctx: DecorationContext) => TraceSpanStatus | undefined;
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

// ── 小工具：把结构化字段摆成能读的几行，不做任何渲染 ──

/** 两侧都没有可落的数据时的说明文案（规矩 2）：说清楚为什么空，而不是留一个空面板 */
const NO_IO = "瞬时打点，无输入输出；计数与标量字段见 Attributes，整条记录见 Raw。";

function summarize(text: string | undefined, limit = 80): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function withLabel(base: string, ev: TraceEvent): string {
  const label = str(ev.label) ?? str(ev.contextLabel);
  return label ? `${base} · ${label}` : base;
}

/** 键值行：值为空的行整行不出（不摆「—」占位，免得看起来像有值），口径同旧平台 kvHtml */
function kv(rows: Array<[string, unknown]>): string | undefined {
  const body = rows
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${key}：${String(value)}`);
  return body.length > 0 ? body.join("\n") : undefined;
}

function block(...parts: Array<string | undefined>): string | undefined {
  const kept = parts.filter((part): part is string => typeof part === "string" && part.length > 0);
  return kept.length > 0 ? kept.join("\n\n") : undefined;
}

function jsonBlock(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return undefined;
  }
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strList(value: unknown): string[] {
  return arr(value).map(item => (typeof item === "string" ? item : JSON.stringify(item)));
}

function loopInfo(ev: TraceEvent): Record<string, unknown> {
  return asRecord(ev.agentLoopInfo) ?? {};
}

function runtime(ev: TraceEvent): Record<string, unknown> {
  return asRecord(ev.runtimeEvent) ?? {};
}

function entryOf(ev: TraceEvent): Record<string, unknown> {
  return asRecord(ev.transcriptEntry) ?? {};
}

// ── src_N 别名展开 ──

const ALIAS_PATTERN = /src_\d+/g;

/** 别名的出处：book 候选是书/章/定位，web 候选是站点/URL，都取不到就退回 sourceType */
function sourceFactsText(alias: EvidenceAlias): string | undefined {
  const facts = asRecord(alias.sourceFacts);
  if (!facts) return str(alias.sourceType);
  const parts = [
    str(facts.bookTitle) ?? str(facts.title),
    str(facts.chapterTitle),
    str(facts.locator) ?? str(facts.bookRef),
    str(facts.domain) ?? str(facts.url),
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join(" · ") : str(alias.sourceType);
}

/**
 * 工具结果里的 `src_N` 就地展开成「src_N：摘录（出处）」。
 *
 * 不展开时这串别名等于什么都没说——模型后面引用的就是它们，而「引的那段到底写了什么」
 * 只能靠别名去库里对。映射整体拿不到（会话记录 24 小时后清理、库不可达）时挑明原因，
 * 保持原文不动，不给人留一串悬空编号。
 */
export function expandAliases(
  text: string | undefined,
  aliases: EvidenceAliasMap | undefined,
): string | undefined {
  if (!text) return undefined;
  const found = [...new Set(text.match(ALIAS_PATTERN) ?? [])];
  if (found.length === 0) return text;
  const resolved = found.filter(alias => aliases?.[alias] !== undefined);
  if (resolved.length === 0) {
    return `${text}\n\n证据别名：${found.join("、")}\n别名原文不可用（会话记录已清理，或库里查不到这一会话）。`;
  }
  const rows = found.map(alias => {
    const hit = aliases?.[alias];
    if (!hit) return `${alias}：（库里没有这条别名的记录）`;
    const from = sourceFactsText(hit);
    return `${alias}：${hit.snippet ?? "（无摘录）"}${from ? `（${from}）` : ""}`;
  });
  return `${text}\n\n证据别名原文：\n${rows.join("\n")}`;
}

/**
 * 工具结果 → 发起它的那次调用。
 *
 * 先按 toolUseId 直配；配不上再按「轮次 + 工具名」兜一次——现管线里 tool_result 的
 * toolUseId 是 `agent_<轮>_<工具名>`，而 assistant 那侧记的是 `agent_<轮>_<序号>`
 * （见 agentRunEventAdapter.ts），两串天生对不上，只按 id 配等于恒配不上。
 */
function toolCallOf(entry: Record<string, unknown>, ctx: DecorationContext): ToolCallRef | undefined {
  const useId = str(entry.toolUseId);
  const direct = useId ? ctx.toolCalls?.get(useId) : undefined;
  if (direct) return direct;
  const turnIndex = num(entry.turnIndex);
  const tool = useId?.replace(/^agent_\d+_/, "");
  if (turnIndex === undefined || !tool) return undefined;
  return ctx.toolCalls?.get(`t${turnIndex}:${tool}`);
}

// ── 检索命中 ──

/** 一条命中的完整交代：分数、名次、来源路、预览全文——旧平台只给「命中数 + 首条」，那不够查 */
function hitText(hit: Record<string, unknown>, index: number): string {
  const head = kv([
    ["chunk", str(hit.chunkId)],
    ["书", str(hit.bookId)],
    ["语言", str(hit.bookLang)],
    ["分数", num(hit.score)],
    ["精排", num(hit.rerank)],
    ["RRF", num(hit.rrfScore)],
    ["向量名次", num(hit.vectorRank)],
    ["BM25 名次", num(hit.bm25Rank)],
    ["BM25 分", num(hit.bm25Score)],
    ["融合名次", num(hit.fusedRank)],
    ["命中来源", strList(hit.matchedBy).join("、")],
    ["短文档直读", hit.directRead === true ? "是" : undefined],
    ["lexical query", str(hit.lexicalQuery)],
    ["派生规则", strList(hit.rulesApplied).join("、")],
    ["降级", str(hit.lexicalFallback)],
  ]);
  return [
    `── 第 ${index + 1} 条 ──`,
    head,
    str(hit.preview),
    str(hit.contextPreview) ? `上下文注释：${str(hit.contextPreview)}` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

// ── Manifest 三档 ──

const MANIFEST_STATUS_LABEL: Record<string, string> = {
  included: "进了 prompt",
  dropped_budget: "相关，但这一轮装不下（预算砍的）",
  filtered_scope: "按本轮范围判定不相关（scope 未命中 / 环境已切换）",
  filtered_untrusted: "没通过可信度校验（问题在摘要写入侧，与范围无关）",
};

const MANIFEST_STATUS_ORDER = ["included", "dropped_budget", "filtered_scope", "filtered_untrusted"];

function provenanceText(provenance: unknown): string | undefined {
  const record = asRecord(provenance);
  if (!record) return typeof provenance === "string" ? provenance : undefined;
  const ids = strList(record.ids);
  return `${str(record.kind) ?? "?"}${ids.length > 0 ? `（${ids.join("、")}）` : ""}`;
}

function manifestGroup(status: string, entries: Array<Record<string, unknown>>): string {
  const tokens = entries.reduce((acc, entry) => acc + (num(entry.tokens) ?? 0), 0);
  const rows = entries.map(entry =>
    [
      `  · ${str(entry.id) ?? "?"}`,
      `provider=${str(entry.provider) ?? "?"}`,
      `p${num(entry.priority) ?? "?"}`,
      `${num(entry.tokens) ?? "?"} token`,
      provenanceText(entry.provenance) ? `出处=${provenanceText(entry.provenance)}` : undefined,
      str(entry.reason) ? `原因=${str(entry.reason)}` : undefined,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return [
    `【${MANIFEST_STATUS_LABEL[status] ?? status}】${entries.length} 段 · ${tokens} token`,
    ...rows,
  ].join("\n");
}

export const SPAN_REGISTRY: Record<string, SpanDecoration> = {
  // ── 题头与路由 ──

  turn_start: {
    category: "agent_invocation",
    title: ev => `提问${str(ev.userMsg) ? ` · ${summarize(str(ev.userMsg), 40)}` : ""}`,
    input: ev => str(ev.userMsg) ?? "（这条记录没落提问正文）",
    output: ev =>
      kv([
        ["本轮类型", ev.turnType === "first" ? "首轮" : ev.turnType === "followup" ? "追问" : undefined],
        ["会话", str(ev.conversationId)],
        ["任务", str(ev.taskId)],
      ]) ?? "提问打点，输出在后面各环节的节点上。",
  },

  route: {
    category: "chain_operation",
    title: () => "路由",
    output: ev =>
      kv([
        ["范围", ev.crossBook === true ? "跨书" : ev.crossBook === false ? "单书" : undefined],
        ["目标书", str(ev.targetBookId)],
      ]) ?? NO_IO,
  },

  // ── 上下文与模型调用 ──

  context: {
    category: "event",
    title: ev => withLabel("上下文", ev),
    output: ev => {
      const total = num(ev.ctxTotalChars);
      const count = num(ev.ctxMsgCount) ?? num(ev.contextTotalCount);
      if (total === undefined && count === undefined) {
        return "只有输入侧（喂给模型的消息列表在左边），本条不记输出。";
      }
      return `${count ?? "?"} 条消息 · ${total ?? "?"} 字`;
    },
  },

  timing: {
    category: "span",
    title: ev => withLabel("耗时", ev),
    output: ev => `纯计时打点：${num(ev.elapsedMs) ?? "?"} ms（时长已画在时间轴上），无输入输出。`,
  },

  usage: {
    category: "llm_call",
    title: ev => withLabel("token 用量", ev),
    output: ev => {
      const model = str(ev.model);
      const parts = `${num(ev.promptTokens) ?? "?"} + ${num(ev.completionTokens) ?? "?"} = ${num(ev.totalTokens) ?? "?"} token`;
      return model ? `${parts} · ${model}` : parts;
    },
  },

  prompt_estimate: {
    category: "llm_call",
    title: ev => withLabel("prompt 估算", ev),
    output: ev =>
      jsonBlock(ev.promptEstimate) ?? "调用前的 prompt 总量估算（本条没落具体分区）。",
  },

  research_prompt_budget: {
    category: "llm_call",
    title: ev => withLabel("prompt 分区", ev),
    output: ev =>
      jsonBlock(ev.promptBudgetInfo) ?? "研究环单轮 prompt 的分区估算（历史埋点，本条无分区数据）。",
  },

  /**
   * 输入侧（同一次调用的 context 事件）在配得上对时由 llmCalls.ts 合并进同一个节点；
   * 配不上对的老数据里，这条只剩输出侧。
   */
  llm_output: {
    category: "llm_call",
    title: ev => withLabel("模型输出", ev),
    output: ev => {
      const content = str(ev.llmOutputContent);
      const calls = arr(ev.llmOutputToolCalls);
      const callSummary = calls
        .map(call => {
          const record = asRecord(call);
          return `${str(record?.name) ?? "?"}(${str(record?.arguments) ?? ""})`;
        })
        .join("\n");
      return (
        block(
          content,
          callSummary ? `工具调用：\n${callSummary}` : undefined,
          kv([["finishReason", str(ev.finishReason)]]),
        ) ?? "模型这次没返回正文，也没发起工具调用。"
      );
    },
  },

  decision: {
    category: "chain_operation",
    title: () => "模型决策",
    output: ev =>
      kv([
        ["finishReason", str(ev.finishReason)],
        ["工具", strList(ev.toolNames).join("、")],
      ]) ?? NO_IO,
  },

  // ── 检索 ──

  retrieval: {
    category: "retrieval",
    title: ev => withLabel("检索", ev),
    input: ev =>
      kv([
        ["query", str(ev.query)],
        ["查询语言", str(ev.queryLang)],
        ["范围", ev.crossBook === true ? "跨书" : ev.crossBook === false ? "单书" : undefined],
        ["轮次", num(ev.retrievalRound)],
      ]) ?? "（这条记录没落 query）",
    output: ev => {
      const hits = arr(ev.hits).map(hit => asRecord(hit) ?? {});
      const head = kv([
        ["命中", `${hits.length} 条`],
        ["精排降级", ev.rerankDegraded === true ? "是" : undefined],
        ["低分过滤", num(ev.filteredLowCount)],
      ]);
      if (hits.length === 0) return block(head, "一条都没命中。");
      return block(head, hits.map(hitText).join("\n\n"));
    },
  },

  retrieval_pipeline: {
    category: "retrieval",
    title: () => "检索管线",
    input: ev => {
      const trace = asRecord(ev.pipelineTrace);
      return (
        kv([
          ["自然语言 query", str(trace?.naturalQuery)],
          ["lexical query", str(trace?.lexicalQuery)],
          ["书", str(trace?.bookId)],
        ]) ?? "（这条记录没落 query 变换）"
      );
    },
    output: ev => {
      const trace = asRecord(ev.pipelineTrace);
      if (!trace) return "管线打点为空。";
      const pool = arr(trace.pool);
      return block(
        kv([
          ["候选", `${pool.length}/${num(trace.poolTotal) ?? pool.length} 条`],
          ["精排", trace.rerankApplied ? "生效" : "未生效"],
          ["降级", trace.degraded ? "是" : undefined],
        ]),
        jsonBlock(pool.length > 0 ? pool : undefined),
      );
    },
  },

  action: {
    category: "tool_execution",
    title: ev => `工具 · ${str(ev.actionTool) ?? "?"}`,
    input: ev =>
      kv([
        ["工具", str(ev.actionTool)],
        ["参数", str(ev.actionArgs)],
        ["轮次", num(ev.actionRound)],
      ]) ?? "（这条记录没落工具参数）",
    output: ev =>
      block(kv([["结果长度", num(ev.actionResultChars) ? `${num(ev.actionResultChars)} 字` : undefined]]), str(ev.actionResultPreview)) ??
      "工具没有返回内容。",
  },

  web_search: {
    category: "tool_execution",
    title: ev => `联网搜索 · ${str(ev.provider) ?? "?"}`,
    input: ev =>
      kv([
        ["query", str(ev.query)],
        ["服务商", str(ev.provider)],
        ["轮次", num(ev.round)],
      ]) ?? "（这条记录没落 query）",
    output: ev =>
      kv([
        ["结果数", num(ev.resultCount)],
        ["弱命中", ev.isWeakHit === true ? "是" : undefined],
      ]) ?? "没有返回结果。",
    status: ev => (ev.isWeakHit === true ? "warning" : undefined),
  },

  web_read: {
    category: "tool_execution",
    title: () => "网页读取",
    input: ev => kv([["url", str(ev.url)], ["轮次", num(ev.round)]]) ?? "（这条记录没落 url）",
    output: ev =>
      kv([
        ["正文长度", num(ev.contentLength) !== undefined ? `${num(ev.contentLength)} 字` : undefined],
        ["截断", ev.truncated === true ? "是（后半段没进上下文）" : "否"],
      ]) ?? "没读到内容。",
    status: ev => (ev.truncated === true ? "warning" : undefined),
  },

  escalation: {
    category: "chain_operation",
    title: ev => `升级链 · ${str(ev.escalationTrigger) ?? "?"}`,
    output: ev =>
      kv([
        ["触发", str(ev.escalationTrigger)],
        ["相关子问题", strList(ev.escalationQIds).join("、")],
        ["轮次", num(ev.round)],
      ]) ?? NO_IO,
    status: () => "warning",
  },

  // ── 拆解 / 守门 / 校验 ──

  plan: {
    category: "chain_operation",
    title: ev => `拆解清单${num(ev.planRound) !== undefined ? ` · 第 ${num(ev.planRound)} 轮` : ""}`,
    output: ev => {
      const questions = arr(ev.planQuestions).map(item => asRecord(item) ?? {});
      if (questions.length === 0) return "这一轮没有拆出子问题。";
      return questions
        .map(
          question =>
            `${str(question.id) ?? "?"} · ${str(question.status) ?? "?"}｜${str(question.text) ?? ""}` +
            (str(question.missing) ? `｜缺：${str(question.missing)}` : ""),
        )
        .join("\n");
    },
  },

  gate: {
    category: "guardrail",
    title: ev => `守门 · ${str(ev.gateWhere) ?? "?"}`,
    input: ev =>
      kv([
        ["位置", ev.gateWhere === "direct" ? "直接作答" : ev.gateWhere === "answer" ? "作答环" : str(ev.gateWhere)],
        ["本轮类型", ev.turnType === "first" ? "首轮" : ev.turnType === "followup" ? "追问" : undefined],
        ["本轮检索过", ev.gateSearchedThisTurn === true ? "是" : ev.gateSearchedThisTurn === false ? "否" : undefined],
      ]) ?? "（这条记录没落守门位置）",
    output: ev =>
      kv([
        ["判决", ev.gateIntercepted === true ? "拦截" : ev.gateIntercepted === false ? "放行" : undefined],
        ["若开启会拦", ev.gateWouldIntercept === true ? "是" : ev.gateWouldIntercept === false ? "否" : undefined],
        ["有效证据数", num(ev.gateValidECount)],
      ]) ?? "没有判决字段。",
    status: ev => (ev.gateIntercepted === true ? "warning" : undefined),
  },

  verify: {
    category: "guardrail",
    title: ev => `段校验 · ${str(ev.verifySegKey) ?? "?"}`,
    input: ev =>
      kv([
        ["段 key", str(ev.verifySegKey)],
        ["本轮类型", ev.turnType === "first" ? "首轮" : ev.turnType === "followup" ? "追问" : undefined],
      ]) ?? "（这条记录没落段 key）",
    output: ev =>
      kv([
        ["支撑", num(ev.verifySupported)],
        ["部分支撑", num(ev.verifyPartial)],
        ["无支撑", num(ev.verifyUnsupported)],
        ["动作", str(ev.verifyAction)],
      ]) ?? "没有校验结论。",
    status: ev => (ev.verifyAction === "pass" || ev.verifyAction === undefined ? undefined : "warning"),
  },

  answer_summary: {
    category: "chain_operation",
    title: () => "作答汇总",
    output: ev =>
      kv([
        ["claim 总数", num(ev.answerTotalClaims)],
        ["被删除", num(ev.answerDeletedClaims)],
        ["重写的段", num(ev.answerRewrittenSegs)],
        ["总段数", num(ev.answerSegmentCount)],
      ]) ?? NO_IO,
  },

  exit_bounce: {
    category: "guardrail",
    title: () => "退出闸门打回",
    output: ev => {
      const ids = strList(ev.exitBounceOpenQIds);
      return ids.length > 0 ? `未闭合的子问题：${ids.join("、")}` : "被打回，但没记未闭合的子问题。";
    },
    status: () => "warning",
  },

  evidence_summary: {
    category: "chain_operation",
    title: () => "证据汇总",
    output: ev =>
      kv([
        ["退出原因", str(ev.reason)],
        ["轮数", num(ev.round)],
        ["证据数", num(ev.evidenceCount)],
        ["充分度", str(ev.sufficiencyLevel)],
        ["累计 token", num(ev.totalTokens)],
      ]) ?? NO_IO,
  },

  research_round: {
    category: "chain_operation",
    title: ev => `研究轮计量 · 第 ${num(ev.round) ?? "?"} 轮`,
    output: ev =>
      jsonBlock(ev.runtimeEvent) ??
      `纯计数打点：第 ${num(ev.round) ?? "?"} 轮，本条不带载荷。`,
  },

  // ── 探测环 / 交付 / 收尾 ──

  probe_io: {
    category: "llm_call",
    title: () => "探测环",
    input: ev =>
      block(
        str(ev.probeUserMessage) ? `本轮用户消息：\n${str(ev.probeUserMessage)}` : undefined,
        jsonBlock(ev.probeFocus) ? `冻结的焦点：\n${jsonBlock(ev.probeFocus)}` : undefined,
      ) ?? "（这条记录没落探测输入）",
    output: ev => jsonBlock(ev.probeDecision) ?? "探测没产出决策。",
  },

  final: {
    category: "chain_operation",
    title: () => "最终答案",
    output: ev => str(ev.content) ?? "答案正文没落盘（非全文模式）。",
  },

  exit: {
    category: "chain_operation",
    title: () => "循环退出",
    output: ev => str(ev.reason) ?? "没记退出原因。",
  },

  answer_finalize: {
    category: "chain_operation",
    title: ev => `作答终局 · ${str(asRecord(ev.answerFinalizeInfo)?.destination) ?? "?"}`,
    output: ev => {
      const info = asRecord(ev.answerFinalizeInfo) ?? {};
      return (
        block(
          kv([
            ["归宿", str(info.destination)],
            ["覆盖度", str(info.coverage)],
          ]),
          str(info.answerBody),
        ) ?? "没有终局信息。"
      );
    },
  },

  summary_maintenance: {
    category: "chain_operation",
    title: ev => `摘要维护 · ${str(asRecord(ev.summaryMaintenanceInfo)?.result) ?? "?"}`,
    output: ev => {
      const info = asRecord(ev.summaryMaintenanceInfo) ?? {};
      return (
        block(
          kv([
            ["结论", str(info.result)],
            ["批数", num(info.batches)],
            ["外形拒收", num(info.rejectedByShape)],
            ["模型自产 scope 丢弃", num(info.rejectedScopes)],
            ["ref 拒收", num(info.rejectedByRef)],
            ["上限挤出", num(info.droppedByLimit)],
            ["裁剪后 state", num(info.stateTokens) !== undefined ? `${num(info.stateTokens)} token` : undefined],
          ]),
          jsonBlock(info.fieldCounts) ? `各字段命中：\n${jsonBlock(info.fieldCounts)}` : undefined,
        ) ?? "没有维护结果。"
      );
    },
  },

  researcher_delivery: {
    category: "tool_execution",
    title: () => "交付层长度",
    output: ev => jsonBlock(ev.deliveryInfo) ?? "没有交付层打点内容。",
  },

  research_tool_gate: {
    category: "guardrail",
    title: ev => `工具闸门 · ${str(asRecord(ev.toolGateInfo)?.tool) ?? "?"}`,
    input: ev => {
      const info = asRecord(ev.toolGateInfo) ?? {};
      return (
        kv([
          ["工具", str(info.tool)],
          ["参数", jsonBlock(info.args ?? info.input)],
          ["轮次", num(ev.toolGateTurnIndex)],
        ]) ?? "（这条记录没落被闸的调用）"
      );
    },
    output: ev => jsonBlock(ev.toolGateInfo) ?? "没有裁决内容。",
  },

  // ── 轮记录（research_transcript）──

  "research_transcript:assistant": {
    category: "llm_call",
    title: ev => `assistant · 第 ${num(entryOf(ev).turnIndex) ?? "?"} 轮`,
    input: () => "本轮喂给模型的上下文见同轮的「模型调用」节点（context 事件）。",
    output: ev => {
      const entry = entryOf(ev);
      const calls = arr(entry.toolCalls).map(call => asRecord(call) ?? {});
      const callText = calls
        .map(call => {
          const tool = str(call.tool) ?? str(call.name) ?? "?";
          const args = jsonBlock(call.input) ?? str(call.arguments) ?? "";
          return `${tool}(${args})`;
        })
        .join("\n");
      return (
        block(str(entry.text), callText ? `工具调用：\n${callText}` : undefined) ??
        "这一轮既没正文也没发起工具调用。"
      );
    },
  },

  "research_transcript:tool_result": {
    category: "tool_execution",
    title: ev => `工具结果 · 第 ${num(entryOf(ev).turnIndex) ?? "?"} 轮`,
    input: (ev, ctx) => {
      const entry = entryOf(ev);
      const call = toolCallOf(entry, ctx);
      if (!call) {
        return `未找到对应调用（toolUseId=${str(entry.toolUseId) ?? "?"}）——同轮 assistant 记录缺失或没落进这份 trace。`;
      }
      return `${call.tool}\n${jsonBlock(call.input) ?? "（无参数）"}`;
    },
    output: (ev, ctx) => {
      const entry = entryOf(ev);
      return (
        block(
          expandAliases(str(entry.content), ctx.aliases),
          kv([
            ["errorCode", str(entry.errorCode)],
            ["原始结果引用", str(entry.rawResultRef) ?? str(ev.transcriptRawResultRef)],
          ]),
        ) ?? "工具没有返回内容。"
      );
    },
    status: ev => (entryOf(ev).isError === true ? "error" : undefined),
  },

  // ── agent 循环的 8 个 stage ──

  "agent_loop:task_scope": {
    category: "chain_operation",
    title: ev => `范围解析 · ${str(asRecord(loopInfo(ev).scope)?.mode) ?? "?"}`,
    input: ev => {
      const scope = asRecord(loopInfo(ev).scope) ?? {};
      const named = [...strList(scope.topicIds), ...strList(scope.bookIds)];
      return (
        kv([
          ["解析模式", str(scope.mode)],
          ["指名资源", named.length > 0 ? named.join("、") : "无（问题里没有范围指代）"],
        ]) ?? "（没有 scope 字段）"
      );
    },
    output: ev => {
      const info = loopInfo(ev);
      const grant = asRecord(info.grant) ?? {};
      const allowed = strList(grant.allowedBookIds);
      const preferred = strList(grant.preferredBookIds);
      return (
        block(
          kv([
            ["可搜范围（硬边界）", `${allowed.length} 本书 · ${grant.webAllowed ? "允许联网" : "不联网"}`],
            [
              "建议优先搜（软偏好）",
              preferred.length > 0 ? `${preferred.length} 本（仅 prompt 建议，模型可以不听）` : "无",
            ],
            ["是否降级", info.degraded === true ? "是——朝范围偏大倒" : undefined],
            ["验真丢弃的 id", strList(info.rejectedIds).join("、")],
            ["解析依据", str(info.reason)],
          ]),
          allowed.length > 0
            ? `可搜的书 id：\n${allowed.join("\n")}`
            : "⚠ 没有可检索的书——本轮 search_book 不可用",
        ) ?? "没有授权字段。"
      );
    },
    status: ev => (loopInfo(ev).degraded === true ? "warning" : undefined),
  },

  /**
   * 三档排除分开列（dropped_budget / filtered_scope / filtered_untrusted）：
   * 「相关但装不下」「按范围不相关」「信不过」的处置完全不同，混成一个「排除 N 段」
   * 会把排查失忆问题的人引到错误的地方（口径见 protocol/contextCompiler.ts SectionStatus）。
   */
  "agent_loop:context_manifest": {
    category: "chain_operation",
    title: () => "起始上下文记账单",
    input: ev => {
      const manifest = asRecord(loopInfo(ev).manifest) ?? {};
      const budget = asRecord(manifest.budget) ?? {};
      const entries = arr(manifest.entries);
      return (
        kv([
          [
            "预算",
            num(budget.limit) ? `上限 ${num(budget.limit)} token` : "本轮不设全局上限",
          ],
          ["候选片段", `${entries.length} 段`],
          ["会话", str(manifest.conversationId)],
        ]) ?? "（没有 manifest 字段）"
      );
    },
    output: ev => {
      const manifest = asRecord(loopInfo(ev).manifest) ?? {};
      const budget = asRecord(manifest.budget) ?? {};
      const entries = arr(manifest.entries).map(entry => asRecord(entry) ?? {});
      if (entries.length === 0) return "记账单是空的——这一轮一个片段都没进 prompt。";
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const entry of entries) {
        const status = str(entry.status) ?? "unknown";
        const bucket = grouped.get(status);
        if (bucket) bucket.push(entry);
        else grouped.set(status, [entry]);
      }
      const ordered = [
        ...MANIFEST_STATUS_ORDER.filter(status => grouped.has(status)),
        ...[...grouped.keys()].filter(status => !MANIFEST_STATUS_ORDER.includes(status)),
      ];
      const byProvider = new Map<string, number>();
      for (const entry of entries.filter(entry => entry.status === "included")) {
        const provider = str(entry.provider) ?? "?";
        byProvider.set(provider, (byProvider.get(provider) ?? 0) + (num(entry.tokens) ?? 0));
      }
      return block(
        kv([
          ["用量", `${num(budget.used) ?? "?"} token`],
          ["进 prompt 的分布", [...byProvider].map(([provider, tokens]) => `${provider} ${tokens}`).join(" · ")],
        ]),
        ordered.map(status => manifestGroup(status, grouped.get(status) ?? [])).join("\n\n"),
        "只覆盖任务起始的那一次编译；循环内工具轮次的增减看「工具原文压缩」，两份拼起来才是全貌。",
      );
    },
    status: ev => {
      const entries = arr(asRecord(loopInfo(ev).manifest)?.entries).map(entry => asRecord(entry) ?? {});
      if (entries.some(entry => entry.status === "filtered_untrusted")) return "error";
      return entries.some(entry => entry.status !== "included") ? "warning" : undefined;
    },
  },

  "agent_loop:recent_turns_trimmed": {
    category: "chain_operation",
    title: () => "近期原文窗口裁剪",
    input: ev => `读到 ${num(loopInfo(ev).loaded) ?? "?"} 条近期消息`,
    output: ev => {
      const info = loopInfo(ev);
      return (
        kv([
          ["保留", `${num(info.kept) ?? "?"} 条`],
          ["砍掉", `${num(info.dropped) ?? 0} 条`],
          ["被砍的消息 id", strList(info.droppedMessageIds).join("、")],
        ]) ?? "没有裁剪结果。"
      );
    },
    status: ev => ((num(loopInfo(ev).dropped) ?? 0) > 0 ? "warning" : undefined),
  },

  /**
   * 护栏只在拦下点什么的时候才落（去重、预算/轮次/页数耗尽、token 封顶、导入封顶，
   * 见 agent/guards.ts），所以恒是 warning——模型原地打转、被掐早了，都从这条看出来。
   */
  "agent_loop:guard": {
    category: "guardrail",
    title: ev => `护栏 · ${str(loopInfo(ev).kind) ?? "?"}`,
    output: ev =>
      kv([
        ["类型", str(loopInfo(ev).kind)],
        ["轮次", num(loopInfo(ev).round) !== undefined ? `第 ${num(loopInfo(ev).round)} 轮（驱动器口径，从 1 起）` : undefined],
        ["详情", str(loopInfo(ev).detail)],
      ]) ?? "护栏拦下了，但没记详情。",
    status: () => "warning",
  },

  "agent_loop:tool_context_compacted": {
    category: "chain_operation",
    title: () => "工具原文压缩",
    input: ev =>
      kv([
        ["压缩前", num(loopInfo(ev).beforeTokens) !== undefined ? `${num(loopInfo(ev).beforeTokens)} token` : undefined],
        ["轮次", num(loopInfo(ev).round) !== undefined ? `第 ${num(loopInfo(ev).round)} 轮（驱动器口径，从 1 起）` : undefined],
      ]) ?? "（没有压缩前的体积）",
    output: ev => {
      const info = loopInfo(ev);
      const receipts = arr(info.receipts).map(receipt => asRecord(receipt) ?? {});
      const before = num(info.beforeTokens) ?? 0;
      const after = num(info.afterTokens) ?? 0;
      const saved = before - after;
      const rows = receipts.map(receipt =>
        [
          `  · ${str(receipt.toolName) ?? "?"}`,
          `别名=${strList(receipt.evidenceAliases).join("、") || "—"}`,
          str(receipt.resultSummary),
          receipt.rehydratable === false ? "⚠ 捞不回" : "可捞回",
        ]
          .filter(Boolean)
          .join(" · "),
      );
      return block(
        kv([
          ["压掉的组数", `${receipts.length} 组`],
          ["体积", `${before} → ${after} token，省下 ${saved}${before > 0 ? `（${Math.round((saved / before) * 100)}%）` : ""}`],
        ]),
        rows.length > 0 ? rows.join("\n") : undefined,
        "原文留在 Tool Trace 缓存，模型可用 read_evidence 捞回。",
      );
    },
  },

  "agent_loop:exit_check": {
    category: "guardrail",
    title: () => "出口引用校验",
    input: ev => {
      const cited = strList(loopInfo(ev).citedAliases);
      return `答案引用的别名：${cited.length > 0 ? cited.join("、") : "无"}`;
    },
    output: ev => {
      const info = loopInfo(ev);
      const invalid = strList(info.invalidIds);
      const mismatched = strList(info.mismatchedAliases);
      const clean = info.zeroCitation !== true && invalid.length === 0 && mismatched.length === 0;
      return (
        kv([
          ["零引用", info.zeroCitation === true ? "是——模型压根没写 [[cite:src_N]]" : undefined],
          ["非法别名", invalid.length > 0 ? `${invalid.join("、")}（编了不存在的证据号）` : undefined],
          ["对不上原文", mismatched.length > 0 ? `${mismatched.join("、")}（逐字校验没过）` : undefined],
          ["结论", clean ? "全部通过（软校验，不拦交付）" : undefined],
        ]) ?? "没有校验结论。"
      );
    },
    status: ev => {
      const info = loopInfo(ev);
      const bad =
        info.zeroCitation === true ||
        strList(info.invalidIds).length > 0 ||
        strList(info.mismatchedAliases).length > 0;
      return bad ? "warning" : undefined;
    },
  },

  "agent_loop:citation_promotion": {
    category: "chain_operation",
    title: ev => `引用晋升 · ${num(loopInfo(ev).promoted) ?? "?"} 条`,
    output: ev => {
      const info = loopInfo(ev);
      const issues = arr(info.issues).map(issue => asRecord(issue) ?? {});
      return block(
        kv([
          ["晋升", `${num(info.promoted) ?? 0} 条`],
          ["被剥离", issues.length > 0 ? `${issues.length} 条` : undefined],
        ]),
        issues.length > 0
          ? issues
              .map(issue => `  · ${str(issue.alias) ?? "?"}（${str(issue.code) ?? "?"}）：${str(issue.message) ?? ""}`)
              .join("\n")
          : undefined,
        "「答案没有角标」两种成因：模型压根没写（看出口校验的零引用），或写了但在这里被剥掉。",
      );
    },
    status: ev => (arr(loopInfo(ev).issues).length > 0 ? "warning" : undefined),
  },

  "agent_loop:final": {
    category: "agent_invocation",
    title: ev => `循环终局 · ${str(loopInfo(ev).status) ?? "?"}`,
    output: ev => {
      const info = loopInfo(ev);
      const usage = asRecord(info.usageTotal) ?? {};
      return (
        kv([
          ["结果", str(info.status)],
          ["轮数", num(info.rounds) !== undefined ? `${num(info.rounds)} 轮` : undefined],
          [
            "累计用量",
            `${num(usage.totalTokens) ?? "?"} token（prompt ${num(usage.promptTokens) ?? "?"} / completion ${num(usage.completionTokens) ?? "?"}）`,
          ],
          ["说明", str(info.message)],
        ]) ?? "没有终局信息。"
      );
    },
    status: ev => (loopInfo(ev).status === "error" ? "error" : undefined),
  },

  // ── runtime 事件 ──

  /** 兜底条目：没单独登记的 type 也把载荷全量摆出来，不让新 type 落进空面板 */
  agent_runtime: {
    category: "event",
    title: ev => `运行时 · ${str(runtime(ev).type) ?? "?"}`,
    output: ev => jsonBlock(runtime(ev)) ?? NO_IO,
  },

  "agent_runtime:task_started": {
    category: "agent_invocation",
    title: () => "任务启动",
    input: ev =>
      kv([
        ["runId", str(runtime(ev).runId)],
        ["taskId", str(runtime(ev).taskId)],
        ["会话", str(ev.conversationId)],
      ]) ?? "（没有关联键）",
    output: () =>
      "启动打点，事件本身只带关联键：提问全文见「提问」节点，冻结的范围与上下文见开局的"
      + "「范围解析」「起始上下文记账单」。",
  },

  "agent_runtime:phase_started": {
    category: "event",
    title: ev => `阶段开始 · ${str(runtime(ev).phase) ?? "?"}`,
    output: ev => `进入阶段：${str(runtime(ev).phase) ?? "?"}`,
  },

  "agent_runtime:phase_completed": {
    category: "event",
    title: ev => `阶段完成 · ${str(runtime(ev).phase) ?? "?"}`,
    output: ev => `阶段完成：${str(runtime(ev).phase) ?? "?"}`,
  },

  "agent_runtime:research_progress": {
    category: "event",
    title: () => "研究进度",
    output: ev => str(runtime(ev).message) ?? "没有进度文案。",
  },

  "agent_runtime:research_loop_started": {
    category: "agent_invocation",
    title: () => "研究环启动",
    output: ev => `事前范围（本轮沙箱里的书）：${str(runtime(ev).scopeSummary) ?? "?"}`,
  },

  "agent_runtime:research_scope_decided": {
    category: "event",
    title: () => "范围已定",
    output: ev => `模型第一轮实际搜的：${str(runtime(ev).scopeSummary) ?? "?"}`,
  },

  "agent_runtime:research_turn_started": {
    category: "event",
    title: ev => `研究轮开始 · 第 ${num(runtime(ev).turnIndex) ?? "?"} 轮`,
    output: ev =>
      `纯序号打点：第 ${num(runtime(ev).turnIndex) ?? "?"} 轮开始，事件不带载荷；这一轮做了什么看同轮的其他节点。`,
  },

  "agent_runtime:research_agent_phase_started": {
    category: "event",
    title: ev => `研究相位 · ${str(runtime(ev).phase) ?? "?"}`,
    output: ev =>
      kv([
        ["相位", str(runtime(ev).phase)],
        ["取证序号", num(runtime(ev).acquisitionIndex)],
        ["证据版本", str(runtime(ev).evidenceRevisionId)],
        ["动作出身", jsonBlock(runtime(ev).acquisitionOrigin)],
      ]) ?? NO_IO,
  },

  "agent_runtime:research_tool_started": {
    category: "tool_execution",
    title: ev => `工具开始 · ${str(runtime(ev).tool) ?? "?"}`,
    input: ev =>
      kv([
        ["工具", str(runtime(ev).tool)],
        ["参数摘要", str(runtime(ev).summary)],
      ]) ?? "（没有工具字段）",
    output: () => "只是「开始了」的打点，结果在配对的「工具完成」节点上。",
  },

  "agent_runtime:research_tool_finished": {
    category: "tool_execution",
    title: ev => `工具完成 · ${str(runtime(ev).tool) ?? "?"}`,
    input: ev =>
      kv([
        ["工具", str(runtime(ev).tool)],
        ["参数摘要", str(runtime(ev).summary)],
      ]) ?? "（没有工具字段）",
    output: ev =>
      kv([
        ["状态", str(runtime(ev).status)],
        ["新增候选", num(runtime(ev).hits)],
        ["摘要", str(runtime(ev).summary)],
      ]) ?? "没有结果字段。",
    status: ev => (runtime(ev).status === "empty" ? "warning" : undefined),
  },

  "agent_runtime:research_forced_closure": {
    category: "event",
    title: ev => `强制收口 · ${str(runtime(ev).reason) ?? "?"}`,
    output: ev =>
      block(
        kv([
          ["收口维度", str(runtime(ev).reason)],
          ["即将执行的轮次", num(runtime(ev).turnIndex)],
          ["未闭合缺口", strList(runtime(ev).openGapIds).join("、")],
        ]),
        jsonBlock(runtime(ev).budgetSnapshot) ? `预算快照：\n${jsonBlock(runtime(ev).budgetSnapshot)}` : undefined,
      ) ?? "被强制收口，但没记维度。",
    status: () => "warning",
  },

  /** 循环里唯一的写操作：做错了必须留痕，所以既登记成工具执行，又恒标 warning */
  "agent_runtime:books_imported": {
    category: "tool_execution",
    title: ev => `导入落地 · ${arr(runtime(ev).books).length} 本`,
    output: ev => {
      const books = arr(runtime(ev).books).map(book => asRecord(book) ?? {});
      const rows = books.map(book =>
        [
          `  · ${str(book.title) ?? "?"}`,
          str(book.format),
          str(book.status),
          str(book.topicName) ?? (book.topicName === null ? "未归类" : undefined),
          str(book.importedAgo),
          str(book.bookId),
        ]
          .filter(Boolean)
          .join(" · "),
      );
      return block(
        `处理 ${num(runtime(ev).processed) ?? "?"} 条`,
        rows.length > 0 ? rows.join("\n") : "一本都没落地（全失败 / 全转后台）。",
      );
    },
    status: () => "warning",
  },

  "agent_runtime:research_answer_pending": {
    category: "event",
    title: () => "submit_answer 已受理",
    output: ev => `覆盖度：${str(runtime(ev).coverage) ?? "?"}`,
  },

  "agent_runtime:research_turn_violation": {
    category: "guardrail",
    title: ev => `轮内违规 · ${str(runtime(ev).violation) ?? "?"}`,
    output: ev =>
      kv([
        ["违规", str(runtime(ev).violation)],
        ["丢弃的调用", num(runtime(ev).dropped)],
      ]) ?? "记了违规，但没记类型。",
    status: () => "warning",
  },

  "agent_runtime:answer_stream": {
    category: "llm_call",
    title: () => "答案流式片段",
    output: ev => str(runtime(ev).chunk) ?? "空片段。",
  },

  "agent_runtime:task_completed": {
    category: "event",
    title: () => "终态 · completed",
    output: ev => `终态：${str(runtime(ev).terminalKind) ?? "completed"}`,
  },

  "agent_runtime:task_partial": {
    category: "event",
    title: () => "终态 · partial",
    output: ev => `终态：${str(runtime(ev).terminalKind) ?? "partial"}（带证据边界交付）`,
    status: () => "warning",
  },

  "agent_runtime:task_cancelled": {
    category: "event",
    title: () => "终态 · cancelled",
    output: ev => `终态：${str(runtime(ev).terminalKind) ?? "cancelled"}`,
    status: () => "warning",
  },

  "agent_runtime:task_blocked": {
    category: "event",
    title: () => "终态 · blocked",
    output: ev => {
      const blocked = asRecord(runtime(ev).blocked) ?? {};
      return (
        kv([
          ["原因码", str(blocked.reasonCode)],
          ["说明", str(blocked.message)],
        ]) ?? "被挡住了，但没记原因。"
      );
    },
    status: () => "error",
  },

  "agent_runtime:task_failed": {
    category: "event",
    title: () => "终态 · failed",
    output: ev => {
      const failure = asRecord(runtime(ev).failure) ?? {};
      return (
        kv([
          ["错误码", str(failure.code)],
          ["说明", str(failure.message)],
        ]) ?? "失败了，但没记错误。"
      );
    },
    status: () => "error",
  },
};
