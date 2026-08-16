import type {
  TraceRecord,
  TraceSpan,
  TraceSpanAttribute,
  TraceSpanCategory,
  TraceSpanStatus,
} from "@evilmartians/agent-prism-types";

import { TraceViewer, type TraceViewerData } from "./agent-prism";

// 第 1 批只做脚手架：数据是手造的示例 trace，不接真实 /api。业务数据适配在后续批次。
const TRACE_START = new Date("2026-08-16T10:00:00.000Z").getTime();

type SpanSeed = {
  id: string;
  title: string;
  type: TraceSpanCategory;
  offsetMs: number;
  duration: number;
  status?: TraceSpanStatus;
  tokensCount?: number;
  cost?: number;
  input?: string;
  output?: string;
  attributes?: Record<string, string>;
  children?: SpanSeed[];
};

function toAttributes(
  attributes: Record<string, string> | undefined,
): TraceSpanAttribute[] | undefined {
  if (!attributes) return undefined;
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value: { stringValue: value },
  }));
}

function buildSpan(seed: SpanSeed): TraceSpan {
  const startTime = new Date(TRACE_START + seed.offsetMs);
  const endTime = new Date(TRACE_START + seed.offsetMs + seed.duration);

  return {
    id: seed.id,
    title: seed.title,
    type: seed.type,
    startTime,
    endTime,
    duration: seed.duration,
    status: seed.status ?? "success",
    tokensCount: seed.tokensCount,
    cost: seed.cost,
    input: seed.input,
    output: seed.output,
    attributes: toAttributes(seed.attributes),
    raw: JSON.stringify(
      {
        spanId: seed.id,
        name: seed.title,
        category: seed.type,
        startTimeUnixNano: startTime.getTime() * 1e6,
        endTimeUnixNano: endTime.getTime() * 1e6,
        attributes: seed.attributes ?? {},
      },
      null,
      2,
    ),
    children: seed.children?.map(buildSpan),
  };
}

const SPAN_SEEDS: SpanSeed[] = [
  {
    id: "round-1",
    title: "Agent Loop · 第 1 轮",
    type: "agent_invocation",
    offsetMs: 0,
    duration: 4200,
    tokensCount: 3860,
    cost: 0.0142,
    input: "《置身事内》里作者怎么解释地方政府的土地财政？",
    output: "已定位到第 3、4 章相关段落，准备综合作答。",
    attributes: {
      "agent.name": "reading-agent",
      "agent.round": "1",
      "agent.model": "claude-sonnet",
    },
    children: [
      {
        id: "round-1-llm",
        title: "规划：判断该查哪本书",
        type: "llm_call",
        offsetMs: 60,
        duration: 1180,
        tokensCount: 1420,
        cost: 0.0051,
        input: "用户问题 + 书架清单（12 本）",
        output: '决定检索《置身事内》，关键词："土地财政" "预算约束"',
        attributes: {
          "llm.model": "claude-sonnet",
          "llm.tokens.prompt": "1180",
          "llm.tokens.completion": "240",
        },
      },
      {
        id: "round-1-tool",
        title: "search_book_chunks",
        type: "tool_execution",
        offsetMs: 1280,
        duration: 2340,
        attributes: {
          "tool.name": "search_book_chunks",
          "tool.book_id": "bk_zhishenneiwai",
          "tool.top_k": "8",
        },
        input: '{"bookId":"bk_zhishenneiwai","query":"土地财政","topK":8}',
        output: '{"hits":8,"topScore":0.83,"chapters":["第3章","第4章"]}',
      },
      {
        id: "round-1-guardrail",
        title: "取证校验：命中分数阈值",
        type: "guardrail",
        offsetMs: 3660,
        duration: 420,
        status: "warning",
        attributes: {
          "guardrail.rule": "min_evidence_score",
          "guardrail.threshold": "0.75",
          "guardrail.observed": "0.83",
        },
        output: "通过，但有 2 条召回低于阈值，已丢弃。",
      },
    ],
  },
  {
    id: "round-2",
    title: "Agent Loop · 第 2 轮",
    type: "agent_invocation",
    offsetMs: 4300,
    duration: 5100,
    tokensCount: 5240,
    cost: 0.0231,
    input: "基于第 1 轮召回的 6 条证据继续作答",
    output: "输出答案 + 3 条原文引用。",
    attributes: {
      "agent.name": "reading-agent",
      "agent.round": "2",
      "agent.model": "claude-sonnet",
    },
    children: [
      {
        id: "round-2-tool",
        title: "list_bookshelf",
        type: "tool_execution",
        offsetMs: 4360,
        duration: 180,
        attributes: {
          "tool.name": "list_bookshelf",
          "tool.result_count": "12",
        },
        input: "{}",
        output: '{"books":12}',
      },
      {
        id: "round-2-llm",
        title: "综合作答并附引用",
        type: "llm_call",
        offsetMs: 4600,
        duration: 4620,
        tokensCount: 5240,
        cost: 0.0231,
        input: "系统提示 + 6 条证据片段 + 对话历史",
        output:
          "作者把土地财政归因于分税制改革后地方事权与财权的错配……（附 3 条引用）",
        attributes: {
          "llm.model": "claude-sonnet",
          "llm.tokens.prompt": "4380",
          "llm.tokens.completion": "860",
        },
      },
      {
        id: "round-2-guardrail",
        title: "引用校验：原文可回溯",
        type: "guardrail",
        offsetMs: 9260,
        duration: 140,
        attributes: {
          "guardrail.rule": "citation_traceable",
          "guardrail.checked": "3",
          "guardrail.failed": "0",
        },
        output: "3 条引用全部可回溯到章节定位。",
      },
    ],
  },
];

const SPANS: TraceSpan[] = SPAN_SEEDS.map(buildSpan);

const TRACE_RECORD: TraceRecord = {
  id: "demo-trace-1",
  name: "示例 · 置身事内 · 土地财政",
  spansCount: 8,
  durationMs: 9400,
  agentDescription: "reading-agent（单 Agent Loop，2 轮）",
  totalCost: 0.0373,
  totalTokens: 9100,
  startTime: TRACE_START,
};

const DATA: TraceViewerData[] = [
  {
    traceRecord: TRACE_RECORD,
    spans: SPANS,
    badges: [{ label: "demo" }],
  },
];

export default function App() {
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-[50px] shrink-0 items-center gap-3 border-b border-agentprism-border px-4">
        <span className="text-sm font-semibold text-agentprism-foreground">
          评测平台 · 轨迹
        </span>
        <span className="text-xs text-agentprism-muted-foreground">
          AgentPrism 脚手架（示例数据）
        </span>
      </header>

      <TraceViewer data={DATA} />
    </div>
  );
}
