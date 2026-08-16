import type { TraceSpan } from "@evilmartians/agent-prism-types";
import { describe, expect, it } from "vitest";

import type { TraceEvent } from "../conventions";
import { demoTraceEvents } from "../fixtures";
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

function attributeOf(span: TraceSpan, key: string) {
  return span.attributes?.find(attribute => attribute.key === key);
}

/**
 * 承诺锁：从没见过的 kind 也必须变成轨迹上一个完整可检查的节点。
 * 这条测试红了就说明「新埋点无需改平台即自动可见」的承诺破了，不是测试要改。
 */
describe("兜底层：未登记的事件 kind", () => {
  const unknownEvent = {
    ts: "2026-08-16T10:00:05.000Z",
    turn: 0,
    questionId: "q-future",
    kind: "totally_new_event_kind",
    round: 3,
    elapsedMs: 750,
    label: "未来的新埋点",
    futureScalar: 42,
    futureFlag: true,
    futureText: "这段文字在旧平台会被截成 120 字",
    futureNested: { deep: { value: "只有 Raw 面板兜得住" } },
  } as unknown as TraceEvent;

  const [root] = traceRecordsToSpans([unknownEvent]);
  const round = findByTitle(root.children ?? [], "第 2 轮");
  const [span] = round.children ?? [];

  it("产出 span，标题带上 kind 与 label", () => {
    expect(span.title).toContain("totally_new_event_kind");
    expect(span.title).toContain("未来的新埋点");
    expect(span.type).toBe("unknown");
    expect(span.status).toBe("success");
  });

  it("时长取 elapsedMs，起点回推", () => {
    expect(span.duration).toBe(750);
    expect(span.endTime.toISOString()).toBe("2026-08-16T10:00:05.000Z");
    expect(span.startTime.toISOString()).toBe("2026-08-16T10:00:04.250Z");
  });

  it("按 round 挂到正确轮次（驱动器口径从 1 起，减一对齐 turnIndex）", () => {
    expect(childTitles(root)).toContain("第 2 轮");
  });

  it("raw 是整条事件的完整 JSON，未知字段一个不少", () => {
    const raw = JSON.parse(span.raw) as Record<string, unknown>;
    expect(raw).toMatchObject({
      kind: "totally_new_event_kind",
      futureScalar: 42,
      futureFlag: true,
      futureText: "这段文字在旧平台会被截成 120 字",
      futureNested: { deep: { value: "只有 Raw 面板兜得住" } },
    });
  });

  it("未知标量字段机械进属性表", () => {
    expect(attributeOf(span, "futureScalar")?.value).toEqual({ intValue: "42" });
    expect(attributeOf(span, "futureFlag")?.value).toEqual({ boolValue: true });
    expect(attributeOf(span, "futureText")?.value.stringValue).toContain("旧平台");
  });

  it("只有 ts + kind 的最小事件不炸，产出瞬时 span", () => {
    const minimal = { ts: "2026-08-16T10:00:00.000Z", kind: "bare_kind" } as unknown as TraceEvent;
    const [bareRoot] = traceRecordsToSpans([minimal]);
    const [bare] = leaves(bareRoot);
    expect(bare.title).toBe("bare_kind");
    expect(bare.duration).toBe(0);
    expect(bare.startTime.getTime()).toBe(bare.endTime.getTime());
  });
});

describe("常规事件流：两问一棵树", () => {
  const roots = traceRecordsToSpans(demoTraceEvents());
  const [first, second] = roots;

  it("一问一棵树，根节点是 agent_invocation 且标题带提问摘要", () => {
    expect(roots).toHaveLength(2);
    expect(first.type).toBe("agent_invocation");
    expect(first.title).toContain("小镇青年的迁徙动机");
    expect(second.title).toContain("epub");
  });

  it("根下按开局 / 第 N 轮 / 收口分组", () => {
    expect(childTitles(first)).toEqual([
      "提问 · 《城里的月光》里作者怎么解释小镇青年的迁徙动机？",
      "开局 · 冻结与上下文",
      "第 0 轮 · 启动",
      "第 1 轮",
      "收口与交付",
    ]);
  });

  it("轮次归属：带 turnIndex / round / retrievalRound 的事件各归各轮", () => {
    const round0 = findByTitle(first.children ?? [], "第 0 轮 · 启动");
    const round1 = findByTitle(first.children ?? [], "第 1 轮");
    expect(childTitles(round0)).toContain("检索");
    expect(childTitles(round0)).toContain("工具结果 · 第 0 轮");
    expect(childTitles(round1)).toContain("护栏 · dedup");
    // context/timing/usage/llm_output 已聚合成一次模型调用（见 llmCalls.test.ts）。
    expect(childTitles(round1)).toContain("模型调用 · Agent 循环");
  });

  it("注册表映射分类与状态：护栏与写操作都是 warning", () => {
    const guard = findByTitle(leaves(first), "护栏 · dedup");
    expect(guard.type).toBe("guardrail");
    expect(guard.status).toBe("warning");

    const imported = findByTitle(leaves(second), "导入落地 · 2 本");
    expect(imported.type).toBe("tool_execution");
    expect(imported.status).toBe("warning");

    const closure = findByTitle(leaves(second), "强制收口 · round_exhausted");
    expect(closure.status).toBe("warning");

    const retrieval = findByTitle(leaves(first), "检索");
    expect(retrieval.type).toBe("retrieval");
    expect(retrieval.input).toContain("迁徙动机 小镇青年");
    expect(retrieval.output).toContain("命中：2 条");
  });

  it("工具闸门这类过程事件同样有输入输出（裁决全量进 output）", () => {
    const gate = findByTitle(leaves(second), "工具闸门 · import_to_bookshelf");
    expect(gate.type).toBe("guardrail");
    expect(gate.output).toContain("来源在白名单内");
    expect(JSON.parse(gate.raw)).toMatchObject({ toolGateInfo: { verdict: "pass" } });
  });

  it("父 span 的 token 是子节点求和，时间是子节点包络", () => {
    const round0 = findByTitle(first.children ?? [], "第 0 轮 · 启动");
    const round1 = findByTitle(first.children ?? [], "第 1 轮");
    expect(round0.tokensCount).toBe(1380);
    expect(round1.tokensCount).toBe(2720);
    expect(first.tokensCount).toBe(4100);

    const childStarts = (round0.children ?? []).map(child => child.startTime.getTime());
    expect(round0.startTime.getTime()).toBe(Math.min(...childStarts));
    expect(round0.endTime.getTime()).toBe(
      Math.max(...(round0.children ?? []).map(child => child.endTime.getTime())),
    );
  });

  it("终态与出口校验归收口", () => {
    const closing = findByTitle(second.children ?? [], "收口与交付");
    expect(childTitles(closing)).toEqual(["循环终局 · answer", "终态 · partial"]);
  });
});

describe("边界", () => {
  it("空数组产出空树", () => {
    expect(traceRecordsToSpans([])).toEqual([]);
  });

  it("乱序 ts 先排稳再挂树，结果与顺序输入一致", () => {
    const ordered = traceRecordsToSpans(demoTraceEvents());
    const shuffled = traceRecordsToSpans([...demoTraceEvents()].reverse());
    expect(shuffled.map(childTitles)).toEqual(ordered.map(childTitles));
  });

  /**
   * 承诺锁：一条事件都不丢。模型调用聚合之后「一事件一叶子」不再成立（几条事件合成一个
   * llm_call span），但每条事件的原文必须仍能在某个叶子的 Raw 面板里逐字找到——
   * 聚合是给人看的，取证还得看原文。
   */
  it("一条事件都不丢：每条事件的原文都在某个叶子的 raw 里", () => {
    const events = demoTraceEvents();
    const rawTexts = traceRecordsToSpans(events)
      .flatMap(leaves)
      .flatMap(span => {
        const parsed = JSON.parse(span.raw) as unknown;
        return (Array.isArray(parsed) ? parsed : [parsed]).map(item => JSON.stringify(item));
      });
    for (const event of events) {
      expect(rawTexts).toContain(JSON.stringify(event));
    }
  });

  it("缺轮次字段的事件归到最近一轮，不掉出树外", () => {
    const events = [
      { ts: "2026-08-16T11:00:00.000Z", turn: 7, kind: "turn_start", userMsg: "问题" },
      {
        ts: "2026-08-16T11:00:01.000Z",
        turn: 7,
        kind: "research_transcript",
        transcriptTurnIndex: 0,
        transcriptEntry: { kind: "assistant", turnIndex: 0, ordinal: 0, toolCalls: [] },
      },
      { ts: "2026-08-16T11:00:02.000Z", turn: 7, kind: "timing", label: "Agent 循环", elapsedMs: 120 },
    ] as unknown as TraceEvent[];

    const [root] = traceRecordsToSpans(events);
    const round0 = findByTitle(root.children ?? [], "第 0 轮 · 启动");
    expect(childTitles(round0)).toContain("耗时 · Agent 循环");
    expect(leaves(root)).toHaveLength(3);
  });
});
