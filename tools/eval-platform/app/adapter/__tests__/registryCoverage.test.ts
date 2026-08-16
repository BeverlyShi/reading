import type { TraceSpan } from "@evilmartians/agent-prism-types";
import { describe, expect, it } from "vitest";

import type { TraceEvent } from "../conventions";
import { allFixtureEvents, coverageTraceEvents, demoTraceEvents } from "../fixtures";
import { eventVariant, SPAN_REGISTRY, type EvidenceAliasMap } from "../registry";
import { traceRecordsToSpans } from "../traceRecordsToSpans";

function leaves(span: TraceSpan): TraceSpan[] {
  return span.children ? span.children.flatMap(leaves) : [span];
}

function findByTitle(spans: TraceSpan[], title: string): TraceSpan {
  const found = spans.find(span => span.title === title);
  if (!found) throw new Error(`没找到标题为「${title}」的 span，实到：${spans.map(s => s.title).join(" / ")}`);
  return found;
}

/** 一条事件命中注册表的哪个 key（口径必须与 registry.lookupDecoration 一致） */
function registryKeyOf(ev: TraceEvent): string | undefined {
  const kind = typeof ev.kind === "string" ? ev.kind : undefined;
  if (!kind) return undefined;
  const variant = eventVariant(ev);
  if (variant && SPAN_REGISTRY[`${kind}:${variant}`]) return `${kind}:${variant}`;
  return SPAN_REGISTRY[kind] ? kind : undefined;
}

function textOf(value: string | undefined): string {
  return (value ?? "").trim();
}

/**
 * 承诺锁（registry.ts 规矩 2）：**凡是底层数据里能找到输入/输出的环节，都要接到 In/Out 面板上**。
 *
 * 这条测试从此约束所有未来新增的条目：注册表加一条却不给 In/Out，或者 fixture 里没有对应
 * 样例，这里立刻红。红了不是改测试，是把 In/Out 补上——挑几类重点渲染，正是旧平台
 * 「其余环节只能翻 Raw」的病根。
 */
describe("In/Out 全覆盖不变量", () => {
  const events = allFixtureEvents();
  const spans = traceRecordsToSpans(events);
  const allLeaves = spans.flatMap(leaves);

  it("注册表每个条目都有 fixture 覆盖", () => {
    const covered = new Set(events.map(registryKeyOf).filter((key): key is string => key !== undefined));
    const missing = Object.keys(SPAN_REGISTRY).filter(key => !covered.has(key));
    expect(missing, `这些注册表条目还没有 fixture 样例：${missing.join("、")}`).toEqual([]);
  });

  it("每个叶子节点的 input / output 至少一侧非空", () => {
    const blank = allLeaves.filter(span => textOf(span.input) === "" && textOf(span.output) === "");
    expect(blank.map(span => span.title), "这些节点两侧都空，面板上什么都看不到").toEqual([]);
  });

  it("空侧只能是缺省（undefined），不能是空串或纯空白", () => {
    const bad = allLeaves.filter(
      span =>
        (span.input !== undefined && span.input.trim() === "") ||
        (span.output !== undefined && span.output.trim() === ""),
    );
    expect(bad.map(span => span.title)).toEqual([]);
  });

  it("两侧都没有数据的事件（纯计时/纯计数）在 output 里挑明原因，不留空白面板", () => {
    const timing = findByTitle(allLeaves, "耗时 · 覆盖 · 模型调用");
    expect(timing.output).toContain("纯计时打点");
    expect(timing.output).toContain("无输入输出");

    const turnStarted = findByTitle(allLeaves, "研究轮开始 · 第 1 轮");
    expect(turnStarted.output).toContain("纯序号打点");

    const taskStarted = findByTitle(allLeaves, "任务启动");
    expect(taskStarted.input).toContain("run-3");
    expect(taskStarted.output).toContain("只带关联键");
  });

  it("没登记的 kind / runtime type 仍有输出：兜底层与 agent_runtime 基座条目各兜一头", () => {
    const unknownKind = findByTitle(allLeaves, "some_future_kind · 未来的新埋点");
    expect(unknownKind.type).toBe("unknown");
    expect(JSON.parse(unknownKind.raw)).toMatchObject({ futureField: "只有 Raw 面板兜得住" });

    const unknownRuntime = findByTitle(allLeaves, "运行时 · future_runtime_type");
    expect(unknownRuntime.output).toContain("somethingNew");
  });
});

describe("补齐后的 In/Out：几处最该看清的环节", () => {
  const coverageSpans = traceRecordsToSpans(coverageTraceEvents());
  const coverageLeaves = coverageSpans.flatMap(leaves);

  it("检索的输出是完整命中列表，不是「命中数 + 首条」", () => {
    const retrieval = findByTitle(coverageLeaves, "检索");
    expect(retrieval.input).toContain("时间成本 机会成本");
    expect(retrieval.input).toContain("查询语言：zh");
    expect(retrieval.input).toContain("范围：跨书");
    expect(retrieval.output).toContain("命中：2 条");
    expect(retrieval.output).toContain("第 1 条");
    expect(retrieval.output).toContain("第 2 条");
    expect(retrieval.output).toContain("唯一无法回购的存货");
    expect(retrieval.output).toContain("机会成本这个词在书里只出现过两次");
    expect(retrieval.output).toContain("命中来源：vector、bm25");
    expect(retrieval.output).toContain("精排降级：是");
  });

  it("记账单把 dropped_budget / filtered_scope / filtered_untrusted 三档分开列", () => {
    const manifest = findByTitle(coverageLeaves, "起始上下文记账单");
    expect(manifest.input).toContain("上限 24000 token");
    expect(manifest.input).toContain("候选片段：5 段");
    expect(manifest.output).toContain("【进了 prompt】2 段");
    expect(manifest.output).toContain("【相关，但这一轮装不下（预算砍的）】1 段");
    expect(manifest.output).toContain("【按本轮范围判定不相关（scope 未命中 / 环境已切换）】1 段");
    expect(manifest.output).toContain("【没通过可信度校验（问题在摘要写入侧，与范围无关）】1 段");
    // 信不过的那一档比「装不下」严重：折叠着也要能看出这棵树有问题。
    expect(manifest.status).toBe("error");
  });

  it("开局冻结：范围解析的软硬边界、探测环的输入输出都摆开", () => {
    const scope = findByTitle(coverageLeaves, "范围解析 · current_environment");
    expect(scope.input).toContain("指名资源：tp_time");
    expect(scope.output).toContain("可搜范围（硬边界）：3 本书 · 允许联网");
    expect(scope.output).toContain("建议优先搜（软偏好）：2 本");
    expect(scope.output).toContain("验真丢弃的 id：bk_ghost");
    expect(scope.status).toBe("warning");

    const probe = findByTitle(coverageLeaves, "探测环");
    expect(probe.input).toContain("本轮用户消息");
    expect(probe.input).toContain("第三章 · 时间的价格");
    expect(probe.output).toContain("needResearch");
  });

  it("联网、拆解、终局这些环节各自的 In/Out 都接上了", () => {
    const search = findByTitle(coverageLeaves, "联网搜索 · tavily");
    expect(search.input).toContain("服务商：tavily");
    expect(search.output).toContain("结果数：4");
    expect(search.status).toBe("warning");

    const read = findByTitle(coverageLeaves, "网页读取");
    expect(read.input).toContain("https://example.test/opportunity-cost");
    expect(read.output).toContain("截断：是");

    const plan = findByTitle(coverageLeaves, "拆解清单 · 第 1 轮");
    expect(plan.output).toContain("q3-1");
    expect(plan.output).toContain("缺：缺原文出处");

    const final = findByTitle(coverageLeaves, "循环终局 · answer");
    expect(final.output).toContain("3 轮");
    expect(final.output).toContain("9840 token");
  });
});

describe("工具调用配对：工具结果的输入侧就是那次调用", () => {
  it("toolUseId 对不上时按「轮次 + 工具名」兜底配对，参数全量展开", () => {
    const spans = traceRecordsToSpans(coverageTraceEvents()).flatMap(leaves);
    const result = findByTitle(spans, "工具结果 · 第 0 轮");
    expect(result.input).toContain("search_book");
    expect(result.input).toContain('"query": "时间成本"');
    expect(result.input).toContain('"bookId": "bk_a"');
  });

  it("同轮 assistant 记录缺失时注明「未找到对应调用」，不留空输入", () => {
    const events = [
      { ts: "2026-08-16T16:00:00.000Z", turn: 9, kind: "turn_start", userMsg: "问题" },
      {
        ts: "2026-08-16T16:00:01.000Z",
        turn: 9,
        kind: "research_transcript",
        transcriptTurnIndex: 0,
        transcriptEntry: { kind: "tool_result", turnIndex: 0, ordinal: 1, toolUseId: "tu-orphan", content: "结果" },
      },
    ] as unknown as TraceEvent[];

    const result = findByTitle(traceRecordsToSpans(events).flatMap(leaves), "工具结果 · 第 0 轮");
    expect(result.input).toContain("未找到对应调用");
    expect(result.input).toContain("tu-orphan");
  });
});

describe("src_N 别名解析：把一串编号还原成摘录原文", () => {
  const aliasMap: EvidenceAliasMap = {
    src_1: {
      snippet: "他把时间称作唯一无法回购的存货。",
      sourceFacts: { bookTitle: "A 书", chapterTitle: "第三章", locator: "p.87" },
      sourceType: "book",
      citable: true,
    },
    src_2: {
      snippet: "机会成本这个词在书里只出现过两次。",
      sourceFacts: { domain: "example.test", url: "https://example.test/x" },
      sourceType: "web",
      citable: true,
    },
  };

  function toolResultWith(aliases: Record<string, EvidenceAliasMap>): TraceSpan {
    const spans = traceRecordsToSpans(coverageTraceEvents(), { aliasesBySession: aliases });
    return findByTitle(spans.flatMap(leaves), "工具结果 · 第 0 轮");
  }

  it("有映射时逐条展开成「src_N：摘录（出处）」", () => {
    const result = toolResultWith({ "rs-3": aliasMap });
    expect(result.output).toContain("证据别名原文：");
    expect(result.output).toContain("src_1：他把时间称作唯一无法回购的存货。（A 书 · 第三章 · p.87）");
    expect(result.output).toContain("src_2：机会成本这个词在书里只出现过两次。（example.test）");
  });

  it("映射为空（会话记录已清理）时保持原文并注明原因，不留一串悬空编号", () => {
    const result = toolResultWith({ "rs-3": {} });
    expect(result.output).toContain("src_1、src_2");
    expect(result.output).toContain("别名原文不可用（会话记录已清理");
  });

  it("压根没拉过映射时同样降级，不炸", () => {
    const result = toolResultWith({});
    expect(result.output).toContain("别名原文不可用");
  });

  it("别名册按 researchSessionId 取，不跨会话串", () => {
    const result = toolResultWith({ "rs-别的会话": aliasMap });
    expect(result.output).toContain("别名原文不可用");
  });
});

describe("清单树与故事树各司其职", () => {
  it("示例页签用的是两份合起来的事件流", () => {
    expect(allFixtureEvents()).toHaveLength(demoTraceEvents().length + coverageTraceEvents().length);
  });

  it("一条事件都不丢：清单树里每条事件的原文都在某个叶子的 raw 里", () => {
    const events = coverageTraceEvents();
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
});
