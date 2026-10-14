// 配对码单例（idFromName('global')）：签发 / 认领在同一个 DO 里串行执行，天然原子。
// 6 位数字、10 分钟有效、一台设备同时只有一个有效码、用一次即废；同一 IP 每分钟最多 5 次认领失败。
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CLAIM_FAILURE_LIMIT = 5;
const CLAIM_FAILURE_WINDOW_MS = 60 * 1000;

export interface IssuedCode {
  code: string;
  /** Unix 毫秒 */
  expires_at: number;
}

export type ClaimResult =
  | { ok: true; deviceId: string }
  | { ok: false; reason: 'invalid' | 'rate_limited' };

function randomCode(): string {
  // 拒绝采样，避免取模偏差
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return String(buf[0] % 1_000_000).padStart(6, '0');
  }
}

export class Pairing extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS codes (
        code TEXT PRIMARY KEY,
        device_id TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS claim_failures (
        ip TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS claim_failures_ip ON claim_failures (ip, at);
    `);
  }

  /** 给设备签发新码；同一设备的旧码作废。 */
  issue(deviceId: string): IssuedCode {
    const now = Date.now();
    this.sql.exec('DELETE FROM codes WHERE expires_at <= ? OR device_id = ?', now, deviceId);
    let code: string;
    do {
      code = randomCode();
    } while (this.sql.exec('SELECT 1 FROM codes WHERE code = ?', code).toArray().length > 0);
    const expiresAt = now + CODE_TTL_MS;
    this.sql.exec('INSERT INTO codes (code, device_id, expires_at) VALUES (?, ?, ?)', code, deviceId, expiresAt);
    return { code, expires_at: expiresAt };
  }

  /** 认领配对码：成功即作废并返回 deviceId；失败计入该 IP 的限速。 */
  claim(code: string, ip: string): ClaimResult {
    const now = Date.now();
    this.sql.exec('DELETE FROM claim_failures WHERE at <= ?', now - CLAIM_FAILURE_WINDOW_MS);
    const failures = this.sql
      .exec<{ n: number }>('SELECT COUNT(*) AS n FROM claim_failures WHERE ip = ?', ip)
      .one().n;
    if (failures >= CLAIM_FAILURE_LIMIT) return { ok: false, reason: 'rate_limited' };

    const row = /^\d{6}$/.test(code)
      ? this.sql
          .exec<{ device_id: string; expires_at: number }>(
            'SELECT device_id, expires_at FROM codes WHERE code = ?',
            code,
          )
          .toArray()[0]
      : undefined;

    if (!row || row.expires_at <= now) {
      if (row) this.sql.exec('DELETE FROM codes WHERE code = ?', code);
      this.sql.exec('INSERT INTO claim_failures (ip, at) VALUES (?, ?)', ip, now);
      return { ok: false, reason: 'invalid' };
    }

    this.sql.exec('DELETE FROM codes WHERE code = ?', code);
    return { ok: true, deviceId: row.device_id };
  }
}
