#!/usr/bin/env node
// 假设备：模拟深读 app 连上中转的 WebSocket 端，提供 echo / slow 两件假工具。
//
//   node scripts/fake-device.mjs [--url wss://mcp.readingwiki.com/device] [--device-id X --secret Y] [--lang zh|en]
//   node scripts/fake-device.mjs pair [--url ...]      # 申请配对码并打印
//
// 没给 --device-id / --secret 时，首次生成并存到 relay/.fake-device.json，之后复用。
// 需要 Node ≥ 22（原生 WebSocket，支持自定义请求头）。
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const IDENTITY_FILE = fileURLToPath(new URL('../.fake-device.json', import.meta.url));
const PING_INTERVAL_MS = 30_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

function parseArgs(argv) {
  const args = { command: 'run', url: 'wss://mcp.readingwiki.com/device', lang: 'zh' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === 'pair') args.command = 'pair';
    else if (a === '--url') args.url = argv[++i];
    else if (a === '--device-id') args.deviceId = argv[++i];
    else if (a === '--secret') args.secret = argv[++i];
    else if (a === '--lang') args.lang = argv[++i];
    else if (a === '-h' || a === '--help') args.command = 'help';
    else throw new Error(`未知参数：${a}`);
  }
  return args;
}

function loadIdentity(args) {
  if (args.deviceId && args.secret) return { deviceId: args.deviceId, secret: args.secret };
  if (existsSync(IDENTITY_FILE)) return JSON.parse(readFileSync(IDENTITY_FILE, 'utf8'));
  const identity = { deviceId: randomUUID(), secret: randomBytes(32).toString('hex') };
  writeFileSync(IDENTITY_FILE, JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 });
  console.log(`[fake-device] 新设备身份已存到 ${IDENTITY_FILE}`);
  return identity;
}

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo the arguments back as text.',
    inputSchema: { type: 'object', additionalProperties: true },
  },
  {
    name: 'slow',
    description: 'Wait `seconds` seconds, then reply.',
    inputSchema: {
      type: 'object',
      properties: { seconds: { type: 'number', minimum: 0 } },
      required: ['seconds'],
    },
  },
];

async function handleCall(method, params) {
  if (method === 'tools/list') return { result: { tools: TOOLS } };
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (name === 'echo') {
      return { result: { content: [{ type: 'text', text: JSON.stringify(args) }] } };
    }
    if (name === 'slow') {
      const seconds = Number(args.seconds) || 0;
      await new Promise((r) => setTimeout(r, seconds * 1000));
      return { result: { content: [{ type: 'text', text: `slept ${seconds}s` }] } };
    }
    return { result: { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true } };
  }
  return { error: { code: -32601, message: 'Method not found' } };
}

function run({ url, lang }, identity) {
  let backoff = BACKOFF_MIN_MS;
  const connect = () => {
    const target = new URL(url);
    target.searchParams.set('device_id', identity.deviceId);
    const ws = new WebSocket(target, { headers: { Authorization: `Bearer ${identity.secret}` } });
    let pingTimer;
    let missedPongs = 0;

    ws.addEventListener('open', () => {
      console.log(`[fake-device] 已连上 ${url}（device ${identity.deviceId.slice(0, 8)}）`);
      ws.send(JSON.stringify({ type: 'hello', app_version: 'fake-device', lang }));
      pingTimer = setInterval(() => {
        if (missedPongs >= 2) {
          console.log('[fake-device] 连续 2 次没收到 pong，重连');
          ws.close();
          return;
        }
        missedPongs++;
        ws.send('ping');
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener('message', async (event) => {
      const data = String(event.data);
      if (data === 'pong') {
        missedPongs = 0;
        return;
      }
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (frame.type === 'hello_ack') {
        backoff = BACKOFF_MIN_MS;
        console.log('[fake-device] hello_ack');
        return;
      }
      if (frame.type === 'call') {
        console.log(`[fake-device] ← ${frame.method}${frame.params?.name ? ` ${frame.params.name}` : ''}`);
        const reply = await handleCall(frame.method, frame.params);
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify(
            reply.error
              ? { type: 'error', id: frame.id, error: reply.error }
              : { type: 'result', id: frame.id, result: reply.result },
          ),
        );
      }
    });

    ws.addEventListener('close', (event) => {
      clearInterval(pingTimer);
      if (event.code === 4001) console.log('[fake-device] 被新连接替换（4001 replaced）');
      console.log(`[fake-device] 断开（${event.code}），${backoff / 1000}s 后重连`);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    });

    ws.addEventListener('error', () => {
      // close 事件里统一处理重连
    });
  };
  connect();
}

async function pair({ url }, identity) {
  const target = new URL(url);
  target.protocol = target.protocol === 'ws:' ? 'http:' : 'https:';
  target.pathname = '/pair/code';
  target.searchParams.set('device_id', identity.deviceId);
  const res = await fetch(target, {
    method: 'POST',
    headers: { Authorization: `Bearer ${identity.secret}` },
  });
  if (!res.ok) throw new Error(`申请配对码失败：HTTP ${res.status}`);
  const { code, expires_at } = await res.json();
  console.log(`配对码：${code}（${new Date(expires_at).toLocaleTimeString()} 前有效）`);
}

const args = parseArgs(process.argv.slice(2));
if (args.command === 'help') {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 8).join('\n'));
} else {
  const identity = loadIdentity(args);
  if (args.command === 'pair') await pair(args, identity);
  else run(args, identity);
}
