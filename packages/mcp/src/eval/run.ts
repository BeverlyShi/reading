/**
 * run.ts — 跑批编排：每题每遍全新会话、串行跑，落 trace / summary.json / report.md。
 *
 * 读工具真读数据目录里的库（开库与建依赖照 server.ts，不迁移），写工具默认拦截（见 kernel.ts）。
 * 数据目录必须显式给（READING_DATA_DIR 或 RunOptions.dataDir），默认拒绝用户的真实目录：
 * 要用真实目录得再给 READING_EVAL_REAL_DATA=1。用的不是真实目录时不连在跑的 app（那边写的是真实数据）。
 * runAsk 是手动模式（`pnpm eval ask "…"`）：临时造一道题跑一遍，默认真写，落盘与推 Phoenix 同跑批。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { acquireDataDirLock, openAppDb } from '@reading/core/db/node';
import { createNodeToolDeps, readWikiRootFromDb } from '@reading/core/node';
import { isRealAppDataDir } from '@reading/core/paths';
import type { ToolDefLayout } from '@reading/core/tools';

import { AppBridgeError, callApp, isAppRunning } from '../appBridge.js';
import type { DispatchPorts } from '../dispatch.js';
import type { EvalCase } from './cases.js';
import { caseVerdict, judge } from './judge.js';
import { bareRun, buildSystemPrompt, evalToolOverride, loadFullKernel, type EvalRun, type KernelName } from './kernel.js';
import { assertApiKey, resolveModel, type ModelChoice } from './models.js';
import { exportTraceToPhoenix, type PhoenixOptions } from './phoenix.js';
import { writeRunFiles, type RunSummary, type SummaryCase } from './report.js';
import type { EvalSkill } from './skills.js';
import { buildTrace, createTraceCollector, finalText, toolSeq, type EvalTrace } from './trace.js';

/** 整遍超时 */
export const ATTEMPT_TIMEOUT_MS = 180_000;

export interface RunOptions {
  cases: EvalCase[];
  model: ModelChoice;
  /** 覆盖每题的 runs */
  runs?: number;
  lang: 'zh' | 'en';
  /** --system 文件的绝对路径 */
  systemFile?: string;
  writeMode: 'dry' | 'real';
  maxTurns: number;
  /** 工具说明拼法，默认 'mcp' */
  layout?: ToolDefLayout;
  /** evals/runs 目录 */
  runsDir: string;
  /** 每遍落盘后推到 Phoenix；不给 = 不推 */
  phoenix?: PhoenixOptions;
  /** 插件里的 skill（--skills / ask 默认带）；不给 = 只有六件工具 */
  skills?: readonly EvalSkill[];
  /** 内核：bare（默认，只有 Pi 循环 + 六件工具）/ full（内置助手本体，见 kernel.ts） */
  kernel?: KernelName;
  /** full 内核要的 wiki 根目录（prepare 从库里读） */
  wikiRoot?: string;
  /** 数据目录；不给读 READING_DATA_DIR，都没有就拒绝跑（见 resolveEvalDataDir） */
  dataDir?: string;
}

/**
 * 评测用哪份数据：必须显式给；是用户的真实目录时，除非 READING_EVAL_REAL_DATA=1，一律拒绝。
 * 返回目录和它是不是真实目录。
 */
export function resolveEvalDataDir(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { dataDir: string; real: boolean } {
  const dataDir = explicit?.trim() || env.READING_DATA_DIR?.trim();
  if (!dataDir) {
    throw new Error(
      '评测要显式给数据目录：READING_DATA_DIR=<目录> pnpm eval …（可以用 pnpm dev:branch 建的快照，在 .claude/dev-data/<分支>/）。' +
        '真要用真实数据，再加 READING_EVAL_REAL_DATA=1。',
    );
  }
  const real = isRealAppDataDir(dataDir);
  if (real && env.READING_EVAL_REAL_DATA !== '1') {
    throw new Error(`${dataDir} 是你的真实数据目录，评测默认不碰。确定要用就加 READING_EVAL_REAL_DATA=1。`);
  }
  return { dataDir, real };
}

const log = (message: string) => process.stderr.write(`${message}\n`);

function runIdNow(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export async function runAttempt(
  c: EvalCase,
  attempt: number,
  runId: string,
  systemPrompt: string,
  ports: DispatchPorts,
  opts: Omit<RunOptions, 'cases' | 'runs'>,
): Promise<EvalTrace> {
  const run = await createRun(systemPrompt, ports, opts);
  const { trace, model, tools } = run;
  const startedAt = Date.now();
  const timer = setTimeout(() => {
    trace.markAborted('timeout', `超过 ${ATTEMPT_TIMEOUT_MS / 1000} 秒`);
    run.abort();
  }, ATTEMPT_TIMEOUT_MS);
  try {
    await run.prompt(c.prompt);
  } catch (e) {
    trace.markAborted('error', e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
  // 模型调用失败时 Pi 不一定抛，错误留在 errorMessage
  const errorMessage = run.errorMessage();
  if (errorMessage && !trace.aborted) trace.markAborted('error', errorMessage);
  const messages = run.messages();
  run.dispose();

  const built = buildTrace({
    runId,
    caseId: c.id,
    attempt,
    model,
    lang: opts.lang,
    writeMode: opts.writeMode,
    layout: opts.layout ?? 'mcp',
    systemPrompt: run.systemPrompt,
    tools,
    prompt: c.prompt,
    startedAt,
    endedAt: Date.now(),
    events: trace.events,
    messages: messages as EvalTrace['messages'],
  });
  const verdict = judge(built, c.expect);
  built.verdict = trace.aborted ? { ...verdict, aborted: trace.aborted } : verdict;
  return built;
}

/** 一遍评测的内核：bare 照旧；full 每遍新建一个不落盘的内置助手会话 */
async function createRun(
  systemPrompt: string,
  ports: DispatchPorts,
  opts: Omit<RunOptions, 'cases' | 'runs'>,
): Promise<EvalRun> {
  if (opts.kernel !== 'full') {
    return bareRun({
      model: opts.model,
      systemPrompt,
      lang: opts.lang,
      ports,
      writeMode: opts.writeMode,
      maxTurns: opts.maxTurns,
      layout: opts.layout ?? 'mcp',
      skills: opts.skills,
    });
  }
  if (!opts.wikiRoot) throw new Error('full 内核要 wiki 根目录：库里没有 wiki_root 设置');
  const trace = createTraceCollector();
  const createEvalKernel = await loadFullKernel();
  const run = await createEvalKernel({
    model: opts.model,
    lang: opts.lang,
    maxTurns: opts.maxTurns,
    ports,
    wikiRoot: opts.wikiRoot,
    trace,
    overrideTool: evalToolOverride(ports, opts.writeMode),
  });
  return { ...run, trace };
}

/** 跑批与手动模式共用的开场：查 key、提示 app 没开、开库、拼系统提示词、建本次的目录 */
async function prepare(opts: Omit<RunOptions, 'cases' | 'runs'>) {
  const { provider, id } = resolveModel(opts.model);
  const { dataDir, real } = resolveEvalDataDir(opts.dataDir);
  await assertApiKey(provider);
  // 在跑的 app 写的是真实数据：用快照时不连它，当 app 没开
  const appRunning = real ? isAppRunning : async () => false;
  const appCall = real
    ? callApp
    : async () => {
        throw new AppBridgeError('评测用的是快照数据，不连在跑的 Reading app（那边是真实数据）。');
      };
  if (!(await appRunning())) {
    log('⚠ 不连 Reading app：读工具走本地降级档（check_feeds 不拉新、browse_topics map 用不了），写工具会报「app 没开」。继续跑。');
  }
  // 真写时拿着数据目录的锁跑完（进程退出放），别的进程开着这份数据就不跑；不迁移，迁移只由 app 跑
  if (opts.writeMode === 'real') await acquireDataDirLock(dataDir, { kind: 'eval', version: '0' });
  const db = await openAppDb(dataDir, { migrate: false });
  const deps = createNodeToolDeps(db);
  const ports: DispatchPorts = { deps, isAppRunning: appRunning, callApp: appCall };
  const extra = opts.systemFile ? await readFile(opts.systemFile, 'utf8') : undefined;
  const layout = opts.layout ?? 'mcp';
  // full 内核的提示词由内置助手自己拼（trace 里记实际那份），这里拼的只给 bare 用
  const systemPrompt = buildSystemPrompt(opts.lang, extra, layout, opts.skills ?? []);
  if (opts.kernel === 'full') opts.wikiRoot = (await readWikiRootFromDb(db)) ?? undefined;
  const runId = runIdNow();
  const dir = join(opts.runsDir, runId);
  await mkdir(dir, { recursive: true });
  const summary: RunSummary = {
    runId,
    startedAt: Date.now(),
    model: opts.model.reasoning ? { provider, id, reasoning: opts.model.reasoning } : { provider, id },
    system: opts.systemFile ?? null,
    lang: opts.lang,
    writeMode: opts.writeMode,
    layout,
    ...(opts.skills?.length ? { skills: opts.skills.map(skill => skill.name) } : {}),
    ...(opts.kernel === 'full' ? { kernel: 'full' as const } : {}),
    cases: [],
  };
  return { provider, id, ports, systemPrompt, layout, runId, dir, summary };
}

const skillsLabel = (opts: Pick<RunOptions, 'skills'>) => (opts.skills?.length ? `，带 skill（${opts.skills.map(s => s.name).join(' / ')}）` : '');

export interface AskOptions extends Omit<RunOptions, 'cases' | 'runs'> {
  prompt: string;
}

/**
 * 手动模式：问一句、跑一遍。题号固定 manual，trace 落 manual-1.json，summary.json 照写（查看器能列出），
 * 推 Phoenix；不判题（没有 expect），回模型最后的回答。
 */
export async function runAsk(opts: AskOptions): Promise<{ answer: string; trace: EvalTrace; dir: string }> {
  const { provider, id, ports, systemPrompt, layout, runId, dir, summary } = await prepare(opts);
  log(opts.writeMode === 'real'
    ? '手动模式：写工具会真实执行（改动你本机的主题 / 订阅 / 页面 / 速递），只想看调用加 --dry。'
    : '手动模式（--dry）：写工具只记录、不落盘。');
  log(`手动 ${runId}：模型 ${provider}/${id}，说明拼法 ${layout}${skillsLabel(opts)}`);

  const c: EvalCase = { id: 'manual', title: opts.prompt.slice(0, 60), prompt: opts.prompt, runs: 1, file: '(pnpm eval ask)' };
  const trace = await runAttempt(c, 1, runId, systemPrompt, ports, opts);
  await writeFile(join(dir, 'manual-1.json'), `${JSON.stringify(trace, null, 2)}\n`);
  if (opts.phoenix && !(await exportTraceToPhoenix(trace, opts.phoenix))) {
    log('⚠ 没推到 Phoenix（多半是没开），trace 已落盘，开了以后可以 pnpm eval export 补推。');
  }
  const seq = toolSeq(trace.events);
  summary.cases.push({
    caseId: c.id,
    title: c.title,
    attempts: [{ n: 1, pass: !trace.verdict.aborted, reasons: trace.verdict.reasons, toolSeq: seq }],
    verdict: trace.verdict.aborted ? 'fail' : 'pass',
  });
  summary.endedAt = Date.now();
  await writeRunFiles(dir, summary);
  log(`${trace.usage.turns} 轮 ${seq}${trace.verdict.aborted ? `　— 中断：${trace.verdict.reasons.join('；')}` : ''}`);
  return { answer: finalText(trace.events), trace, dir };
}

/** 跑一批，返回 summary（有 fail 时调用方退出码 1） */
export async function runEval(opts: RunOptions): Promise<{ summary: RunSummary; report: string; dir: string }> {
  const { provider, id, ports, systemPrompt, layout, runId, dir, summary } = await prepare(opts);
  if (opts.writeMode === 'real') {
    log('');
    log('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
    log('!! --real-write：写工具会真实执行，改动你本机的主题 / 订阅 / 页面 !!');
    log('!! 3 秒后开始，Ctrl+C 取消                                       !!');
    log('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
    await new Promise(r => setTimeout(r, 3000));
  }

  log(`跑批 ${runId}：${opts.cases.length} 题，模型 ${provider}/${id}，写入${opts.writeMode === 'dry' ? '拦截' : '真实执行'}，说明拼法 ${layout}${skillsLabel(opts)}`);

  // 推失败一次（多半是 Phoenix 没开）就不再推，免得每遍刷一行警告
  let phoenix = opts.phoenix;
  for (const c of opts.cases) {
    const runs = opts.runs ?? c.runs;
    const entry: SummaryCase = { caseId: c.id, title: c.title, attempts: [], verdict: 'pass' };
    for (let n = 1; n <= runs; n += 1) {
      const trace = await runAttempt(c, n, runId, systemPrompt, ports, opts);
      await writeFile(join(dir, `${c.id}-${n}.json`), `${JSON.stringify(trace, null, 2)}\n`);
      if (phoenix && !(await exportTraceToPhoenix(trace, phoenix))) phoenix = undefined;
      const seq = toolSeq(trace.events);
      entry.attempts.push({ n, pass: trace.verdict.pass, reasons: trace.verdict.reasons, toolSeq: seq });
      const mark = trace.verdict.pass ? '✓' : '✗';
      log(`${c.id} #${n} ${mark} ${trace.usage.turns} 轮 ${seq}${trace.verdict.pass ? '' : `　— ${trace.verdict.reasons.join('；')}`}`);
    }
    entry.verdict = caseVerdict(entry.attempts.map(a => a.pass));
    summary.cases.push(entry);
    // 每题跑完就刷新一次，跑一半中断也能在查看器里看到
    await writeRunFiles(dir, summary);
  }

  summary.endedAt = Date.now();
  const report = await writeRunFiles(dir, summary);
  return { summary, report, dir };
}
