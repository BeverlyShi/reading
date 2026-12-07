/**
 * 每晚性能报告（.github/workflows/perf-nightly.yml 用）：把这次 `pnpm perf` 的结果和前几次比，写成 Markdown。
 *
 *   node .github/scripts/perf-nightly-report.mjs --current <这次的结果 json> --history <目录> [--out <md>] [--window 7] [--threshold 0.2]
 *
 * --history 目录下（可多层）每个 *.json 是以前某次 `scripts/perf/.results/<时间>.json`。
 * 每个指标拿这次的值和「前 7 次的中位数」比，所有指标都是越小越好，差 20% 以上标红。
 * GitHub 的托管机器 CPU 型号不固定，同型号的历史够 3 次就只和同型号比，不够再混着比（报告里写明）。
 *
 * 输出：Markdown 写进 --out（没给就打到标准输出）；每个标红的指标在标准输出另打一行 `::warning::`（运行页上能直接看到）。
 * 只报告不拦：标红时退出码仍是 0。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const CURRENT = opt('current');
const HISTORY = opt('history');
const OUT = opt('out');
const WINDOW = Number(opt('window', 7));
const THRESHOLD = Number(opt('threshold', 0.2));
const MIN_SAME_CPU = 3;
/** 历史少于这么多次时只列数字不标红：托管机器噪声大（实测同一份代码前后两次，PDF 365→667ms），一两次的「中位数」没意义 */
const MIN_HISTORY = 3;

async function jsonFiles(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await jsonFiles(p)));
    else if (e.name.endsWith('.json')) out.push(p);
  }
  return out;
}

const median = xs => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = x => (x == null || Number.isNaN(x) ? '—' : String(Math.round(x * 10) / 10));
const valueOf = (run, k) => {
  const v = run.results?.[k]?.value;
  return typeof v === 'number' && !Number.isNaN(v) ? v : null;
};

/** 比较一次结果与历史，返回 { rows, regressions, basis } —— 单独导出给测试用 */
export function compare(current, history, { window = WINDOW, threshold = THRESHOLD } = {}) {
  const older = history
    .filter(h => h.meta?.at && h.meta.at < current.meta.at)
    .sort((a, b) => b.meta.at.localeCompare(a.meta.at));
  const sameCpu = older.filter(h => h.meta.cpu === current.meta.cpu);
  const pool = (sameCpu.length >= MIN_SAME_CPU ? sameCpu : older).slice(0, window);
  const basis = { n: pool.length, sameCpu: sameCpu.length >= MIN_SAME_CPU, commits: pool.map(h => h.meta.commit) };

  const rows = [];
  const regressions = [];
  for (const [k, b] of Object.entries(current.budgets ?? {})) {
    const v = valueOf(current, k);
    const past = pool.map(h => valueOf(h, k)).filter(x => x != null);
    const base = past.length ? median(past) : null;
    const budget = current.meta.xvfb && b.xvfbBudget != null ? b.xvfbBudget : b.budget;
    let delta = null;
    let red = false;
    if (v != null && base != null && past.length >= MIN_HISTORY) {
      if (base > 0) {
        delta = (v - base) / base;
        red = delta > threshold;
      } else {
        // 基线是 0（长任务次数）：这次只要有就算变差
        red = v > 0;
      }
    }
    if (red) regressions.push({ key: k, label: b.label, value: v, base, delta });
    rows.push({ key: k, label: b.label, value: v, base, delta, red, budget, overBudget: v != null && budget != null && v > budget });
  }
  return { rows, regressions, basis };
}

export function toMarkdown(current, { rows, regressions, basis }) {
  const m = current.meta;
  const lines = [];
  lines.push(`## 每晚性能报告 · ${m.commit} · ${m.at.slice(0, 10)}`);
  lines.push('');
  lines.push(`机器：${m.cpu}（${m.cpus} 核，${m.memGB}GB）${m.xvfb ? '，xvfb 软件渲染' : ''}；每个场景 ${m.rounds} 轮。`);
  if (!basis.n) {
    lines.push('', '还没有可比的历史（前几次运行没留下结果），这次只记数字，从下次开始比较。');
  } else if (basis.n < MIN_HISTORY) {
    lines.push('', `历史只有 ${basis.n} 次，不到 ${MIN_HISTORY} 次不标红（托管机器噪声大），先列出前几次的中位数作参考。`);
  } else {
    lines.push(
      `对比：前 ${basis.n} 次的中位数（${basis.sameCpu ? '只取同型号 CPU 的运行' : '同型号 CPU 的历史不足 3 次，混着不同机器比，数字只看量级'}）。` +
      `比中位数慢 ${Math.round(THRESHOLD * 100)}% 以上标 🔴。`,
    );
  }
  lines.push('', regressions.length
    ? `**🔴 ${regressions.length} 项比前几次慢了 ${Math.round(THRESHOLD * 100)}% 以上：${regressions.map(r => r.label).join('；')}**`
    : basis.n >= MIN_HISTORY ? `✅ 没有指标比前几次慢 ${Math.round(THRESHOLD * 100)}% 以上。` : '');
  lines.push('', '| 指标 | 这次 | 前几次中位数 | 变化 | 预算 |', '|---|---:|---:|---:|---:|');
  for (const r of rows) {
    const change = r.delta == null ? (r.red ? '从 0 变多' : '—') : `${r.delta > 0 ? '+' : ''}${Math.round(r.delta * 100)}%`;
    const budget = r.budget == null ? '—' : `${r.budget}${r.overBudget ? '（超出）' : ''}`;
    lines.push(`| ${r.red ? '🔴 ' : ''}${r.label} | ${fmt(r.value)} | ${fmt(r.base)} | ${change} | ${budget} |`);
  }
  if (current.notes?.length) lines.push('', ...current.notes.map(n => `- 注：${n}`));
  lines.push('', '单位：毫秒；「长任务」是每轮次数。只报告、不拦合入；完整数据在本次运行的产物 perf-result 里。');
  return lines.join('\n');
}

async function main() {
  if (!CURRENT) throw new Error('缺 --current <结果 json>');
  const current = JSON.parse(await fs.readFile(CURRENT, 'utf8'));
  const history = [];
  for (const f of HISTORY ? await jsonFiles(HISTORY) : []) {
    try {
      history.push(JSON.parse(await fs.readFile(f, 'utf8')));
    } catch {
      // 坏文件跳过
    }
  }
  const cmp = compare(current, history);
  const md = toMarkdown(current, cmp);
  if (OUT) await fs.appendFile(OUT, md + '\n');
  else console.log(md);
  for (const r of cmp.regressions) {
    console.log(`::warning title=性能变慢::${r.label}：这次 ${fmt(r.value)}，前几次中位数 ${fmt(r.base)}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
