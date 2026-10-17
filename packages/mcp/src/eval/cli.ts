/**
 * cli.ts — `pnpm eval` 的子命令分发。
 *
 *   pnpm eval run [--cases evals/cases/*.json] [--only Q01,Q03] [--model deepseek-flash|claude]
 *                 [--model-id <id>] [--reasoning low|medium] [--runs 3] [--lang zh|en]
 *                 [--system evals/system-prompt.md] [--layout mcp|split] [--kernel bare|full] [--real-write] [--max-turns 12]
 *                 [--phoenix http://127.0.0.1:6006] [--no-phoenix] [--phoenix-project reading-tool-eval] [--skills]
 *   pnpm eval ask "问题" [--dry] [--no-skills] [--layout mcp|split] [--model …] [--lang zh|en] …（选项同 run）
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
import { runAsk, runEval } from './run.js';
import { serveViewer } from './serve.js';
import { loadSkills } from './skills.js';
import type { EvalTrace } from './trace.js';

/** 仓库根：本文件在 packages/mcp/src/eval/ */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const EVALS_DIR = resolve(REPO_ROOT, 'evals');
const RUNS_DIR = resolve(EVALS_DIR, 'runs');
const USER_CWD = process.env.READING_EVAL_CWD ?? REPO_ROOT;

const USAGE = `用法：
  pnpm eval run [--cases <文件或 glob>…] [--only Q01,Q03] [--model deepseek-flash|claude]
                [--model-id <id>] [--reasoning low|medium] [--runs 3] [--lang zh|en]
                [--system evals/system-prompt.md] [--layout mcp|split] [--kernel bare|full] [--real-write] [--max-turns 12]
                [--phoenix http://127.0.0.1:6006] [--no-phoenix] [--phoenix-project reading-tool-eval] [--skills]
  pnpm eval ask "问题" [--dry] [--no-skills] [--layout mcp|split] [--model deepseek-flash|claude] [--lang zh|en]
                [--system <文件>] [--max-turns 20] [--no-phoenix] …（默认真写、默认带插件 skill）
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

/** run 与 ask 共用的选项（模型、语言、说明拼法、轮数、Phoenix） */
const COMMON_OPTIONS = {
  model: { type: 'string', default: 'deepseek-flash' },
  'model-id': { type: 'string' },
  reasoning: { type: 'string' },
  lang: { type: 'string', default: 'zh' },
  system: { type: 'string' },
  layout: { type: 'string', default: 'mcp' },
  kernel: { type: 'string', default: 'bare' },
  // 不给默认值：run 默认 12 轮，ask 默认 20 轮（手动问的多是写速递这类长任务：读 skill、拿素材、读几篇、写入被退回再改）
  'max-turns': { type: 'string' },
  phoenix: { type: 'string', default: DEFAULT_PHOENIX_URL },
  'no-phoenix': { type: 'boolean', default: false },
  'phoenix-project': { type: 'string', default: DEFAULT_PHOENIX_PROJECT },
} as const;

type CommonValues = {
  model?: string; 'model-id'?: string; reasoning?: string; lang?: string; system?: string; layout?: string; kernel?: string;
  'max-turns'?: string; phoenix?: string; 'no-phoenix'?: boolean; 'phoenix-project'?: string;
};

/** 校验共用选项，换成 RunOptions 里对应的那几项 */
async function commonRunOptions(values: CommonValues, withSkills: boolean, defaultMaxTurns: number) {
  if (values.model !== 'deepseek-flash' && values.model !== 'claude') fail(`--model 只能是 deepseek-flash 或 claude，收到「${values.model}」`);
  if (values.reasoning !== undefined && values.reasoning !== 'low' && values.reasoning !== 'medium') {
    fail(`--reasoning 只能是 low 或 medium，收到「${values.reasoning}」`);
  }
  if (values.lang !== 'zh' && values.lang !== 'en') fail(`--lang 只能是 zh 或 en，收到「${values.lang}」`);
  if (values.layout !== 'mcp' && values.layout !== 'split') fail(`--layout 只能是 mcp 或 split，收到「${values.layout}」`);
  if (values.kernel !== 'bare' && values.kernel !== 'full') fail(`--kernel 只能是 bare 或 full，收到「${values.kernel}」`);
  if (values.kernel === 'full' && values.model !== 'deepseek-flash') fail('--kernel full 只接 DeepSeek（--model deepseek-flash，可用 --model-id deepseek-v4-pro）');
  return {
    model: {
      name: values.model as ModelName,
      modelId: values['model-id'],
      reasoning: values.reasoning as ReasoningLevel | undefined,
    },
    lang: values.lang as 'zh' | 'en',
    systemFile: values.system ? resolve(USER_CWD, values.system) : undefined,
    layout: values.layout as 'mcp' | 'split',
    kernel: values.kernel as 'bare' | 'full',
    maxTurns: positiveInt(values['max-turns'], 'max-turns') ?? defaultMaxTurns,
    runsDir: RUNS_DIR,
    phoenix: values['no-phoenix'] ? undefined : { url: values.phoenix ?? DEFAULT_PHOENIX_URL, project: values['phoenix-project'] ?? DEFAULT_PHOENIX_PROJECT },
    skills: withSkills ? await loadSkills() : undefined,
  };
}

async function cmdRun(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...COMMON_OPTIONS,
      cases: { type: 'string', multiple: true },
      only: { type: 'string' },
      runs: { type: 'string' },
      'real-write': { type: 'boolean', default: false },
      skills: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const common = await commonRunOptions(values, values.skills, 12);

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
    ...common,
    cases,
    runs: positiveInt(values.runs, 'runs'),
    writeMode: values['real-write'] ? 'real' : 'dry',
  });
  process.stdout.write(report);
  process.stderr.write(`\n产物：${dir}\n看 trace：pnpm eval serve\n`);
  return summary.cases.some(c => c.verdict === 'fail') ? 1 : 0;
}

/** 手动问一句：默认真写、默认带插件 skill；打印模型最后的回答 */
async function cmdAsk(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      ...COMMON_OPTIONS,
      dry: { type: 'boolean', default: false },
      'no-skills': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const prompt = positionals.join(' ').trim();
  if (!prompt) fail('ask 后面要跟一句话，比如：pnpm eval ask "写今天的速递"');
  const common = await commonRunOptions(values, !values['no-skills'], 20);
  const { answer, trace, dir } = await runAsk({ ...common, prompt, writeMode: values.dry ? 'dry' : 'real' });
  process.stdout.write(`\n${answer || '（模型没有给出文字回答）'}\n`);
  process.stderr.write(`\n产物：${join(dir, 'manual-1.json')}\n看 trace：pnpm eval serve，或 Phoenix 项目 ${values['phoenix-project']}\n`);
  return trace.verdict.aborted ? 1 : 0;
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
  else if (sub === 'ask') process.exit(await cmdAsk(rest));
  else if (sub === 'serve') await cmdServe(rest);
  else if (sub === 'export') process.exit(await cmdExport(rest));
  else fail(sub ? `不认识的子命令「${sub}」` : '缺子命令');
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
