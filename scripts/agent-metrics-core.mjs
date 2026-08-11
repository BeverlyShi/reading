/**
 * agent-metrics-core.mjs — Agent V2 质量哨兵仪表盘的纯解析/聚合逻辑（BEV-378 / P0-2）。
 *
 * 从 scripts/agentMetricsDashboard.mjs 抽出，供 CLI 与 eval-platform（tools/eval-platform/
 * server.mjs）双端共用。只导出结构化数据（可 JSON 序列化），不做任何文本/表格渲染——渲染分别
 * 由 CLI（stdout 文本表 + --md）与网页（index.html 哨兵视图）各自负责。
 *
 * 聚合口径（沿自一次性分析脚本 analyze_latency.py 已验证的做法，本文件用 Node 重写）：
 * - 逐行 JSON.parse，坏行/无 turn 字段计入跳过行数。
 * - 按「文件 + turn」聚合成一个 run；只统计 agent run（有 探测/研究 相关记录的），
 *   卡片提炼/翻译等独立管线不产生这些记录，天然被排除。
 * - route：task_blocked/task_failed/task_cancelled 等终态优先于 probe 决策——「刚发起
 *   investigate 但最终被 block」应归入 blocked 而非 investigate，更贴近「run 最终发生了
 *   什么」这个问题；否则按 ProbeDecision.kind（direct/investigate/clarify|restricted）分类；
 *   两者都没有时按有无「研究环」记录 / 「直接作答」耗时兜底。
 * - 无终态（缺 turn_start 或没有 task_* 终态事件）的 run 单独计数，从时延统计剔除。
 */

import * as fs from 'fs';
import * as path from 'path';

// ── 文件发现（递归，覆盖 _archived/ 等任意深度子目录）──

export function listNdjsonFiles(dir) {
  const results = [];
  function walk(d) {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.ndjson')) results.push(full);
    }
  }
  walk(dir);
  return results.sort();
}

// ── 统计小工具（近似秩百分位，沿用本仓库 investmentCoverageMetrics.ts 的口径）──

function nearestRankPercentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
}

function statsOf(vals) {
  const v = vals.filter(x => x !== null && x !== undefined).sort((a, b) => a - b);
  if (v.length === 0) return null;
  return { n: v.length, p50: nearestRankPercentile(v, 0.5), p90: nearestRankPercentile(v, 0.9), max: v[v.length - 1] };
}

/** total 为 0/空 时返回 null（沿用原 CLI fmtPct 的 '-' 语义，交由调用方各自决定展示形式）。 */
function roundPct(n, total) {
  if (!total) return null;
  return Number(((n / total) * 100).toFixed(0));
}

// ── run 解析：按「文件 + turn」聚合 ──

const TERMINAL_TYPES = new Set(['task_completed', 'task_partial', 'task_blocked', 'task_failed', 'task_cancelled']);
const PROBE_LABELS = new Set(['探测轮', '探测轮（失败）', 'Probe']);
// 'Agent 循环' 是硬切阶段 4 起生产 agent 循环的 label（见 agentV2/appEntryV2Assembly.ts
// AGENT_LOOP_TRACE_LABEL）；其余三个是历史 trace 的 label，保留以便旧归档仍能归类。
const RESEARCH_LABELS = new Set(['Agent 循环', '研究循环', 'Research', '研究督导', '研究规划']);

function isResearchLabel(label) {
  return RESEARCH_LABELS.has(label) || (label ?? '').startsWith('研究第');
}

function newRun(file, turn) {
  return {
    file, turn,
    start: null, end: null, terminal: null, blockedReasonCode: null,
    hasProbe: false, hasResearch: false, probeKind: null, directTiming: false,
    forcedClosure: false, systemSubmit: false, finalizeDest: null, hasRepair: false,
    nTurnStarted: 0, maxTurnIndex: -1, nResearchRoundV1: 0,
    researchLoopLabelCount: 0,
    events: [], // {kind:'timing'|'usage', label, ms?, promptTokens?, completionTokens?, totalTokens?, model?}
  };
}

function parseTraceFiles(files, since) {
  const runs = new Map();
  let totalLines = 0;
  let badLines = 0;

  for (const fp of files) {
    const fname = path.basename(fp);
    const lines = fs.readFileSync(fp, 'utf-8').split('\n').filter(l => l.trim());
    for (const line of lines) {
      totalLines++;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        badLines++;
        continue;
      }
      const turn = r.turn;
      if (turn === undefined || turn === null) {
        badLines++;
        continue;
      }
      if (since && r.ts && r.ts < since) continue; // 只统计该日期之后的记录（按记录 ts 判断）

      const key = `${fname}::${turn}`;
      let run = runs.get(key);
      if (!run) {
        run = newRun(fname, turn);
        runs.set(key, run);
      }

      const ts = r.ts;
      const kind = r.kind;

      if (kind === 'turn_start') {
        run.start = ts;
      } else if (kind === 'timing') {
        const label = r.label;
        const ms = r.elapsedMs;
        if (label !== undefined && ms !== undefined) {
          run.events.push({ kind: 'timing', label, ms });
          if (PROBE_LABELS.has(label)) run.hasProbe = true;
          if (isResearchLabel(label)) {
            run.hasResearch = true;
            if (label === 'Agent 循环' || label === '研究循环') run.researchLoopLabelCount++;
          }
          if (label === '直接作答') run.directTiming = true;
        }
      } else if (kind === 'usage') {
        run.events.push({
          kind: 'usage',
          label: r.label,
          promptTokens: r.promptTokens,
          completionTokens: r.completionTokens,
          totalTokens: r.totalTokens,
          model: r.model,
        });
      } else if (kind === 'probe_io') {
        run.hasProbe = true;
        const dec = r.probeDecision;
        if (dec && typeof dec === 'object') run.probeKind = dec.kind ?? run.probeKind;
      } else if (kind === 'research_transcript' || kind === 'research_round') {
        run.hasResearch = true;
        if (kind === 'research_round') {
          run.nResearchRoundV1 = Math.max(run.nResearchRoundV1, r.round ?? 0);
        }
        if (kind === 'research_transcript' && line.includes('system_forced_submit')) {
          run.systemSubmit = true;
        }
      } else if (kind === 'answer_repair_io') {
        run.hasRepair = true;
      } else if (kind === 'answer_finalize') {
        const info = r.answerFinalizeInfo;
        if (info && typeof info === 'object') run.finalizeDest = info.destination ?? run.finalizeDest;
        if (ts && (!run.end || ts > run.end)) run.end = ts;
      } else if (kind === 'agent_runtime') {
        const ev = r.runtimeEvent ?? {};
        const et = ev.type;
        if (et === 'research_forced_closure') {
          run.forcedClosure = true;
        } else if (et === 'research_turn_started') {
          run.nTurnStarted++;
          run.hasResearch = true;
          if (typeof ev.turnIndex === 'number') run.maxTurnIndex = Math.max(run.maxTurnIndex, ev.turnIndex);
        } else if (et === 'research_loop_started') {
          run.hasResearch = true;
        } else if (TERMINAL_TYPES.has(et)) {
          run.terminal = et;
          if (et === 'task_blocked') run.blockedReasonCode = ev.blocked?.reasonCode ?? null;
          if (ts && (!run.end || ts > run.end)) run.end = ts;
        }
      }
    }
  }

  return { runs, totalLines, badLines };
}

function parseTs(ts) {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

function classifyRoute(run) {
  if (run.terminal === 'task_blocked') return 'blocked';
  if (run.terminal === 'task_failed' || run.terminal === 'task_cancelled') return 'failed';
  if (run.probeKind === 'direct') return 'direct';
  if (run.probeKind === 'investigate') return 'investigate';
  if (run.probeKind === 'clarify' || run.probeKind === 'restricted') return 'clarify';
  if (run.directTiming) return 'direct';
  if (run.hasResearch) return 'investigate';
  return 'unknown';
}

function computeRounds(run) {
  let rounds = run.nTurnStarted || (run.maxTurnIndex >= 0 ? run.maxTurnIndex + 1 : 0);
  if (rounds === 0 && run.nResearchRoundV1) rounds = run.nResearchRoundV1;
  if (rounds === 0) rounds = run.researchLoopLabelCount;
  return rounds;
}

/**
 * 每个 LLM 调用先落 timing 再落 usage（同一次 withLlmTrace 调用、同一 label），二者按 label
 * 分队列先进先出配对——traceUsage 只有 usage 存在时才落盘，配对不上的 timing（如失败调用，
 * label 会带"（失败）"后缀，本就不会撞上同名 usage）留在队列里不参与「模型使用」表。
 */
function pairTimingWithUsage(run) {
  const pending = new Map(); // label -> ms 队列
  const calls = []; // {label, model, ms, completionTokens}
  for (const ev of run.events) {
    if (ev.kind === 'timing') {
      if (!pending.has(ev.label)) pending.set(ev.label, []);
      pending.get(ev.label).push(ev.ms);
    } else if (ev.kind === 'usage') {
      const queue = pending.get(ev.label);
      const ms = queue && queue.length > 0 ? queue.shift() : undefined;
      calls.push({ label: ev.label, model: ev.model, ms, completionTokens: ev.completionTokens });
    }
  }
  return calls;
}

/**
 * 主入口：离线扫描 traceDir 下全部 .ndjson（含任意深度子目录，如 _archived/），聚合出六个
 * 板块的结构化数据。since 可选（YYYY-MM-DD 或 ISO 字符串），按记录 ts 字符串比较过滤。
 *
 * @param {{ traceDir: string, since?: string | null }} args
 * @returns {Promise<{overview: object, modelUsage: object[], routing: object[], closure: object, gate: object, latency: object[]}>}
 */
export async function collectAgentMetrics({ traceDir, since = null }) {
  const files = listNdjsonFiles(traceDir);
  const { runs, totalLines, badLines } = parseTraceFiles(files, since);

  const skippedNotAgent = [];
  const skippedNoStart = [];
  const agentRuns = [];
  for (const run of runs.values()) {
    if (!(run.hasProbe || run.hasResearch)) {
      skippedNotAgent.push(run);
      continue;
    }
    if (!run.start) {
      skippedNoStart.push(run);
      continue;
    }
    agentRuns.push(run);
  }

  for (const run of agentRuns) {
    const st = parseTs(run.start);
    const en = run.end ? parseTs(run.end) : null;
    run.e2eMs = st && en && en >= st ? en.getTime() - st.getTime() : null;
    run.route = classifyRoute(run);
    run.rounds = computeRounds(run);
  }

  const noTerminalCount = agentRuns.filter(r => r.e2eMs === null).length;

  // ── 1. 总览 ──
  const starts = agentRuns.map(r => r.start).filter(Boolean).sort();
  const overview = {
    fileCount: files.length,
    totalLines,
    badLines,
    runTotal: runs.size,
    agentRunCount: agentRuns.length,
    skippedNotAgentCount: skippedNotAgent.length,
    skippedNoStartCount: skippedNoStart.length,
    noTerminalCount,
    timeRangeStart: starts.length > 0 ? starts[0] : null,
    timeRangeEnd: starts.length > 0 ? starts[starts.length - 1] : null,
  };

  // ── 2. 模型使用（按 label 分组，同 label 不同 model 分行）──
  const usageGroups = new Map(); // `${label}::${model}` -> {label, model, latencies:[], outTokens:[], calls}
  for (const run of agentRuns) {
    for (const call of pairTimingWithUsage(run)) {
      const modelKey = call.model ?? '__none__';
      const key = `${call.label}::${modelKey}`;
      let g = usageGroups.get(key);
      if (!g) {
        g = { label: call.label, model: call.model ?? null, latencies: [], outTokens: [], calls: 0 };
        usageGroups.set(key, g);
      }
      g.calls++;
      if (call.ms !== undefined) g.latencies.push(call.ms);
      if (call.completionTokens !== undefined) g.outTokens.push(call.completionTokens);
    }
  }
  const modelUsage = [...usageGroups.values()]
    .sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label))
    .map(g => {
      const lat = statsOf(g.latencies);
      const tok = statsOf(g.outTokens);
      return {
        label: g.label,
        model: g.model, // null = 存量 trace 无 model 埋点（BEV-378 新埋点）
        calls: g.calls,
        latencyP50Ms: lat?.p50 ?? null,
        latencyP90Ms: lat?.p90 ?? null,
        outputTokenP50: tok?.p50 ?? null,
      };
    });

  // ── 3. 路由分布 ──
  const routeOrder = ['direct', 'investigate', 'clarify', 'blocked', 'failed', 'unknown'];
  const routeCounts = new Map();
  for (const run of agentRuns) routeCounts.set(run.route, (routeCounts.get(run.route) ?? 0) + 1);
  const routing = routeOrder
    .filter(k => routeCounts.has(k))
    .map(k => ({ route: k, runs: routeCounts.get(k), pct: roundPct(routeCounts.get(k), agentRuns.length) }));

  // ── 4. 收口健康 ──
  const researchRuns = agentRuns.filter(r => r.route === 'investigate' && r.rounds > 0);
  const roundsStats = statsOf(researchRuns.map(r => r.rounds));
  const histMap = new Map();
  for (const r of researchRuns) {
    const bucket = r.rounds >= 10 ? '10+' : String(r.rounds);
    histMap.set(bucket, (histMap.get(bucket) ?? 0) + 1);
  }
  const histogram = [...histMap.entries()]
    .sort((a, b) => (a[0] === '10+' ? 1 : b[0] === '10+' ? -1 : Number(a[0]) - Number(b[0])))
    .map(([rounds, count]) => ({ rounds, count }));
  const forcedCount = researchRuns.filter(r => r.forcedClosure).length;
  const systemSubmitCount = researchRuns.filter(r => r.systemSubmit).length;
  const closure = {
    researchRunCount: researchRuns.length,
    roundsP50: roundsStats?.p50 ?? null,
    roundsP90: roundsStats?.p90 ?? null,
    roundsMax: roundsStats?.max ?? null,
    histogram,
    forcedClosureRuns: forcedCount,
    forcedClosurePct: roundPct(forcedCount, researchRuns.length),
    systemSubmitRuns: systemSubmitCount,
    systemSubmitPct: roundPct(systemSubmitCount, researchRuns.length),
  };

  // ── 5. 闸门健康 ──
  const withFinalize = agentRuns.filter(r => r.finalizeDest !== null);
  const fallbackCount = withFinalize.filter(r => r.finalizeDest === 'fallback').length;
  const salvageCount = withFinalize.filter(r => r.finalizeDest === 'salvage').length;
  const investigateRuns = agentRuns.filter(r => r.route === 'investigate');
  const repairCount = investigateRuns.filter(r => r.hasRepair).length;
  const blockedRuns = agentRuns.filter(r => r.route === 'blocked');
  const blockedReasonCounts = new Map();
  for (const r of blockedRuns) {
    const reason = r.blockedReasonCode ?? '未知';
    blockedReasonCounts.set(reason, (blockedReasonCounts.get(reason) ?? 0) + 1);
  }
  const gate = {
    withFinalizeCount: withFinalize.length,
    fallbackCount,
    fallbackPct: roundPct(fallbackCount, withFinalize.length),
    salvageCount,
    salvagePct: roundPct(salvageCount, withFinalize.length),
    fallbackSalvagePct: roundPct(fallbackCount + salvageCount, withFinalize.length),
    repairCount,
    repairPct: roundPct(repairCount, investigateRuns.length),
    investigateRunCount: investigateRuns.length,
    blockedCount: blockedRuns.length,
    blockedReasons: [...blockedReasonCounts.entries()].map(([reasonCode, count]) => ({ reasonCode, count })),
  };

  // ── 6. 端到端时延（turn_start → 终态）──
  const withE2e = agentRuns.filter(r => r.e2eMs !== null);
  const researchE2e = withE2e.filter(r => r.route !== 'direct' && r.route !== 'clarify');
  const directE2e = withE2e.filter(r => r.route === 'direct');
  const latency = [
    ['all', withE2e],
    ['research', researchE2e],
    ['direct', directE2e],
  ].map(([scope, list]) => {
    const s = statsOf(list.map(r => r.e2eMs));
    return { scope, samples: list.length, p50Ms: s?.p50 ?? null, p90Ms: s?.p90 ?? null, maxMs: s?.max ?? null };
  });

  return { overview, modelUsage, routing, closure, gate, latency };
}
