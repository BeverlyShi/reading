#!/usr/bin/env node
/**
 * 投资覆盖评测平台——本地只读服务（零依赖）。
 *
 * 定位：读 app 已落盘的评测数据做展示与分析，不写任何数据、不要求 app 改造上报。
 * 数据源（均在 AppData/dev-logs 下）：
 *  - investment-coverage-evals/investment-coverage-*.json  run 文件（每题结果+判分）
 *  - investment-coverage-evals/run-status.json             进行中批次的轻量进度
 *  - chat-trace/chat-trace-*.ndjson                        trace 事件（runId/questionId 关联）
 *
 * 启动：pnpm eval:platform（端口 1424，EVAL_PLATFORM_PORT 可覆盖；
 *       日志目录默认 macOS AppData，EVAL_LOGS_DIR 可覆盖）。
 */
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.EVAL_PLATFORM_PORT || 1424);
const LOGS_DIR = process.env.EVAL_LOGS_DIR
  || join(homedir(), 'Library/Application Support/com.tauri-app.reading-sby/dev-logs');
const EVALS_DIR = join(LOGS_DIR, 'investment-coverage-evals');
const TRACE_DIR = join(LOGS_DIR, 'chat-trace');
const HERE = dirname(fileURLToPath(import.meta.url));

/** run 文件名白名单：仅允许既定前缀+安全字符，杜绝路径穿越。 */
const RUN_FILE_RE = /^investment-coverage-[\w.-]+\.json$/;

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function listRuns() {
  const names = (await readdir(EVALS_DIR).catch(() => []))
    .filter(name => RUN_FILE_RE.test(name));
  const runs = [];
  for (const name of names) {
    try {
      const full = JSON.parse(await readFile(join(EVALS_DIR, name), 'utf8'));
      runs.push({
        file: name,
        meta: full.meta,
        summary: full.summary ?? null,
        questionCount: full.results?.length ?? 0,
      });
    } catch {
      // 半写状态或损坏文件跳过，不拖垮列表。
    }
  }
  runs.sort((a, b) => String(b.meta?.startedAt || '').localeCompare(String(a.meta?.startedAt || '')));
  return runs;
}

/** 逐行扫 trace ndjson，抽取指定 runId（可再按 questionId 收窄）的事件。 */
async function collectTrace(runId, questionId, cap = 4000) {
  const names = (await readdir(TRACE_DIR).catch(() => []))
    .filter(name => name.endsWith('.ndjson'))
    .sort();
  const events = [];
  let truncated = false;
  for (const name of names) {
    // 快速预筛：文件里连 runId 字符串都没有就不逐行解析。
    const text = await readFile(join(TRACE_DIR, name), 'utf8').catch(() => '');
    if (!text.includes(runId)) continue;
    for (const line of text.split('\n')) {
      if (!line || !line.includes(runId)) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (record.runId !== runId) continue;
      if (questionId && record.questionId !== questionId) continue;
      events.push(record);
      if (events.length >= cap) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }
  events.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  return { events, truncated };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = await readFile(join(HERE, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (url.pathname === '/api/runs') {
      sendJson(res, 200, await listRuns());
      return;
    }
    if (url.pathname === '/api/run') {
      const file = url.searchParams.get('file') ?? '';
      if (!RUN_FILE_RE.test(file)) {
        sendJson(res, 400, { error: '非法文件名' });
        return;
      }
      const text = await readFile(join(EVALS_DIR, file), 'utf8').catch(() => null);
      if (text === null) {
        sendJson(res, 404, { error: '文件不存在' });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(text);
      return;
    }
    if (url.pathname === '/api/status') {
      const text = await readFile(join(EVALS_DIR, 'run-status.json'), 'utf8').catch(() => null);
      sendJson(res, 200, text ? JSON.parse(text) : { state: 'idle', rows: [] });
      return;
    }
    if (url.pathname === '/api/trace') {
      const runId = url.searchParams.get('runId') ?? '';
      const questionId = url.searchParams.get('question') || undefined;
      if (!/^[\w-]{8,64}$/.test(runId)) {
        sendJson(res, 400, { error: '非法 runId' });
        return;
      }
      sendJson(res, 200, await collectTrace(runId, questionId));
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
});

server.listen(PORT, () => {
  console.log(`[eval-platform] http://localhost:${PORT}`);
  console.log(`[eval-platform] 数据目录：${LOGS_DIR}`);
});
