import type { TraceRecord, TraceSpan } from "@evilmartians/agent-prism-types";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { allFixtureEvents } from "./adapter/fixtures";
import type { EvidenceAliasMap } from "./adapter/registry";
import { traceRecordsToSpans } from "./adapter/traceRecordsToSpans";
import { TraceViewer, type TraceViewerData } from "./agent-prism";

/**
 * App.tsx — 轨迹视图的外壳：左边挑数据源，右边是 AgentPrism 的 TraceViewer。
 *
 * 数据仍由旧平台的 server.mjs（`pnpm eval:platform`，1424 端口）供给，vite 把 /api 代理过去；
 * 这一层只做「取事件流 → 喂适配器 → 渲染」，一行渲染逻辑都不自己写（那是 AgentPrism 的事）。
 *
 * 三个数据源页签对应三种看轨迹的场合：跑批逐题复盘、日常对话回看、以及离线的合成样例——
 * 样例这一档留着不是为了好看，它是适配器的活文档：服务没起、手上没数据时照样能看清树长什么样。
 */

const SERVER_HINT = "数据服务没起：先跑 pnpm eval:platform（1424 端口），再刷新本页。";

type SourceTab = "run" | "conversation" | "demo";

const TABS: Array<{ key: SourceTab; label: string }> = [
  { key: "run", label: "评测 run" },
  { key: "conversation", label: "日常对话" },
  { key: "demo", label: "示例" },
];

interface RunListItem {
  file: string;
  meta?: { runId?: string; startedAt?: string; agentVersion?: string; topicName?: string; codeVersion?: string };
  summary?: { normalAverage?: number; normalPassed?: number; normalTotal?: number } | null;
  questionCount?: number;
}

interface RunQuestion {
  id: string;
  question?: string;
  testPoint?: string;
  status?: string;
  elapsedMs?: number;
}

interface RunDetail {
  meta?: { runId?: string };
  results?: RunQuestion[];
}

interface ConversationItem {
  conversationId: string;
  title?: string;
  subtitle?: string;
  source?: string;
  taskCount?: number;
  lastAt?: string | null;
}

interface ConversationsResponse {
  conversations?: ConversationItem[];
  error?: string;
}

interface TraceResponse {
  events?: unknown[];
  truncated?: boolean;
}

interface EvidenceResponse {
  researchSessionId?: string;
  aliases?: EvidenceAliasMap;
  error?: string;
}

/** 一次 trace 里的研究会话通常只有一两个；设个上限，免得畸形数据把服务打满 */
const EVIDENCE_SESSION_LIMIT = 8;

/**
 * 工具结果里的 `src_N` 要展开成摘录原文，得回库里查——按事件自带的 researchSessionId
 * 逐个会话拉一份映射。查不到（会话记录已清理）就是空映射，适配器那边会注明原因，不报错。
 */
async function loadEvidenceAliases(events: readonly unknown[]): Promise<Record<string, EvidenceAliasMap>> {
  const sessionIds = [
    ...new Set(
      events
        .map(event => (event as { researchSessionId?: unknown } | null)?.researchSessionId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ].slice(0, EVIDENCE_SESSION_LIMIT);

  const entries = await Promise.all(
    sessionIds.map(async id => {
      const response = await fetchJson<EvidenceResponse>(
        `/api/evidence?researchSessionId=${encodeURIComponent(id)}`,
      ).catch(() => undefined);
      return [id, response?.aliases ?? {}] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/** 四态取数：空闲 / 加载中 / 到手 / 出错——每一态都有对应的界面，不留白屏 */
type Loadable<T> =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ready"; value: T }
  | { state: "error"; message: string };

const IDLE: Loadable<never> = { state: "idle" };

/**
 * 取数只有一条路：fetch → JSON。服务没起时 vite 代理直接回 5xx（正文不是 JSON），
 * 与网络层失败一样归到「先起数据服务」这句提示上——这是本页最常见的一种「坏」。
 */
async function fetchJson<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(SERVER_HINT);
  }
  if (!response.ok) {
    if (response.status >= 500) throw new Error(`${SERVER_HINT}（${url} 返回 ${response.status}）`);
    const text = await response.text().catch(() => "");
    throw new Error(`${url} 返回 ${response.status}：${text.slice(0, 200)}`);
  }
  return (await response.json()) as T;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const DEMO_SPANS: TraceSpan[] = traceRecordsToSpans(allFixtureEvents());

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

function toViewerData(spans: TraceSpan[], badge: string): TraceViewerData[] {
  return spans.map(root => ({
    traceRecord: toTraceRecord(root),
    spans: [root],
    badges: [{ label: badge }],
  }));
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toLocaleString("zh-CN", { hour12: false });
}

export default function App() {
  const [tab, setTab] = useState<SourceTab>("run");

  const [runs, setRuns] = useState<Loadable<RunListItem[]>>(IDLE);
  const [runFile, setRunFile] = useState<string>();
  const [run, setRun] = useState<Loadable<RunDetail>>(IDLE);
  const [questionId, setQuestionId] = useState<string>();

  const [conversations, setConversations] = useState<Loadable<ConversationItem[]>>(IDLE);
  const [conversationId, setConversationId] = useState<string>();

  const [trace, setTrace] = useState<Loadable<TraceResponse>>(IDLE);
  const [aliases, setAliases] = useState<Record<string, EvidenceAliasMap>>({});
  // 连点两个数据源时后到的响应可能是先发的那个，用序号把过期结果丢掉。
  const traceSeq = useRef(0);

  useEffect(() => {
    if (tab !== "run" || runs.state !== "idle") return;
    setRuns({ state: "loading" });
    fetchJson<RunListItem[]>("/api/runs")
      .then(value => setRuns({ state: "ready", value }))
      .catch(error => setRuns({ state: "error", message: messageOf(error) }));
  }, [tab, runs.state]);

  useEffect(() => {
    if (tab !== "conversation" || conversations.state !== "idle") return;
    setConversations({ state: "loading" });
    fetchJson<ConversationsResponse>("/api/conversations")
      .then(value =>
        setConversations({
          state: "ready",
          // 跑批那一档（source=eval）已经有自己的页签，这里只留真正的日常对话。
          value: (value.conversations ?? []).filter(item => item.source !== "eval"),
        }),
      )
      .catch(error => setConversations({ state: "error", message: messageOf(error) }));
  }, [tab, conversations.state]);

  const loadTrace = useCallback(async (query: string) => {
    const seq = ++traceSeq.current;
    setTrace({ state: "loading" });
    setAliases({});
    try {
      const value = await fetchJson<TraceResponse>(`/api/trace?${query}`);
      if (seq !== traceSeq.current) return;
      setTrace({ state: "ready", value });
      // 别名映射是轨迹的补充料，慢一步到、或者压根没到，都不影响树先画出来。
      const loaded = await loadEvidenceAliases(value.events ?? []);
      if (seq === traceSeq.current) setAliases(loaded);
    } catch (error) {
      if (seq === traceSeq.current) setTrace({ state: "error", message: messageOf(error) });
    }
  }, []);

  const selectRun = useCallback((file: string) => {
    setRunFile(file);
    setQuestionId(undefined);
    setTrace(IDLE);
    setRun({ state: "loading" });
    fetchJson<RunDetail>(`/api/run?file=${encodeURIComponent(file)}`)
      .then(value => setRun({ state: "ready", value }))
      .catch(error => setRun({ state: "error", message: messageOf(error) }));
  }, []);

  const selectQuestion = useCallback(
    (id: string) => {
      const runId = run.state === "ready" ? run.value.meta?.runId : undefined;
      setQuestionId(id);
      if (!runId) {
        setTrace({ state: "error", message: "这个 run 报告里没有 runId，trace 无从查起（多半是半写文件）。" });
        return;
      }
      void loadTrace(`runId=${encodeURIComponent(runId)}&question=${encodeURIComponent(id)}`);
    },
    [loadTrace, run],
  );

  const selectConversation = useCallback(
    (id: string) => {
      setConversationId(id);
      void loadTrace(`conversationId=${encodeURIComponent(id)}`);
    },
    [loadTrace],
  );

  const spans = useMemo(() => {
    if (tab === "demo") return DEMO_SPANS;
    return trace.state === "ready"
      ? traceRecordsToSpans(trace.value.events ?? [], { aliasesBySession: aliases })
      : [];
  }, [tab, trace, aliases]);

  const badge = tab === "demo" ? "合成样例" : tab === "run" ? "评测 run" : "日常对话";
  const data = useMemo(() => toViewerData(spans, badge), [spans, badge]);

  const truncated = tab !== "demo" && trace.state === "ready" && trace.value.truncated === true;
  const eventCount = tab === "demo" ? allFixtureEvents().length : trace.state === "ready" ? (trace.value.events ?? []).length : 0;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-[50px] shrink-0 items-center gap-3 border-b border-agentprism-border px-4">
        <span className="text-sm font-semibold text-agentprism-foreground">评测平台 · 轨迹</span>
        <span className="text-xs text-agentprism-muted-foreground">
          {spans.length > 0 ? `${spans.length} 棵树 · ${eventCount} 条事件` : "未选择数据"}
        </span>
        {truncated && (
          <span className="text-xs text-agentprism-warning">事件超过上限，已截断最早的部分（最新事件完整）</span>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 shrink-0 flex-col border-r border-agentprism-border">
          <nav className="flex shrink-0 gap-1 border-b border-agentprism-border p-2">
            {TABS.map(item => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`flex-1 rounded px-2 py-1 text-xs ${
                  tab === item.key
                    // 上游 light 主题的 accent-foreground 与 accent 同色（白字白底），
                    // 选中态改用 foreground，vendor 的 theme.css 保持与上游一致不打补丁。
                    ? "bg-agentprism-accent text-agentprism-foreground"
                    : "text-agentprism-muted-foreground hover:bg-agentprism-muted"
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {tab === "run" && (
              <RunSource
                runs={runs}
                runFile={runFile}
                run={run}
                questionId={questionId}
                onSelectRun={selectRun}
                onSelectQuestion={selectQuestion}
              />
            )}
            {tab === "conversation" && (
              <ConversationSource
                conversations={conversations}
                conversationId={conversationId}
                onSelect={selectConversation}
              />
            )}
            {tab === "demo" && (
              <Hint>
                手造的合成事件流（真实 trace 带着用户的书，不进仓库）。它同时是适配器的活文档：
                数据服务没起也能看清一棵树长什么样。
              </Hint>
            )}
          </div>
        </aside>

        <main className="min-w-0 flex-1">
          {tab !== "demo" && trace.state === "loading" && <Placeholder text="正在读取 trace…" />}
          {tab !== "demo" && trace.state === "error" && <Placeholder text={trace.message} tone="error" />}
          {tab !== "demo" && trace.state === "idle" && (
            <Placeholder text={tab === "run" ? "左边选一个 run，再选一道题。" : "左边选一个会话。"} />
          )}
          {(tab === "demo" || trace.state === "ready") &&
            (data.length > 0 ? (
              <TraceViewer key={`${tab}-${runFile ?? ""}-${questionId ?? conversationId ?? ""}`} data={data} />
            ) : (
              <Placeholder text="这次没有 trace 落盘——多半是跑的时候没开埋点，或者 ndjson 已经轮转掉了。" />
            ))}
        </main>
      </div>
    </div>
  );
}

function RunSource({
  runs,
  runFile,
  run,
  questionId,
  onSelectRun,
  onSelectQuestion,
}: {
  runs: Loadable<RunListItem[]>;
  runFile: string | undefined;
  run: Loadable<RunDetail>;
  questionId: string | undefined;
  onSelectRun: (file: string) => void;
  onSelectQuestion: (id: string) => void;
}) {
  if (runs.state === "loading") return <Hint>正在读取 run 列表…</Hint>;
  if (runs.state === "error") return <Hint tone="error">{runs.message}</Hint>;
  if (runs.state === "idle") return null;
  if (runs.value.length === 0) return <Hint>还没有跑批报告。</Hint>;

  return (
    <div className="flex flex-col gap-1">
      {runs.value.map(item => (
        <div key={item.file}>
          <SourceItem
            active={item.file === runFile}
            title={`${formatTime(item.meta?.startedAt)} · ${item.meta?.agentVersion ?? "?"}`}
            subtitle={`${item.questionCount ?? 0} 题${
              item.summary ? ` · 均分 ${item.summary.normalAverage ?? "—"} · 过 ${item.summary.normalPassed ?? "—"}/${item.summary.normalTotal ?? "—"}` : " · 未判分"
            }`}
            onClick={() => onSelectRun(item.file)}
          />
          {item.file === runFile && (
            <div className="mb-1 ml-2 flex flex-col gap-0.5 border-l border-agentprism-border-subtle pl-2">
              {run.state === "loading" && <Hint>正在读取逐题结果…</Hint>}
              {run.state === "error" && <Hint tone="error">{run.message}</Hint>}
              {run.state === "ready" &&
                (run.value.results ?? []).map(question => (
                  <SourceItem
                    key={question.id}
                    active={question.id === questionId}
                    title={`${question.id} · ${question.testPoint ?? question.question ?? ""}`}
                    subtitle={question.status ?? undefined}
                    onClick={() => onSelectQuestion(question.id)}
                  />
                ))}
              {run.state === "ready" && (run.value.results ?? []).length === 0 && <Hint>这个 run 没有逐题结果。</Hint>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ConversationSource({
  conversations,
  conversationId,
  onSelect,
}: {
  conversations: Loadable<ConversationItem[]>;
  conversationId: string | undefined;
  onSelect: (id: string) => void;
}) {
  if (conversations.state === "loading") return <Hint>正在读取对话列表…</Hint>;
  if (conversations.state === "error") return <Hint tone="error">{conversations.message}</Hint>;
  if (conversations.state === "idle") return null;
  if (conversations.value.length === 0) return <Hint>库里还没有日常对话。</Hint>;

  return (
    <div className="flex flex-col gap-1">
      {conversations.value.map(item => (
        <SourceItem
          key={item.conversationId}
          active={item.conversationId === conversationId}
          title={item.title ?? item.conversationId}
          subtitle={`${item.taskCount ?? 0} 轮 · ${formatTime(item.lastAt)}`}
          onClick={() => onSelect(item.conversationId)}
        />
      ))}
    </div>
  );
}

function SourceItem({
  active,
  title,
  subtitle,
  onClick,
}: {
  active: boolean;
  title: string;
  subtitle?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded px-2 py-1.5 text-left ${
        active ? "bg-agentprism-accent" : "hover:bg-agentprism-muted"
      }`}
    >
      <div className="truncate text-xs text-agentprism-foreground">{title}</div>
      {subtitle && <div className="truncate text-[11px] text-agentprism-muted-foreground">{subtitle}</div>}
    </button>
  );
}

function Hint({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <p className={`px-2 py-1 text-xs ${tone === "error" ? "text-agentprism-error" : "text-agentprism-muted-foreground"}`}>
      {children}
    </p>
  );
}

function Placeholder({ text, tone }: { text: string; tone?: "error" }) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <p className={`max-w-md text-center text-sm ${tone === "error" ? "text-agentprism-error" : "text-agentprism-muted-foreground"}`}>
        {text}
      </p>
    </div>
  );
}
