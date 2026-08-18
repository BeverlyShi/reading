import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const host = '127.0.0.1';
const port = Number(process.env.OUTLINE_CANVAS_LAB_PORT || 4182);
const indexPath = fileURLToPath(new URL('./index.html', import.meta.url));
const model = 'deepseek-v4-flash';
const temperature = 0.1;
const maxTokens = 2500;

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function getKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;
  const { stdout } = await execFileAsync('security', ['find-generic-password', '-s', 'reading-sby', '-a', 'deepseek', '-w'], {
    maxBuffer: 16_384,
  });
  return stdout.trim();
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('请求体超过 1 MB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function callChat(systemPrompt, userContent, jsonMode) {
  const apiKey = await getKey();
  if (!apiKey) throw new Error('Reading 中尚未配置 DeepSeek API Key');
  const started = Date.now();
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userContent }],
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      thinking: { type: 'disabled' },
      temperature,
      max_tokens: maxTokens,
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.message || `DeepSeek 请求失败（HTTP ${response.status}）`);
  return { data, latencyMs: Date.now() - started };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(await readFile(indexPath));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/status') {
      try { await getKey(); json(res, 200, { ready: true, model }); }
      catch { json(res, 200, { ready: false, model, message: '未读取到 Reading 的 DeepSeek API Key' }); }
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      const body = await readBody(req);
      if (typeof body.systemPrompt !== 'string' || body.systemPrompt.trim().length < 50) throw new Error('System Prompt 过短或为空');
      if (typeof body.userContent !== 'string' || !body.userContent.trim()) throw new Error('User Content 为空');
      json(res, 200, await callChat(body.systemPrompt, body.userContent, body.jsonMode === true));
      return;
    }
    json(res, 404, { error: 'Not found' });
  } catch (error) {
    json(res, 400, { error: error instanceof Error ? error.message : '未知错误' });
  }
});

server.listen(port, host, () => {
  process.stdout.write(`Outline Canvas Lab: http://${host}:${port}\n`);
});
