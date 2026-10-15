/**
 * cli.ts — `pnpm eval` 的子命令分发。
 *
 *   pnpm eval run [--cases evals/cases/*.json] [--only Q01,Q03] [--model deepseek-flash|claude]
 *                 [--model-id <id>] [--reasoning low|medium] [--runs 3] [--lang zh|en]
 *                 [--system evals/system-prompt.md] [--layout mcp|split] [--real-write] [--max-turns 12]
 *                 [--phoenix http://127.0.0.1:6006] [--no-phoenix] [--phoenix-project reading-tool-eval]
 *   pnpm eval serve [--port 17890]
 *   pnpm eval export <runId> [--phoenix <url>] [--phoenix-project <名>]
 *
 * 入口 bin/reading-eval.js 把 cwd 钉到了本包（tsx 找 tsconfig 用），用户给的相对路径按
 * 调用时的目录（READING_EVAL_CWD）解析；evals/ 目录固定在仓库根。
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { expandCasePaths, loadCases } from './cases.js';
import type { ModelName, ReasoningLevel } from './models.js';
import { DEFAULT_PHOENIX_PROJECT, DEFAULT_PHOENIX_URL, exportTraceToPhoenix } from './phoenix.js';
import { runEval } from './run.js';
import { serveViewer } from './serve.js';
import type { EvalTrace } from './trace.js';

/** 仓库根：本文件在 packages/mcp/src/eval/ */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const EVALS_DIR = resolve(REPO_ROOT, 'evals');
const RUNS_DIR = resolve(EVALS_DIR, 'runs');
const USER_CWD = process.env.READING_EVAL_CWD ?? REPO_ROOT;

const USAGE = `用法：
  pnpm eval run [--cases <文件或 glob>…] [--only Q01,Q03] [--model deepseek-flash|claude]
                [--model-id <id>] [--reasoning low|medium] [--runs 3] [--lang zh|en]
                [--system evals/system-prompt.md] [--layout mcp|split] [--real-write] [--max-turns 12]
                [--phoenix http://127.0.0.1:6006] [--no-phoenix] [--phoenix-project reading-tool-eval]
  pnpm eval serve [--port 17890]
  pnpm eval export <runId> [--phoenix <url>] [--phoenix-project <名>]`;

function fail(message: string): never {
  process.stderr.write(`${message}\n\n${USAGE}\n`);
  process.exit(2);
}

function positiveInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) fail(`--${name} 必须是正整数，收到「${raw}」`);
  return n;
}

async function cmdRun(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      cases: { type: 'string', multiple: true },
      only: { type: 'string' },
      model: { type: 'string', default: 'deepseek-flash' },
      'model-id': { type: 'string' },
      reasoning: { type: 'string' },
      runs: { type: 'string' },
      lang: { type: 'string', default: 'zh' },
      system: { type: 'string' },
      layout: { type: 'string', default: 'mcp' },
      'real-write': { type: 'boolean', default: false },
      'max-turns': { type: 'string', default: '12' },
      phoenix: { type: 'string', default: DEFAULT_PHOENIX_URL },
      'no-phoenix': { type: 'boolean', default: false },
      'phoenix-project': { type: 'string', default: DEFAULT_PHOENIX_PROJECT },
    },
    allowPositionals: false,
  });

  if (values.model !== 'deepseek-flash' && values.model !== 'claude') fail(`--model 只能是 deepseek-flash 或 claude，收到「${values.model}」`);
  if (values.reasoning !== undefined && values.reasoning !== 'low' && values.reasoning !== 'medium') {
    fail(`--reasoning 只能是 low 或 medium，收到「${values.reasoning}」`);
  }
  if (values.lang !== 'zh' && values.lang !== 'en') fail(`--lang 只能是 zh 或 en，收到「${values.lang}」`);
  if (values.layout !== 'mcp' && values.layout !== 'split') fail(`--layout 只能是 mcp 或 split，收到「${values.layout}」`);

  const patterns = values.cases?.length ? values.cases : [resolve(EVALS_DIR, 'cases/*.json')];
  const files = await expandCasePaths(patterns, USER_CWD);
  if (!files.length) fail(`没找到题目文件：${patterns.join(' ')}`);
  let cases = await loadCases(files);
  if (values.only) {
    const wanted = values.only.split(',').map(s => s.trim()).filter(Boolean);
    const missing = wanted.filter(id => !cases.some(c => c.id === id));
    if (missing.length) fail(`--only 里的题号不存在：${missing.join(', ')}`);
    cases = cases.filter(c => wanted.includes(c.id));
  }
  if (!cases.length) fail('没有要跑的题');

  const { summary, report, dir } = await runEval({
    cases,
    model: {
      name: values.model as ModelName,
      modelId: values['model-id'],
      reasoning: values.reasoning as ReasoningLevel | undefined,
    },
    runs: positiveInt(values.runs, 'runs'),
    lang: values.lang,
    systemFile: values.system ? resolve(USER_CWD, values.system) : undefined,
    writeMode: values['real-write'] ? 'real' : 'dry',
    layout: values.layout,
    maxTurns: positiveInt(values['max-turns'], 'max-turns') ?? 12,
    runsDir: RUNS_DIR,
    phoenix: values['no-phoenix'] ? undefined : { url: values.phoenix, project: values['phoenix-project'] },
  });
  process.stdout.write(report);
  process.stderr.write(`\n产物：${dir}\n看 trace：pnpm eval serve\n`);
  return summary.cases.some(c => c.verdict === 'fail') ? 1 : 0;
}

async function cmdServe(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { port: { type: 'string', default: '17890' } },
    allowPositionals: false,
  });
  await serveViewer({ port: positiveInt(values.port, 'port') ?? 17890, runsDir: RUNS_DIR });
}

/** 把一次跑批已落盘的 trace 补推到 Phoenix（JSON 是真源，随时可重推） */
async function cmdExport(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      phoenix: { type: 'string', default: DEFAULT_PHOENIX_URL },
      'phoenix-project': { type: 'string', default: DEFAULT_PHOENIX_PROJECT },
    },
    allowPositionals: true,
  });
  const [runId] = positionals;
  if (!runId || positionals.length > 1) fail('export 要且只要一个 runId（evals/runs/ 下的目录名）');
  const dir = join(RUNS_DIR, runId);
  const names = await readdir(dir).catch(() => fail(`没有这次跑批：${dir}`));
  // trace 文件名是 <题号>-<遍>.json；summary.json 不是
  const files = names.filter(n => n.endsWith('.json') && n !== 'summary.json').sort();
  if (!files.length) fail(`${dir} 下没有 trace 文件`);
  const opts = { url: values.phoenix, project: values['phoenix-project'] };
  let ok = 0;
  for (const name of files) {
    const trace = JSON.parse(await readFile(join(dir, name), 'utf8')) as EvalTrace;
    if (await exportTraceToPhoenix(trace, opts)) ok += 1;
    else break;
  }
  process.stderr.write(`推到 Phoenix（${opts.url}，项目 ${opts.project}）：${ok}/${files.length}\n`);
  return ok === files.length ? 0 : 1;
}

const [sub, ...rest] = process.argv.slice(2);
try {
  if (sub === 'run') process.exit(await cmdRun(rest));
  else if (sub === 'serve') await cmdServe(rest);
  else if (sub === 'export') process.exit(await cmdExport(rest));
  else fail(sub ? `不认识的子命令「${sub}」` : '缺子命令');
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
