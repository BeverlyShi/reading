/**
 * serve.ts — 评测 trace 的本地查看器服务（node:http，零依赖）。
 *
 *   GET /                → viewer/index.html
 *   GET /api/runs        → 跑批列表（runId、时间、模型、题数、通过数），时间倒序
 *   GET /api/runs/:id    → { summary, traces: EvalTrace[] }
 *
 * 数据全在 evals/runs/ 下，只读。
 */

import { createServer, type ServerResponse } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RunSummary } from './report.js';

const VIEWER = join(dirname(fileURLToPath(import.meta.url)), 'viewer/index.html');

function send(res: ServerResponse, status: number, body: string, type: string) {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown) =>
  send(res, status, JSON.stringify(data), 'application/json');

async function readSummary(runsDir: string, runId: string): Promise<RunSummary | null> {
  try {
    return JSON.parse(await readFile(join(runsDir, runId, 'summary.json'), 'utf8')) as RunSummary;
  } catch {
    return null;
  }
}

async function listRuns(runsDir: string) {
  let names: string[] = [];
  try {
    names = (await readdir(runsDir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  } catch {
    return [];
  }
  const runs = [];
  for (const runId of names) {
    const s = await readSummary(runsDir, runId);
    if (!s) continue;
    runs.push({
      runId,
      startedAt: s.startedAt,
      endedAt: s.endedAt ?? null,
      model: s.model,
      system: s.system,
      writeMode: s.writeMode,
      cases: s.cases.length,
      passed: s.cases.filter(c => c.verdict === 'pass').length,
    });
  }
  return runs.sort((a, b) => b.startedAt - a.startedAt);
}

async function getRun(runsDir: string, runId: string) {
  const summary = await readSummary(runsDir, runId);
  if (!summary) return null;
  const files = (await readdir(join(runsDir, runId)))
    .filter(f => f.endsWith('.json') && f !== 'summary.json')
    .sort();
  const traces = [];
  for (const f of files) {
    try {
      traces.push(JSON.parse(await readFile(join(runsDir, runId, f), 'utf8')));
    } catch {
      // 跑批进行中可能读到写了一半的文件，跳过
    }
  }
  return { summary, traces };
}

export async function serveViewer(opts: { port: number; runsDir: string }): Promise<void> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET') return send(res, 405, 'method not allowed', 'text/plain');
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return send(res, 200, await readFile(VIEWER, 'utf8'), 'text/html');
      }
      if (url.pathname === '/api/runs') return json(res, 200, await listRuns(opts.runsDir));
      const m = /^\/api\/runs\/([\w.-]+)$/.exec(url.pathname);
      if (m) {
        const run = await getRun(opts.runsDir, m[1]);
        return run ? json(res, 200, run) : json(res, 404, { error: `没有跑批 ${m[1]}` });
      }
      return send(res, 404, 'not found', 'text/plain');
    } catch (e) {
      return json(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => resolve());
  });
  process.stderr.write(`评测查看器：http://127.0.0.1:${opts.port}（数据目录 ${opts.runsDir}，Ctrl+C 退出）\n`);
}
