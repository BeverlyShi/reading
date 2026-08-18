/**
 * outline-pipeline-lab/server.mjs — 「提炼到大纲」管线实验台的裸 node 服务
 *
 * 两个职责：
 * 1. 静态文件服务（本目录）
 * 2. POST /api/chat：把前端给的 payload 原样转发到 DeepSeek，响应体（含错误体）原样回传
 *
 * 零依赖，node 原生 http + fetch。启动：node server.mjs
 */

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// 默认端口本来定的是 4190，但 4190（sieve）在浏览器的受限端口表里（Chromium
// net/base/port_util.cc kRestrictedPorts / fetch 规范 bad ports），页面根本打不开、
// fetch 直接报 bad port，故改用 4191。要改回去只需改这一行或传 OUTLINE_LAB_PORT。
const PORT = Number(process.env.OUTLINE_LAB_PORT || 4191);
const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const TIMEOUT_MS = 120_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8');
}

/** 转发到 DeepSeek：无论上游成功还是报错，状态码与响应体都透传给前端 */
async function handleChat(req, res) {
  let parsed;
  try {
    parsed = JSON.parse(await readBody(req));
  } catch (err) {
    sendJson(res, 400, { error: { message: `请求体不是合法 JSON: ${err.message}` } });
    return;
  }

  const { apiKey, payload } = parsed || {};
  if (!apiKey) {
    sendJson(res, 400, { error: { message: '缺少 apiKey' } });
    return;
  }
  if (!payload || typeof payload !== 'object') {
    sendJson(res, 400, { error: { message: '缺少 payload' } });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetch(DEEPSEEK_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await upstream.text();
    res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(text); // 错误体一并透传，前端要能展示上游的原始错误详情
  } catch (err) {
    const aborted = err?.name === 'AbortError';
    sendJson(res, aborted ? 504 : 502, {
      error: { message: aborted ? `请求超时（${TIMEOUT_MS / 1000}s）` : `转发失败: ${err.message}` },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function handleStatic(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const rel = url.pathname === '/' ? '/index.html' : url.pathname;
  const filePath = path.join(ROOT, path.normalize(rel));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/chat') {
    handleChat(req, res).catch(err => sendJson(res, 500, { error: { message: err.message } }));
    return;
  }
  if (req.method !== 'GET') {
    res.writeHead(405).end('Method Not Allowed');
    return;
  }
  handleStatic(req, res).catch(() => res.writeHead(500).end('Internal Error'));
});

server.listen(PORT, () => {
  console.log(`[outline-pipeline-lab] http://localhost:${PORT}`);
});
