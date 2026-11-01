/**
 * relay.ts — 连 MCP 云端中转（原 src-tauri/src/relay_client.rs）。
 *
 * Claude 云端 → 中转（mcp.readingwiki.com）→ 这里的 WebSocket → 交给界面执行（toolBridge）→ 结果回中转。
 * 设备协议见 relay/README.md。
 *
 * - 设备身份：数据目录下 relay_device.json（和 Tauri 版同一个文件，换壳不用重新配对）；读坏了重生成。
 * - 连接：wss://…/device?device_id=… + Authorization: Bearer <secret>；连上发 hello（版本 + 语言），
 *   收 hello_ack 才算连上。每 30 秒发 ping，10 秒内没 pong 断开重连；断线指数退避 1s→30s。
 * - 中转地址：环境变量 READING_RELAY_URL（默认 https://mcp.readingwiki.com）。
 *
 * 日志只打连接状态、方法名与耗时；secret、配对码、工具结果都不进日志。
 */

import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { getAppDataDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { MCP_TOOLS } from '@reading/core/tools';
import { registerCommand } from './commands';
import { dbSelect } from './db';
import { emit } from './ipc';
import { callTimeoutMs, DispatchError, dispatchToFrontend, timeoutMessage, type ToolReply } from './toolBridge';

const DEFAULT_RELAY_URL = 'https://mcp.readingwiki.com';
const IDENTITY_FILE = 'relay_device.json';
const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 20_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const LIST_TIMEOUT_MS = 20_000;
const CLOSE_REPLACED = 4001;

export interface DeviceIdentity {
  device_id: string;
  device_secret: string;
}

type RelayState = 'connecting' | 'connected' | 'disconnected';

let identity: DeviceIdentity | null = null;
let langEn = false;
let status: { state: RelayState; since: number } = { state: 'disconnected', since: Date.now() };
let active: WebSocket | null = null;
let shuttingDown = false;

// ── 设备身份 ──

function isValidIdentity(v: unknown): v is DeviceIdentity {
  const o = v as DeviceIdentity;
  return (
    typeof o?.device_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(o.device_id) &&
    typeof o.device_secret === 'string' &&
    /^[0-9a-f]{64}$/i.test(o.device_secret)
  );
}

export function loadOrCreateIdentityAt(file: string): DeviceIdentity {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isValidIdentity(parsed)) return parsed;
    console.warn(`[relay] ${IDENTITY_FILE} is malformed, generating a new device identity`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[relay] failed to read ${IDENTITY_FILE}, generating a new device identity`);
    }
  }
  const created: DeviceIdentity = { device_id: randomUUID(), device_secret: randomBytes(32).toString('hex') };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(created, null, 2) + '\n', { mode: 0o600 });
  console.log(`[relay] new device identity created (${created.device_id.slice(0, 8)})`);
  return created;
}

// ── 地址 ──

export function relayBaseUrl(env = process.env.READING_RELAY_URL): string {
  const base = env?.trim() ? env.trim() : DEFAULT_RELAY_URL;
  return base.replace(/\/+$/, '');
}

export function deviceWsUrl(base: string, deviceId: string): string {
  const ws = base.replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://');
  return `${ws}/device?device_id=${deviceId}`;
}

// ── 帧 ──

function helloFrame(): string {
  return JSON.stringify({ type: 'hello', app_version: app.getVersion(), lang: langEn ? 'en' : 'zh' });
}

type OutFrame =
  | { type: 'result'; id: unknown; result: unknown }
  | { type: 'error'; id: unknown; error: { code: number; message: string } };

function rpcError(id: unknown, code: number, message: string): OutFrame {
  return { type: 'error', id, error: { code, message } };
}

function textResult(text: string, isError: boolean) {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] };
}

type Planned =
  | { kind: 'dispatch'; method: 'tools/list' | 'tools/call'; tool: string; args: object; timeoutMs: number }
  | { kind: 'reply'; frame: OutFrame };

export function planCall(id: unknown, method: string, params: Record<string, unknown> | undefined): Planned {
  if (method === 'tools/list') return { kind: 'dispatch', method, tool: '', args: {}, timeoutMs: LIST_TIMEOUT_MS };
  if (method === 'tools/call') {
    const tool = typeof params?.name === 'string' ? params.name.trim() : '';
    if (!tool) return { kind: 'reply', frame: rpcError(id, -32602, 'Missing tool name') };
    // 中转来的只能调对外工具表里的；app_tool / open_app 这类内部转发只给内置助手（它走本机端口，带令牌），
    // 否则云端能绕过助手的确认条直接改、删应用数据
    if (!MCP_TOOLS.includes(tool)) return { kind: 'reply', frame: rpcError(id, -32602, `Unknown tool: ${tool}`) };
    const raw = params?.arguments;
    if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) {
      return { kind: 'reply', frame: rpcError(id, -32602, 'arguments must be an object') };
    }
    return { kind: 'dispatch', method, tool, args: (raw as object) ?? {}, timeoutMs: callTimeoutMs(tool) };
  }
  return { kind: 'reply', frame: rpcError(id, -32601, 'Method not found') };
}

/**
 * 界面回执 → 回中转的帧。tools/list 成功原样回、失败是 JSON-RPC 错误；tools/call 成功把结果 JSON 串成
 * 一段文字，工具报错与超时回 isError 文字，只有事件发不出去才回 JSON-RPC 错误。
 */
export function outcomeFrame(
  id: unknown,
  method: string,
  tool: string,
  outcome: { ok: true; reply: ToolReply } | { ok: false; error: DispatchError },
  en: boolean,
): OutFrame {
  if (!outcome.ok) {
    if (outcome.error.kind === 'emit') return rpcError(id, -32603, `Failed to reach the app window: ${outcome.error.message}`);
    if (method === 'tools/list') return rpcError(id, -32603, `tools/list timed out after ${LIST_TIMEOUT_MS / 1000}s`);
    return { type: 'result', id, result: textResult(timeoutMessage(tool, callTimeoutMs(tool), en), true) };
  }
  const { reply } = outcome;
  if (method === 'tools/list') {
    return reply.ok
      ? { type: 'result', id, result: reply.result ?? { tools: [] } }
      : rpcError(id, -32603, reply.error ?? 'tools/list failed');
  }
  if (reply.ok) return { type: 'result', id, result: textResult(JSON.stringify(reply.result ?? null), false) };
  const fallback = en ? 'Tool execution failed' : '工具执行失败'; // i18n-exception: 返回给 MCP 客户端的结果
  return { type: 'result', id, result: textResult(reply.error ?? fallback, true) };
}

// ── 状态 ──

function setState(state: RelayState): void {
  if (status.state === state) return;
  status = { state, since: Date.now() };
  console.log(`[relay] ${state}`);
  emit('relay-status', status);
}

// ── 连接 ──

function connectOnce(url: string, secret: string, onConnected: () => void): Promise<string> {
  return new Promise(resolve => {
    let settled = false;
    let pingTimer: NodeJS.Timeout | null = null;
    let pongTimer: NodeJS.Timeout | null = null;
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${secret}` } } as unknown as string[]);
    const connectTimer = setTimeout(() => finish('connect timed out', true), CONNECT_TIMEOUT_MS);

    function finish(reason: string, close = false) {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (pongTimer) clearTimeout(pongTimer);
      if (close) {
        try {
          ws.close();
        } catch {
          // 已关
        }
      }
      if (active === ws) active = null;
      resolve(reason);
    }

    ws.onopen = () => {
      clearTimeout(connectTimer);
      active = ws;
      ws.send(helloFrame());
      pingTimer = setInterval(() => {
        try {
          ws.send('ping');
        } catch {
          finish('ping failed', true);
          return;
        }
        pongTimer ??= setTimeout(() => finish(`no pong within ${PONG_TIMEOUT_MS / 1000}s`, true), PONG_TIMEOUT_MS);
      }, PING_INTERVAL_MS);
    };
    ws.onmessage = event => {
      const text = typeof event.data === 'string' ? event.data : '';
      if (text === 'pong') {
        if (pongTimer) clearTimeout(pongTimer);
        pongTimer = null;
        return;
      }
      let frame: { type?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
      try {
        frame = JSON.parse(text);
      } catch {
        console.warn('[relay] ignored unparseable frame');
        return;
      }
      if (frame.type === 'hello_ack') {
        onConnected();
        setState('connected');
      } else if (frame.type === 'call') {
        void handleCall(ws, frame.id, frame.method ?? '', frame.params);
      }
    };
    ws.onerror = () => {
      // close 紧随其后，原因在 onclose 里报
    };
    ws.onclose = event => {
      if (event.code === CLOSE_REPLACED) finish('replaced');
      else finish(event.code ? `closed by relay (${event.code})` : 'connection closed');
    };
  });
}

async function handleCall(ws: WebSocket, id: unknown, method: string, params?: Record<string, unknown>): Promise<void> {
  const started = Date.now();
  const plan = planCall(id, method, params);
  let frame: OutFrame;
  let label = method;
  if (plan.kind === 'reply') frame = plan.frame;
  else {
    label = plan.tool ? `${plan.method} ${plan.tool}` : plan.method;
    try {
      const reply = await dispatchToFrontend(plan.method, plan.tool, plan.args, plan.timeoutMs);
      frame = outcomeFrame(id, plan.method, plan.tool, { ok: true, reply }, langEn);
    } catch (e) {
      const error = e instanceof DispatchError ? e : new DispatchError('emit', String(e));
      frame = outcomeFrame(id, plan.method, plan.tool, { ok: false, error }, langEn);
    }
  }
  const result = frame.type === 'error' ? `rpc error ${frame.error.code}` : (frame.result as { isError?: boolean })?.isError ? 'tool error' : 'ok';
  console.log(`[relay] ${label}: ${result} in ${Date.now() - started}ms`);
  if (ws.readyState !== WebSocket.OPEN) {
    console.warn(`[relay] ${label}: connection dropped before the reply could be sent`);
    return;
  }
  ws.send(JSON.stringify(frame));
}

async function runForever(id: DeviceIdentity): Promise<void> {
  const base = relayBaseUrl();
  const url = deviceWsUrl(base, id.device_id);
  console.log(`[relay] relay client started (${base}, device ${id.device_id.slice(0, 8)})`);
  let backoff = BACKOFF_MIN_MS;
  while (!shuttingDown) {
    setState('connecting');
    const reason = await connectOnce(url, id.device_secret, () => {
      backoff = BACKOFF_MIN_MS;
    });
    setState('disconnected');
    if (shuttingDown) break;
    const delay = backoff;
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    if (reason === 'replaced') {
      console.warn(`[relay] warn: connection replaced by another connection of this device (4001), retry in ${delay / 1000}s`);
    } else {
      console.warn(`[relay] disconnected: ${reason}, retry in ${delay / 1000}s`);
    }
    await new Promise(r => setTimeout(r, delay));
  }
}

/** 启动时调一次。任何一步失败都只打日志 */
export async function startRelay(): Promise<void> {
  try {
    identity = loadOrCreateIdentityAt(path.join(getAppDataDir(), IDENTITY_FILE));
  } catch (e) {
    console.error('[relay] device identity setup failed, relay not started:', e);
    return;
  }
  try {
    const rows = await dbSelect<Array<{ value: string }>>("SELECT value FROM settings WHERE key = 'ui_language'");
    langEn = rows[0]?.value === 'en';
  } catch {
    // 库还没就绪，界面起来后会调 relay_set_lang 校正
  }
  void runForever(identity);
}

/** 退出时调：不再重连，给当前连接发一个正常 close */
export function shutdownRelay(): void {
  shuttingDown = true;
  try {
    active?.close(1000, 'app exit');
  } catch {
    // 已关
  }
}

registerCommand('relay_status', () => status);

registerCommand('relay_set_lang', a => {
  const en = a.lang === 'en';
  if (langEn === en) return;
  langEn = en;
  if (active?.readyState === WebSocket.OPEN) active.send(helloFrame());
});

registerCommand('relay_request_pairing_code', async () => {
  if (!identity) throw new Error(tr('连接 Claude 的服务未启动', "The Claude connection service isn't running"));
  let res: Response;
  try {
    res = await fetch(`${relayBaseUrl()}/pair/code?device_id=${identity.device_id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${identity.device_secret}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    console.warn('[relay] pairing code request failed:', e instanceof Error ? e.message : e);
    throw new Error(tr('连不上中转服务，请检查网络后重试', "Can't reach the relay service. Check your network and try again."));
  }
  if (res.status === 401) {
    throw new Error(tr('中转服务拒绝了本机身份（401）', "The relay service rejected this device's identity (401)"));
  }
  if (!res.ok) throw new Error(tr(`申请配对码失败（HTTP ${res.status}）`, `Couldn't get a pairing code (HTTP ${res.status})`));
  try {
    const body = (await res.json()) as { code: string; expires_at: number };
    if (typeof body.code !== 'string') throw new Error('bad body');
    return body;
  } catch {
    throw new Error(tr('中转服务返回的配对码看不懂', 'The relay service returned an unreadable pairing code'));
  }
});

