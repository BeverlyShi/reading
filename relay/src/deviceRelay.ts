// 一台设备一个实例（idFromName(deviceId)）：持有设备的 WebSocket（Hibernation API），
// 把 MCP 的 tools/list、tools/call 转发过去，缓存最近一次 tools/list。
import { DurableObject } from 'cloudflare:workers';
import { readDeviceCredentials, sha256Hex, shortId } from './device';
import type { Env } from './env';
import { handleMcpRequest, type ForwardOutcome, type Lang, type McpBackend } from './mcp';

interface SocketAttachment {
  connId: string;
  connectedAt: number;
  lang?: Lang;
  appVersion?: string;
}

interface Pending {
  connId: string;
  settle: (outcome: ForwardOutcome) => void;
}

const KEY_SECRET_HASH = 'secret_hash';
const KEY_DEVICE_ID = 'device_id';
const KEY_LANG = 'lang';
const KEY_TOOLS_CACHE = 'tools_cache';

/** 同一台设备的新连接把旧连接踢掉时用的 close code */
export const CLOSE_REPLACED = 4001;

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export class DeviceRelay extends DurableObject<Env> {
  /** 等待设备回执的调用；DO 被驱逐时随内存丢失，对应 HTTP 请求按超时处理 */
  private pending = new Map<string, Pending>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 设备发文本 ping 由平台直接回 pong，不唤醒 DO
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /**
   * 设备鉴权：首次见到时记下 secret 的 SHA-256（首次绑定），之后必须一致。
   * 只用同步 KV，校验与绑定之间不会被别的事件插队。
   */
  async verifySecret(deviceId: string, secret: string): Promise<boolean> {
    const hash = await sha256Hex(secret);
    const kv = this.ctx.storage.kv;
    const stored = kv.get<string>(KEY_SECRET_HASH);
    if (stored === undefined) {
      kv.put(KEY_SECRET_HASH, hash);
      kv.put(KEY_DEVICE_ID, deviceId);
      return true;
    }
    return timingSafeEqualHex(stored, hash);
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/device') return this.acceptDevice(request);
    if (pathname === '/mcp') return this.handleMcp(request);
    return new Response('Not Found', { status: 404 });
  }

  // ── 设备连接 ──────────────────────────────────────────────

  private async acceptDevice(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    const creds = readDeviceCredentials(request);
    if (!creds || !(await this.verifySecret(creds.deviceId, creds.secret))) {
      return new Response('Unauthorized', { status: 401 });
    }

    // 只保留最新一条连接（app 崩溃后残留的旧连接直接踢掉）
    for (const old of this.ctx.getWebSockets()) {
      const att = old.deserializeAttachment() as SocketAttachment | null;
      if (att) this.failPendingFor(att.connId);
      try {
        old.close(CLOSE_REPLACED, 'replaced');
      } catch {
        // 已经在关闭中
      }
    }

    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = { connId: crypto.randomUUID(), connectedAt: Date.now() };
    server.serializeAttachment(attachment);
    this.log({ evt: 'device_connected', device: shortId(creds.deviceId) });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    let frame: { type?: unknown; id?: unknown; result?: unknown; error?: unknown; lang?: unknown; app_version?: unknown };
    try {
      frame = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof frame !== 'object' || frame === null) return;
    const att = ws.deserializeAttachment() as SocketAttachment | null;

    switch (frame.type) {
      case 'hello': {
        const lang: Lang = frame.lang === 'en' ? 'en' : 'zh';
        const appVersion = typeof frame.app_version === 'string' ? frame.app_version : undefined;
        if (att) ws.serializeAttachment({ ...att, lang, appVersion } satisfies SocketAttachment);
        this.ctx.storage.kv.put(KEY_LANG, lang);
        ws.send(JSON.stringify({ type: 'hello_ack' }));
        return;
      }
      case 'result':
      case 'error': {
        if (typeof frame.id !== 'string') return;
        const pending = this.pending.get(frame.id);
        if (!pending || (att && pending.connId !== att.connId)) return;
        pending.settle(
          frame.type === 'result' ? { kind: 'result', result: frame.result } : { kind: 'error', error: frame.error },
        );
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.onSocketGone(ws);
    try {
      ws.close(code, reason);
    } catch {
      // 保留码（1005/1006）或已关闭
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.onSocketGone(ws);
  }

  private onSocketGone(ws: WebSocket) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att) this.failPendingFor(att.connId);
  }

  /** 连接断了：发给它的调用不会再有回执，立即按离线结束 */
  private failPendingFor(connId: string) {
    for (const pending of [...this.pending.values()]) {
      if (pending.connId === connId) pending.settle({ kind: 'offline' });
    }
  }

  /** 当前在线的那条连接（最新的 OPEN） */
  private currentSocket(): { ws: WebSocket; att: SocketAttachment } | null {
    let best: { ws: WebSocket; att: SocketAttachment } | null = null;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att) continue;
      if (!best || att.connectedAt > best.att.connectedAt) best = { ws, att };
    }
    return best;
  }

  // ── MCP ──────────────────────────────────────────────────

  private forward(method: string, params: unknown, timeoutMs: number): Promise<ForwardOutcome> {
    const current = this.currentSocket();
    if (!current) return Promise.resolve({ kind: 'offline' });
    const id = crypto.randomUUID();

    return new Promise<ForwardOutcome>((resolve) => {
      const timer = setTimeout(() => settle({ kind: 'timeout' }), timeoutMs);
      const settle = (outcome: ForwardOutcome) => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(outcome);
      };
      this.pending.set(id, { connId: current.att.connId, settle });
      try {
        current.ws.send(JSON.stringify({ type: 'call', id, method, params }));
      } catch {
        settle({ kind: 'offline' });
      }
    });
  }

  private async handleMcp(request: Request): Promise<Response> {
    const started = Date.now();
    const kv = this.ctx.storage.kv;
    const backend: McpBackend = {
      forward: (method, params, timeoutMs) => this.forward(method, params, timeoutMs),
      getToolsCache: () => kv.get(KEY_TOOLS_CACHE),
      putToolsCache: (result) => kv.put(KEY_TOOLS_CACHE, result),
      lang: () => this.currentSocket()?.att.lang ?? kv.get<Lang>(KEY_LANG) ?? 'zh',
    };
    const outcome = await handleMcpRequest(request, backend);
    this.log({
      evt: 'mcp',
      method: outcome.method,
      device: shortId(kv.get<string>(KEY_DEVICE_ID) ?? ''),
      ms: Date.now() - started,
      status: outcome.status,
    });
    return outcome.response;
  }

  private log(fields: Record<string, unknown>) {
    console.log(JSON.stringify(fields));
  }
}
