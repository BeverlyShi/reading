#!/usr/bin/env node
/**
 * agentMetricsDashboard.mjs — Agent V2 质量哨兵仪表盘（BEV-378）
 *
 * 离线扫描 chat-trace NDJSON（dev-logs/chat-trace，含 _archived/），聚合出「模型使用 / 路由
 * 分布 / 收口健康 / 闸门健康 / 端到端时延」几张表，供提档/降档决策提供数据依据。纯 Node
 * stdlib，无第三方依赖。
 *
 * 用法：
 *   node scripts/agentMetricsDashboard.mjs [--dir <trace目录>] [--since <ISO日期>] [--md <输出路径>]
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
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';

// ── CLI 参数 ──

const DEFAULT_DIR = path.join(
  os.homedir(),
  'Library/Application Support/com.tauri-app.reading-sby/dev-logs/chat-trace',
);

function parseArgs(argv) {
  const args = { dir: DEFAULT_DIR, since: null, md: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') args.dir = argv[++i];
    else if (a === '--since') args.since = argv[++i];
    else if (a === '--md') args.md = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

// ── 文件发现（递归，覆盖 _archived/ 等任意深度子目录）──

function listNdjsonFiles(dir) {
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

async function readLines(filePath) {
  const lines = [];
  const rl = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim()) lines.push(line);
  }
  return lines;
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

function fmtMs(ms) {
  if (ms === null || ms === undefined) return '-';
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtTok(t) {
  return t === null || t === undefined ? '-' : String(Math.round(t));
}

function fmtPct(n, total) {
  if (!total) return '-';
  return `${((n / total) * 100).toFixed(0)}%`;
}

// ── run 解析：按「文件 + turn」聚合 ──

const TERMINAL_TYPES = new Set(['task_completed', 'task_partial', 'task_blocked', 'task_failed', 'task_cancelled']);
const PROBE_LABELS = new Set(['探测轮', '探测轮（失败）', 'Probe']);
const RESEARCH_LABELS = new Set(['研究循环', 'Research', '研究督导', '研究规划']);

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
            if (label === '研究循环') run.researchLoopLabelCount++;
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

// ── 文本 / Markdown 双输出表格渲染 ──

function displayWidth(str) {
  let w = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0);
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}

function padDisplay(str, width) {
  const s = String(str);
  return s + ' '.repeat(Math.max(0, width - displayWidth(s)));
}

class Report {
  constructor() {
    this.textLines = [];
    this.mdLines = [];
  }

  section(title, headers, rows, note) {
    // stdout：对齐文本表格
    this.textLines.push('');
    this.textLines.push(`## ${title}`);
    const widths = headers.map((h, i) => Math.max(displayWidth(h), ...rows.map(r => displayWidth(String(r[i])))));
    this.textLines.push(headers.map((h, i) => padDisplay(h, widths[i])).join('  '));
    this.textLines.push(widths.map(w => '-'.repeat(w)).join('  '));
    for (const row of rows) {
      this.textLines.push(row.map((c, i) => padDisplay(c, widths[i])).join('  '));
    }
    if (note) this.textLines.push(`（${note}）`);

    // markdown：管道表格
    this.mdLines.push('');
    this.mdLines.push(`## ${title}`);
    this.mdLines.push('');
    this.mdLines.push(`| ${headers.join(' | ')} |`);
    this.mdLines.push(`|${headers.map(() => '---').join('|')}|`);
    for (const row of rows) {
      this.mdLines.push(`| ${row.join(' | ')} |`);
    }
    if (note) {
      this.mdLines.push('');
      this.mdLines.push(`> ${note}`);
    }
  }

  title(t) {
    this.textLines.push(t);
    this.textLines.push('='.repeat(displayWidth(t)));
    this.mdLines.push(`# ${t}`);
  }
}

// ── 主流程 ──

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node scripts/agentMetricsDashboard.mjs [--dir <trace目录>] [--since <ISO日期>] [--md <输出md路径>]');
    process.exit(0);
  }

  const files = listNdjsonFiles(args.dir);
  const { runs, totalLines, badLines } = parseTraceFiles(files, args.since);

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

  const report = new Report();
  report.title('Agent 质量哨兵仪表盘（BEV-378）');
  report.textLines.push(`生成时间：${new Date().toISOString()}`);
  report.textLines.push(`trace 目录：${args.dir}${args.since ? ` · --since ${args.since}` : ''}`);
  report.mdLines.push('', `生成时间：${new Date().toISOString()}`, '', `trace 目录：\`${args.dir}\`${args.since ? ` · \`--since ${args.since}\`` : ''}`);

  // ── 1. 总览 ──
  const starts = agentRuns.map(r => r.start).filter(Boolean).sort();
  const timeRange = starts.length > 0 ? `${starts[0]} ~ ${starts[starts.length - 1]}` : '-';
  report.section(
    '1. 总览',
    ['指标', '数值'],
    [
      ['文件数', String(files.length)],
      ['总行数', String(totalLines)],
      ['跳过行数（解析失败/缺 turn）', String(badLines)],
      ['run 总数（按 文件+turn 聚合）', String(runs.size)],
      ['agent run 数', String(agentRuns.length)],
      ['非 agent run 数（无探测/研究记录，如卡片提炼/翻译等独立管线）', String(skippedNotAgent.length)],
      ['缺 turn_start 剔除数', String(skippedNoStart.length)],
      ['无终态 run 数（计入 agent run，时延统计已剔除）', String(noTerminalCount)],
      ['时间范围（agent run 起始 ts）', timeRange],
    ],
    'agent run = 含探测（probe_io/探测轮）或研究环记录的 run；跳过行数不含 --since 过滤掉的行',
  );

  // ── 2. 模型使用（本次需求重点）──
  const usageGroups = new Map(); // `${label}::${model}` -> {label, model, latencies:[], outTokens:[]}
  for (const run of agentRuns) {
    for (const call of pairTimingWithUsage(run)) {
      const modelKey = call.model ?? '未记录';
      const key = `${call.label}::${modelKey}`;
      let g = usageGroups.get(key);
      if (!g) {
        g = { label: call.label, model: modelKey, latencies: [], outTokens: [], calls: 0 };
        usageGroups.set(key, g);
      }
      g.calls++;
      if (call.ms !== undefined) g.latencies.push(call.ms);
      if (call.completionTokens !== undefined) g.outTokens.push(call.completionTokens);
    }
  }
  const usageRows = [...usageGroups.values()]
    .sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label))
    .map(g => {
      const lat = statsOf(g.latencies);
      const tok = statsOf(g.outTokens);
      return [g.label, g.model, String(g.calls), fmtMs(lat?.p50), fmtMs(lat?.p90), fmtTok(tok?.p50)];
    });
  report.section(
    '2. 模型使用（按 label 分组，同 label 不同 model 分行）',
    ['label', '模型', '调用次数', '延迟 p50', '延迟 p90', '输出 token p50'],
    usageRows,
    'model 为新埋点（BEV-378）；存量 trace 无该字段时显示"未记录"；延迟按同 label 下 timing/usage 先进先出配对得出',
  );

  // ── 3. 路由分布 ──
  const routeOrder = ['direct', 'investigate', 'clarify', 'blocked', 'failed', 'unknown'];
  const routeLabel = { direct: 'direct', investigate: 'investigate', clarify: 'clarify(decision)', blocked: 'blocked', failed: 'failed', unknown: 'unknown' };
  const routeCounts = new Map();
  for (const run of agentRuns) routeCounts.set(run.route, (routeCounts.get(run.route) ?? 0) + 1);
  const routeRows = routeOrder
    .filter(k => routeCounts.has(k))
    .map(k => [routeLabel[k], String(routeCounts.get(k)), fmtPct(routeCounts.get(k), agentRuns.length)]);
  report.section(
    '3. 路由分布',
    ['路由', 'run 数', '占比'],
    routeRows,
    `分母为全部 agent run（n=${agentRuns.length}）；blocked/failed 判定优先于 probe 决策——run 最终被拦截/失败时归入对应桶，即使探测阶段判过 investigate`,
  );

  // ── 4. 收口健康 ──
  const researchRuns = agentRuns.filter(r => r.route === 'investigate' && r.rounds > 0);
  const roundsStats = statsOf(researchRuns.map(r => r.rounds));
  const hist = new Map();
  for (const r of researchRuns) {
    const bucket = r.rounds >= 10 ? '10+' : String(r.rounds);
    hist.set(bucket, (hist.get(bucket) ?? 0) + 1);
  }
  const histStr = [...hist.entries()]
    .sort((a, b) => (a[0] === '10+' ? 1 : b[0] === '10+' ? -1 : Number(a[0]) - Number(b[0])))
    .map(([k, v]) => `${k}轮:${v}`)
    .join(' · ') || '-';
  const forcedCount = researchRuns.filter(r => r.forcedClosure).length;
  const systemSubmitCount = researchRuns.filter(r => r.systemSubmit).length;
  report.section(
    '4. 收口健康',
    ['指标', '数值'],
    [
      ['research run 数（route=investigate 且 轮数>0）', String(researchRuns.length)],
      ['研究环轮数 p50', String(roundsStats?.p50 ?? '-')],
      ['研究环轮数 p90', String(roundsStats?.p90 ?? '-')],
      ['研究环轮数 max', String(roundsStats?.max ?? '-')],
      ['轮数直方图', histStr],
      ['强制收口 run 数（占比）', `${forcedCount}（${fmtPct(forcedCount, researchRuns.length)}）`],
      ['系统代提交 run 数（占比）', `${systemSubmitCount}（${fmtPct(systemSubmitCount, researchRuns.length)}）`],
    ],
    '强制收口=agent_runtime research_forced_closure；系统代提交=research_transcript 里 toolUseId=system_forced_submit 的代提交',
  );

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
  const blockedDetail = [...blockedReasonCounts.entries()].map(([k, v]) => `${k}:${v}`).join(' · ') || '-';
  report.section(
    '5. 闸门健康',
    ['指标', '数值'],
    [
      ['有终局记录的 run 数（分母）', String(withFinalize.length)],
      ['fallback 终局数（占比）', `${fallbackCount}（${fmtPct(fallbackCount, withFinalize.length)}）`],
      ['salvage 终局数（占比）', `${salvageCount}（${fmtPct(salvageCount, withFinalize.length)}）`],
      ['fallback+salvage 合计占比', fmtPct(fallbackCount + salvageCount, withFinalize.length)],
      ['repair 触发 run 数（占比，分母=investigate 路由）', `${repairCount}（${fmtPct(repairCount, investigateRuns.length)}）`],
      ['blocked run 数（reasonCode 明细）', `${blockedRuns.length}（${blockedDetail}）`],
    ],
    'finalize/fallback/salvage 取自 answerActorsV2 answer_finalize 记录；repair 取自 answer_repair_io 是否出现过',
  );

  // ── 6. 端到端时延 ──
  const withE2e = agentRuns.filter(r => r.e2eMs !== null);
  const researchE2e = withE2e.filter(r => r.route !== 'direct' && r.route !== 'clarify');
  const directE2e = withE2e.filter(r => r.route === 'direct');
  const e2eRows = [
    ['全部 run', withE2e.length, statsOf(withE2e.map(r => r.e2eMs))],
    ['research 路由（含 investigate/blocked/failed）', researchE2e.length, statsOf(researchE2e.map(r => r.e2eMs))],
    ['direct 路由', directE2e.length, statsOf(directE2e.map(r => r.e2eMs))],
  ].map(([name, n, s]) => [name, String(n), fmtMs(s?.p50), fmtMs(s?.p90), fmtMs(s?.max)]);
  report.section(
    '6. 端到端时延（turn_start → 终态）',
    ['口径', '样本数', 'p50', 'p90', 'max'],
    e2eRows,
    '时延仅含有终态的 run（无终态已剔除，见「总览」）',
  );

  const textOutput = report.textLines.join('\n');
  console.log(textOutput);

  if (args.md) {
    fs.writeFileSync(args.md, report.mdLines.join('\n') + '\n', 'utf-8');
    console.log(`\n[已写入] ${args.md}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
