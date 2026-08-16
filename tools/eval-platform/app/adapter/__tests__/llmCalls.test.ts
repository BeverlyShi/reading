import type { TraceSpan } from "@evilmartians/agent-prism-types";
import { describe, expect, it } from "vitest";

import type { TraceEvent } from "../conventions";
import { demoTraceEvents } from "../fixtures";
import { groupLlmCalls, stitchContextMessages } from "../llmCalls";
import { traceRecordsToSpans } from "../traceRecordsToSpans";

function childTitles(span: TraceSpan): string[] {
  return (span.children ?? []).map(child => child.title);
}

function findByTitle(spans: TraceSpan[], title: string): TraceSpan {
  const found = spans.find(span => span.title === title);
  if (!found) throw new Error(`没找到标题为「${title}」的 span，实到：${spans.map(s => s.title).join(" / ")}`);
  return found;
}

function leaves(span: TraceSpan): TraceSpan[] {
  return span.children ? span.children.flatMap(leaves) : [span];
}

function ctx(fields: Record<string, unknown>): TraceEvent {
  return { ts: "2026-08-16T10:00:00.000Z", kind: "context", ...fields } as unknown as TraceEvent;
}

describe("输入拼接：把散着落盘的 context 还原成完整消息列表", () => {
  it("full 整体替换，不与之前累积的消息叠加", () => {
    const first = ctx({
      contextStreamKey: "s-1",
      contextMode: "full",
      contextNewMessages: [{ role: "system", content: "旧 system" }, { role: "user", content: "旧提问" }],
    });
    const second = ctx({
      contextStreamKey: "s-1",
      contextMode: "full",
      contextNewMessages: [{ role: "user", content: "新提问" }],
    });

    const stitched = stitchContextMessages([first, second]);
    expect(stitched.get(first)).toHaveLength(2);
    expect(stitched.get(second)).toEqual([{ role: "user", content: "新提问" }]);
  });

  it("incremental 接在同流上一条的前 contextBaseCount 条之后", () => {
    const full = ctx({
      contextStreamKey: "s-1",
      contextMode: "full",
      contextNewMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "u" },
        { role: "assistant", content: "a" },
      ],
    });
    const incremental = ctx({
      contextStreamKey: "s-1",
      contextMode: "incremental",
      contextBaseCount: 3,
      contextNewMessages: [{ role: "tool", content: "工具结果" }],
    });

    const stitched = stitchContextMessages([full, incremental]);
    expect((stitched.get(incremental) ?? []).map(message => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("contextBaseCount 小于已累积条数时按它截断——回退重试的那几条不再留在输入里", () => {
    const full = ctx({
      contextStreamKey: "s-1",
      contextMode: "full",
      contextNewMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "u" },
        { role: "assistant", content: "作废的那一轮" },
      ],
    });
    const incremental = ctx({
      contextStreamKey: "s-1",
      contextMode: "incremental",
      contextBaseCount: 2,
      contextNewMessages: [{ role: "assistant", content: "重来一次" }],
    });

    const stitched = stitchContextMessages([full, incremental]);
    expect((stitched.get(incremental) ?? []).map(message => message.content)).toEqual([
      "s",
      "u",
      "重来一次",
    ]);
  });

  it("跨 streamKey 不串流：两条流各累各的", () => {
    const aFull = ctx({
      contextStreamKey: "a",
      contextMode: "full",
      contextNewMessages: [{ role: "system", content: "A-1" }],
    });
    const bFull = ctx({
      contextStreamKey: "b",
      contextMode: "full",
      contextNewMessages: [{ role: "system", content: "B-1" }],
    });
    const aInc = ctx({
      contextStreamKey: "a",
      contextMode: "incremental",
      contextBaseCount: 1,
      contextNewMessages: [{ role: "user", content: "A-2" }],
    });
    const bInc = ctx({
      contextStreamKey: "b",
      contextMode: "incremental",
      contextBaseCount: 1,
      contextNewMessages: [{ role: "user", content: "B-2" }],
    });

    const stitched = stitchContextMessages([aFull, bFull, aInc, bInc]);
    expect((stitched.get(aInc) ?? []).map(message => message.content)).toEqual(["A-1", "A-2"]);
    expect((stitched.get(bInc) ?? []).map(message => message.content)).toEqual(["B-1", "B-2"]);
  });

  it("没有 contextStreamKey 的调用点各自成流，不互相续接", () => {
    const first = ctx({
      contextMode: "full",
      contextNewMessages: [{ role: "system", content: "第一次" }],
    });
    const second = ctx({
      contextMode: "incremental",
      contextBaseCount: 1,
      contextNewMessages: [{ role: "user", content: "第二次" }],
    });

    const stitched = stitchContextMessages([first, second]);
    expect((stitched.get(second) ?? []).map(message => message.content)).toEqual(["第二次"]);
  });

  it("无 contextMode（老数据 / summary 档）不进拼接表，留给降级处理", () => {
    const summary = ctx({ contextLabel: "Agent 循环", ctxMsgCount: 6, ctxTotalChars: 7342 });
    expect(stitchContextMessages([summary]).has(summary)).toBe(false);
  });
});

describe("调用配对：context 开调用，llm_output 封口", () => {
  it("同 label 的 prompt_estimate / timing / usage / llm_output 归入同一次调用", () => {
    const events = [
      ctx({ contextLabel: "Agent 循环", contextMode: "full", contextNewMessages: [] }),
      { ts: "2026-08-16T10:00:01.000Z", kind: "prompt_estimate", label: "Agent 循环" },
      { ts: "2026-08-16T10:00:02.000Z", kind: "usage", label: "Agent 循环", totalTokens: 100 },
      { ts: "2026-08-16T10:00:03.000Z", kind: "timing", label: "Agent 循环", elapsedMs: 300 },
      { ts: "2026-08-16T10:00:04.000Z", kind: "llm_output", label: "Agent 循环", llmOutputContent: "答案" },
    ] as unknown as TraceEvent[];

    const { calls, absorbed } = groupLlmCalls(events);
    expect(calls.size).toBe(1);
    expect(absorbed.size).toBe(4);
    expect([...(calls.get(events[0])?.parts.keys() ?? [])]).toEqual([
      "prompt_estimate",
      "usage",
      "timing",
      "llm_output",
    ]);
  });

  it("llm_output 之后同 label 的事件不再倒灌回上一次调用", () => {
    const events = [
      ctx({ contextLabel: "Agent 循环", contextMode: "full", contextNewMessages: [] }),
      { ts: "2026-08-16T10:00:01.000Z", kind: "llm_output", label: "Agent 循环", llmOutputContent: "答案" },
      { ts: "2026-08-16T10:00:02.000Z", kind: "usage", label: "Agent 循环", totalTokens: 100 },
    ] as unknown as TraceEvent[];

    const { calls, absorbed } = groupLlmCalls(events);
    expect([...(calls.get(events[0])?.parts.keys() ?? [])]).toEqual(["llm_output"]);
    expect(absorbed.has(events[2])).toBe(false);
  });

  it("孤零零的 context（一个成员事件都没收到）不算一次调用", () => {
    const lonely = ctx({ contextLabel: "Agent 循环", contextMode: "full", contextNewMessages: [] });
    expect(groupLlmCalls([lonely]).calls.size).toBe(0);
  });

  it("label 对不上的成员事件不被吸收", () => {
    const events = [
      ctx({ contextLabel: "Agent 循环", contextMode: "full", contextNewMessages: [] }),
      { ts: "2026-08-16T10:00:01.000Z", kind: "usage", label: "别的调用点", totalTokens: 100 },
    ] as unknown as TraceEvent[];

    const { calls, absorbed } = groupLlmCalls(events);
    expect(calls.size).toBe(0);
    expect(absorbed.size).toBe(0);
  });
});

describe("聚合成 span：一次模型调用就是轨迹上一个节点", () => {
  const [first] = traceRecordsToSpans(demoTraceEvents());
  const round1 = findByTitle(first.children ?? [], "第 1 轮");
  const call = findByTitle(round1.children ?? [], "模型调用 · Agent 循环");

  it("context + usage + timing + llm_output 四合一，分类是 llm_call", () => {
    expect(call.type).toBe("llm_call");
    expect(call.children).toBeUndefined();
  });

  it("token 取自同调用的 usage，耗时取自 timing", () => {
    expect(call.tokensCount).toBe(2720);
    expect(call.duration).toBe(690);
  });

  it("输出是模型完整返回", () => {
    expect(call.output).toContain("留下来的代价");
  });

  it("输入是拼好的完整消息列表：system / 历史 / 工具结果 / 当前提问一条不少", () => {
    expect(call.input).toContain("共 5 条消息");
    expect(call.input).toContain("你是读书助手");
    expect(call.input).toContain("小镇青年的迁徙动机");
    expect(call.input).toContain("search_book_chunks");
    expect(call.input).toContain("命中 2 段");
    expect(call.input).toContain("证据够了就直接作答");
  });

  it("被吸收的成员事件不再单独成节点", () => {
    const titles = childTitles(round1);
    expect(titles).not.toContain("上下文 · Agent 循环");
    expect(titles).not.toContain("token 用量 · Agent 循环");
    expect(titles).not.toContain("耗时 · Agent 循环");
    expect(titles).not.toContain("模型输出 · Agent 循环");
  });

  it("成员事件的原始 JSON 逐条留在 Raw 面板里", () => {
    const members = JSON.parse(call.raw) as Array<Record<string, unknown>>;
    expect(members.map(member => member.kind)).toEqual(["context", "usage", "timing", "llm_output"]);
    expect(members[3].llmOutputContent).toContain("留下来的代价");
  });

  it("属性表带上参与合并的部件清单，便于核对聚合是否完整", () => {
    const parts = call.attributes?.find(attribute => attribute.key === "llmCallParts");
    expect(parts?.value.stringValue).toBe("context + usage + timing + llm_output");
  });

  it("只配到 usage 的半截调用照样聚合，不因为缺 llm_output 就散架", () => {
    const round0 = findByTitle(first.children ?? [], "第 0 轮 · 启动");
    const halfCall = findByTitle(round0.children ?? [], "模型调用 · Agent 循环");
    expect(halfCall.tokensCount).toBe(1380);
    expect(halfCall.input).toContain("共 3 条消息");
    // 输出侧还没落盘也要挑明原因，不留空白面板（见 registryCoverage.test.ts 的不变量）。
    expect(halfCall.output).toContain("还没落到 llm_output");
  });
});

describe("降级：全文没落盘、老数据没埋点，都少一层聚合而不少一个节点", () => {
  it("summary 档只有体积统计时，输入显示统计并注明全文未落盘", () => {
    const events = [
      { ts: "2026-08-16T12:00:00.000Z", turn: 3, kind: "turn_start", userMsg: "问题" },
      {
        ts: "2026-08-16T12:00:01.000Z",
        turn: 3,
        kind: "context",
        label: "Agent 循环",
        contextLabel: "Agent 循环",
        ctxMsgCount: 6,
        ctxSystemChars: 3400,
        ctxHistoryChars: 3900,
        ctxUserChars: 42,
        ctxTotalChars: 7342,
      },
      { ts: "2026-08-16T12:00:02.000Z", turn: 3, kind: "usage", label: "Agent 循环", totalTokens: 500 },
    ] as unknown as TraceEvent[];

    const [root] = traceRecordsToSpans(events);
    const call = findByTitle(leaves(root), "模型调用 · Agent 循环");
    expect(call.input).toContain("全文未落盘（summary 档）");
    expect(call.input).toContain("6 条消息 · 7342 字");
    expect(call.input).toContain("system 3400 字");
    expect(call.input).toContain("当前提问 42 字");
  });

  it("单独成节点的 context 也吃拼接结果——少一层聚合，不少一份输入", () => {
    const events = [
      { ts: "2026-08-16T12:00:00.000Z", turn: 4, kind: "turn_start", userMsg: "问题" },
      {
        ts: "2026-08-16T12:00:01.000Z",
        turn: 4,
        kind: "context",
        label: "Agent 循环",
        contextStreamKey: "s-9",
        contextMode: "full",
        contextNewMessages: [{ role: "system", content: "你是读书助手。" }],
      },
    ] as unknown as TraceEvent[];

    const [root] = traceRecordsToSpans(events);
    const context = findByTitle(leaves(root), "上下文 · Agent 循环");
    expect(context.input).toContain("共 1 条消息");
    expect(context.input).toContain("你是读书助手。");
  });

  it("老数据没有 contextLabel 时不聚合，四条事件照旧各自成节点", () => {
    const events = [
      { ts: "2026-08-16T13:00:00.000Z", turn: 5, kind: "turn_start", userMsg: "问题" },
      { ts: "2026-08-16T13:00:01.000Z", turn: 5, kind: "context", label: "Agent 循环", ctxMsgCount: 4 },
      { ts: "2026-08-16T13:00:02.000Z", turn: 5, kind: "usage", label: "Agent 循环", totalTokens: 800 },
      { ts: "2026-08-16T13:00:03.000Z", turn: 5, kind: "timing", label: "Agent 循环", elapsedMs: 240 },
      {
        ts: "2026-08-16T13:00:04.000Z",
        turn: 5,
        kind: "llm_output",
        label: "Agent 循环",
        llmOutputContent: "老数据也要看得见",
      },
    ] as unknown as TraceEvent[];

    const [root] = traceRecordsToSpans(events);
    const titles = leaves(root).map(span => span.title);
    expect(titles).toEqual([
      "提问 · 问题",
      "上下文 · Agent 循环",
      "token 用量 · Agent 循环",
      "耗时 · Agent 循环",
      "模型输出 · Agent 循环",
    ]);
    expect(titles).not.toContain("模型调用 · Agent 循环");
  });

  it("成员事件没有 label（连配对的钩子都没有）不炸，照旧成节点", () => {
    const events = [
      { ts: "2026-08-16T14:00:00.000Z", turn: 6, kind: "context", contextLabel: "Agent 循环" },
      { ts: "2026-08-16T14:00:01.000Z", turn: 6, kind: "usage", totalTokens: 300 },
    ] as unknown as TraceEvent[];

    const [root] = traceRecordsToSpans(events);
    expect(leaves(root)).toHaveLength(2);
  });
});

describe("状态上浮：折叠着也能看出这棵树里有没有被拦下的地方", () => {
  const [first, second] = traceRecordsToSpans(demoTraceEvents());

  it("护栏 warning 从叶子浮到轮次容器再浮到树根", () => {
    expect(findByTitle(leaves(first), "护栏 · dedup").status).toBe("warning");
    expect(findByTitle(first.children ?? [], "第 1 轮").status).toBe("warning");
    expect(first.status).toBe("warning");
  });

  it("没有 warning 的容器保持 success，不被别处的 warning 传染", () => {
    expect(findByTitle(first.children ?? [], "第 0 轮 · 启动").status).toBe("success");
  });

  it("记账单砍掉过片段时开局整体标 warning（「相关但装不下」是要被看见的事）", () => {
    expect(findByTitle(first.children ?? [], "开局 · 冻结与上下文").status).toBe("warning");
  });

  it("写操作（导入）与强制收口同样把整棵树标成 warning", () => {
    expect(findByTitle(leaves(second), "导入落地 · 2 本").status).toBe("warning");
    expect(second.status).toBe("warning");
  });

  it("error 压过 warning：同一容器里有失败就整体标 error", () => {
    const events = [
      { ts: "2026-08-16T15:00:00.000Z", turn: 8, kind: "turn_start", userMsg: "问题" },
      {
        ts: "2026-08-16T15:00:01.000Z",
        turn: 8,
        kind: "agent_loop",
        agentLoopInfo: { stage: "guard", kind: "dedup", detail: "拦下", round: 1 },
      },
      {
        ts: "2026-08-16T15:00:02.000Z",
        turn: 8,
        kind: "research_transcript",
        transcriptTurnIndex: 0,
        transcriptEntry: { kind: "tool_result", turnIndex: 0, ordinal: 0, isError: true, content: "工具炸了" },
      },
    ] as unknown as TraceEvent[];

    const [root] = traceRecordsToSpans(events);
    expect(findByTitle(root.children ?? [], "第 0 轮 · 启动").status).toBe("error");
    expect(root.status).toBe("error");
  });
});
