#!/usr/bin/env node
/**
 * agentMetricsDashboard.mjs — Agent V2 质量哨兵仪表盘（BEV-378 / P0-2）
 *
 * 薄壳 CLI：调 scripts/agent-metrics-core.mjs 的 collectAgentMetrics 拿结构化数据，本文件只
 * 负责 stdout 文本表格与 --md 渲染（解析/聚合逻辑见 core，双端共用——同一份数据也喂给
 * tools/eval-platform 的「哨兵」视图）。
 *
 * 用法：
 *   node scripts/agentMetricsDashboard.mjs [--dir <trace目录>] [--since <ISO日期>] [--md <输出路径>]
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectAgentMetrics } from './agent-metrics-core.mjs';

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

// ── 格式化小工具 ──

function fmtMs(ms) {
  if (ms === null || ms === undefined) return '-';
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtTok(t) {
  return t === null || t === undefined ? '-' : String(Math.round(t));
}

function fmtPct(pct) {
  return pct === null || pct === undefined ? '-' : `${pct}%`;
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

const ROUTE_LABEL = { direct: 'direct', investigate: 'investigate', clarify: 'clarify(decision)', blocked: 'blocked', failed: 'failed', unknown: 'unknown' };
const LATENCY_SCOPE_LABEL = { all: '全部 run', research: 'research 路由（含 investigate/blocked/failed）', direct: 'direct 路由' };

// ── 主流程 ──

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node scripts/agentMetricsDashboard.mjs [--dir <trace目录>] [--since <ISO日期>] [--md <输出md路径>]');
    process.exit(0);
  }

  const metrics = await collectAgentMetrics({ traceDir: args.dir, since: args.since });
  const { overview, modelUsage, routing, closure, gate, latency } = metrics;

  const report = new Report();
  report.title('Agent 质量哨兵仪表盘（BEV-378）');
  report.textLines.push(`生成时间：${new Date().toISOString()}`);
  report.textLines.push(`trace 目录：${args.dir}${args.since ? ` · --since ${args.since}` : ''}`);
  report.mdLines.push('', `生成时间：${new Date().toISOString()}`, '', `trace 目录：\`${args.dir}\`${args.since ? ` · \`--since ${args.since}\`` : ''}`);

  // ── 1. 总览 ──
  const timeRange = overview.timeRangeStart ? `${overview.timeRangeStart} ~ ${overview.timeRangeEnd}` : '-';
  report.section(
    '1. 总览',
    ['指标', '数值'],
    [
      ['文件数', String(overview.fileCount)],
      ['总行数', String(overview.totalLines)],
      ['跳过行数（解析失败/缺 turn）', String(overview.badLines)],
      ['run 总数（按 文件+turn 聚合）', String(overview.runTotal)],
      ['agent run 数', String(overview.agentRunCount)],
      ['非 agent run 数（无探测/研究记录，如卡片提炼/翻译等独立管线）', String(overview.skippedNotAgentCount)],
      ['缺 turn_start 剔除数', String(overview.skippedNoStartCount)],
      ['无终态 run 数（计入 agent run，时延统计已剔除）', String(overview.noTerminalCount)],
      ['时间范围（agent run 起始 ts）', timeRange],
    ],
    'agent run = 含探测（probe_io/探测轮）或研究环记录的 run；跳过行数不含 --since 过滤掉的行',
  );

  // ── 2. 模型使用 ──
  const usageRows = modelUsage.map(g => [
    g.label, g.model ?? '未记录', String(g.calls), fmtMs(g.latencyP50Ms), fmtMs(g.latencyP90Ms), fmtTok(g.outputTokenP50),
  ]);
  report.section(
    '2. 模型使用（按 label 分组，同 label 不同 model 分行）',
    ['label', '模型', '调用次数', '延迟 p50', '延迟 p90', '输出 token p50'],
    usageRows,
    'model 为新埋点（BEV-378）；存量 trace 无该字段时显示"未记录"；延迟按同 label 下 timing/usage 先进先出配对得出',
  );

  // ── 3. 路由分布 ──
  const routeRows = routing.map(r => [ROUTE_LABEL[r.route] ?? r.route, String(r.runs), fmtPct(r.pct)]);
  report.section(
    '3. 路由分布',
    ['路由', 'run 数', '占比'],
    routeRows,
    `分母为全部 agent run（n=${overview.agentRunCount}）；blocked/failed 判定优先于 probe 决策——run 最终被拦截/失败时归入对应桶，即使探测阶段判过 investigate`,
  );

  // ── 4. 收口健康 ──
  const histStr = closure.histogram.map(h => `${h.rounds}轮:${h.count}`).join(' · ') || '-';
  report.section(
    '4. 收口健康',
    ['指标', '数值'],
    [
      ['research run 数（route=investigate 且 轮数>0）', String(closure.researchRunCount)],
      ['研究环轮数 p50', String(closure.roundsP50 ?? '-')],
      ['研究环轮数 p90', String(closure.roundsP90 ?? '-')],
      ['研究环轮数 max', String(closure.roundsMax ?? '-')],
      ['轮数直方图', histStr],
      ['强制收口 run 数（占比）', `${closure.forcedClosureRuns}（${fmtPct(closure.forcedClosurePct)}）`],
      ['系统代提交 run 数（占比）', `${closure.systemSubmitRuns}（${fmtPct(closure.systemSubmitPct)}）`],
    ],
    '强制收口=agent_runtime research_forced_closure；系统代提交=research_transcript 里 toolUseId=system_forced_submit 的代提交',
  );

  // ── 5. 闸门健康 ──
  const blockedDetail = gate.blockedReasons.map(b => `${b.reasonCode}:${b.count}`).join(' · ') || '-';
  report.section(
    '5. 闸门健康',
    ['指标', '数值'],
    [
      ['有终局记录的 run 数（分母）', String(gate.withFinalizeCount)],
      ['fallback 终局数（占比）', `${gate.fallbackCount}（${fmtPct(gate.fallbackPct)}）`],
      ['salvage 终局数（占比）', `${gate.salvageCount}（${fmtPct(gate.salvagePct)}）`],
      ['fallback+salvage 合计占比', fmtPct(gate.fallbackSalvagePct)],
      ['repair 触发 run 数（占比，分母=investigate 路由）', `${gate.repairCount}（${fmtPct(gate.repairPct)}）`],
      ['blocked run 数（reasonCode 明细）', `${gate.blockedCount}（${blockedDetail}）`],
    ],
    'finalize/fallback/salvage 取自 answerActorsV2 answer_finalize 记录；repair 取自 answer_repair_io 是否出现过',
  );

  // ── 6. 端到端时延 ──
  const e2eRows = latency.map(l => [LATENCY_SCOPE_LABEL[l.scope] ?? l.scope, String(l.samples), fmtMs(l.p50Ms), fmtMs(l.p90Ms), fmtMs(l.maxMs)]);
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
