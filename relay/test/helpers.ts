import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

export const BASE = 'https://mcp.readingwiki.com';

export interface TestDevice {
  deviceId: string;
  secret: string;
}

export function newDevice(): TestDevice {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return {
    deviceId: crypto.randomUUID(),
    secret: [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

export function deviceHeaders(dev: TestDevice): Record<string, string> {
  return { Upgrade: 'websocket', Authorization: `Bearer ${dev.secret}` };
}

export function openDeviceSocket(dev: TestDevice): Promise<Response> {
  return SELF.fetch(`${BASE}/device?device_id=${dev.deviceId}`, { headers: deviceHeaders(dev) });
}

type Frame = { type: string; id?: string; method?: string; params?: Record<string, unknown> };

/** 假设备：连上、发 hello、按 handler 回 call；frames 记录收到的所有帧。 */
export async function connectDevice(
  dev: TestDevice,
  opts: { lang?: 'zh' | 'en'; onCall?: (frame: Frame) => unknown } = {},
) {
  const res = await openDeviceSocket(dev);
  if (res.status !== 101 || !res.webSocket) throw new Error(`connect failed: ${res.status}`);
  const ws = res.webSocket;
  ws.accept();
  const frames: Frame[] = [];
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason }));
  });
  let ackResolve: () => void;
  const acked = new Promise<void>((r) => (ackResolve = r));
  ws.addEventListener('message', (e) => {
    const frame = JSON.parse(e.data as string) as Frame;
    frames.push(frame);
    if (frame.type === 'hello_ack') ackResolve();
    if (frame.type === 'call' && opts.onCall) {
      const result = opts.onCall(frame);
      ws.send(JSON.stringify({ type: 'result', id: frame.id, result }));
    }
  });
  ws.send(JSON.stringify({ type: 'hello', app_version: 'test', lang: opts.lang ?? 'zh' }));
  await acked;
  return { ws, frames, closed };
}

/** 绕过 OAuth 直接打 DO 的 /mcp（OAuth 整链另有测试） */
export function mcpDirect(deviceId: string, body: unknown, init: RequestInit = {}): Promise<Response> {
  const stub = env.DEVICE_RELAY.get(env.DEVICE_RELAY.idFromName(deviceId));
  return stub.fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...Object.fromEntries(Object.entries(init).filter(([k]) => k !== 'headers')),
  });
}

export function rpc(method: string, params?: unknown, id: number | string = 1) {
  return { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
}
