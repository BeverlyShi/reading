import type { Env } from './env';

// 设备身份：device_id（UUID v4）+ device_secret（32 字节 hex），由设备自己生成，不走注册。
// 中转首次见到某 device_id 时记下 secret 的 SHA-256（首次绑定），之后必须一致。

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET_HEX = /^[0-9a-f]{64}$/;

export interface DeviceCredentials {
  deviceId: string;
  secret: string;
}

/** 从 `?device_id=` 与 `Authorization: Bearer <secret>` 取设备凭据；格式不对返回 null。 */
export function readDeviceCredentials(request: Request): DeviceCredentials | null {
  const deviceId = new URL(request.url).searchParams.get('device_id')?.toLowerCase() ?? '';
  const auth = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  const secret = match?.[1].toLowerCase() ?? '';
  if (!UUID_V4.test(deviceId) || !SECRET_HEX.test(secret)) return null;
  return { deviceId, secret };
}

export function isDeviceId(value: string): boolean {
  return UUID_V4.test(value);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 日志里只露 deviceId 前 8 位 */
export function shortId(deviceId: string): string {
  return deviceId.slice(0, 8);
}

export function deviceStub(env: Env, deviceId: string) {
  return env.DEVICE_RELAY.get(env.DEVICE_RELAY.idFromName(deviceId));
}
