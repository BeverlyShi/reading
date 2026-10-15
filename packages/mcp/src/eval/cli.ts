/**
 * cli.ts — `pnpm eval` 的子命令分发。
 *
 *   pnpm eval run [--cases evals/cases/*.json] [--only Q01,Q03] [--model deepseek-flash|claude]
 *                 [--model-id <id>] [--reasoning low|medium] [--runs 3] [--lang zh|en]
 *                 [--system evals/system-prompt.md] [--real-write] [--max-turns 12]
 *   pnpm eval serve [--port 17890]
 *
 * 入口 bin/reading-eval.js 把 cwd 钉到了本包（tsx 找 tsconfig 用），用户给的相对路径按
 * 调用时的目录（READING_EVAL_CWD）解析；evals/ 目录固定在仓库根。
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { expandCasePaths, loadCases } from './cases.js';
import type { ModelName, ReasoningLevel } from './models.js';
import { runEval } from './run.js';
import { serveViewer } from './serve.js';

/** 仓库根：本文件在 packages/mcp/src/eval/ */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const EVALS_DIR = resolve(REPO_ROOT, 'evals');
const RUNS_DIR = resolve(EVALS_DIR, 'runs');
const USER_CWD = process.env.READING_EVAL_CWD ?? REPO_ROOT;

const USAGE = `用法：
  pnpm eval run [--cases <文件或 glob>…] [--only Q01,Q03] [--model deepseek-flash|claude]
                [--model-id <id>] [--reasoning low|medium] [--runs 3] [--lang zh|en]
                [--system evals/system-prompt.md] [--real-write] [--max-turns 12]
  pnpm eval serve [--port 17890]`;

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
      'real-write': { type: 'boolean', default: false },
      'max-turns': { type: 'string', default: '12' },
    },
    allowPositionals: false,
  });

  if (values.model !== 'deepseek-flash' && values.model !== 'claude') fail(`--model 只能是 deepseek-flash 或 claude，收到「${values.model}」`);
  if (values.reasoning !== undefined && values.reasoning !== 'low' && values.reasoning !== 'medium') {
    fail(`--reasoning 只能是 low 或 medium，收到「${values.reasoning}」`);
  }
  if (values.lang !== 'zh' && values.lang !== 'en') fail(`--lang 只能是 zh 或 en，收到「${values.lang}」`);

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
    maxTurns: positiveInt(values['max-turns'], 'max-turns') ?? 12,
    runsDir: RUNS_DIR,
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

const [sub, ...rest] = process.argv.slice(2);
try {
  if (sub === 'run') process.exit(await cmdRun(rest));
  else if (sub === 'serve') await cmdServe(rest);
  else fail(sub ? `不认识的子命令「${sub}」` : '缺子命令');
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
