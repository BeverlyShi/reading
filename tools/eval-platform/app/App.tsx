import type { TraceRecord, TraceSpan } from "@evilmartians/agent-prism-types";

import { demoTraceEvents } from "./adapter/fixtures";
import { traceRecordsToSpans } from "./adapter/traceRecordsToSpans";
import { TraceViewer, type TraceViewerData } from "./agent-prism";

// 第 2 批：数据仍是手造的合成事件流（真实 trace 带着用户的书，不进仓库），但走的是真适配器
// ——TraceRecord 事件流 → TraceSpan 树。接 /api 拿真实 trace 是第 3 批的事。
const SPANS: TraceSpan[] = traceRecordsToSpans(demoTraceEvents());

function countSpans(spans: TraceSpan[]): number {
  return spans.reduce((acc, span) => acc + 1 + countSpans(span.children ?? []), 0);
}

function toTraceRecord(root: TraceSpan): TraceRecord {
  return {
    id: root.id,
    name: root.title,
    spansCount: countSpans([root]),
    durationMs: root.duration,
    agentDescription: "reading-agent（单 Agent Loop）",
    totalTokens: root.tokensCount,
    startTime: root.startTime.getTime(),
  };
}

const DATA: TraceViewerData[] = SPANS.map(root => ({
  traceRecord: toTraceRecord(root),
  spans: [root],
  badges: [{ label: "合成样例" }],
}));

export default function App() {
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-[50px] shrink-0 items-center gap-3 border-b border-agentprism-border px-4">
        <span className="text-sm font-semibold text-agentprism-foreground">
          评测平台 · 轨迹
        </span>
        <span className="text-xs text-agentprism-muted-foreground">
          适配器输出（合成事件流）
        </span>
      </header>

      <TraceViewer data={DATA} />
    </div>
  );
}
