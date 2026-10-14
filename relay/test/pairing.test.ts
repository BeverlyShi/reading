import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Pairing } from '../src/pairing';

const pairing = () => env.PAIRING.get(env.PAIRING.idFromName('global'));
const ip = () => `ip-${crypto.randomUUID()}`;

describe('配对码', () => {
  it('申请 → 认领成功 → 再认领失败', async () => {
    const deviceId = crypto.randomUUID();
    const issued = await pairing().issue(deviceId);
    expect(issued.code).toMatch(/^\d{6}$/);
    expect(issued.expires_at - Date.now()).toBeGreaterThan(9 * 60 * 1000);

    const from = ip();
    expect(await pairing().claim(issued.code, from)).toEqual({ ok: true, deviceId });
    expect(await pairing().claim(issued.code, from)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('同一设备再申请，旧码作废', async () => {
    const deviceId = crypto.randomUUID();
    const first = await pairing().issue(deviceId);
    const second = await pairing().issue(deviceId);
    if (first.code !== second.code) {
      expect(await pairing().claim(first.code, ip())).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(await pairing().claim(second.code, ip())).toEqual({ ok: true, deviceId });
  });

  it('过期的码认领失败', async () => {
    const deviceId = crypto.randomUUID();
    const issued = await pairing().issue(deviceId);
    await runInDurableObject(pairing(), (_instance: Pairing, state) => {
      state.storage.sql.exec('UPDATE codes SET expires_at = ? WHERE code = ?', Date.now() - 1, issued.code);
    });
    expect(await pairing().claim(issued.code, ip())).toEqual({ ok: false, reason: 'invalid' });
  });

  it('同一 IP 每分钟 5 次失败后限速，换 IP 不受影响', async () => {
    const from = ip();
    for (let i = 0; i < 5; i++) {
      expect(await pairing().claim('abcdef', from)).toEqual({ ok: false, reason: 'invalid' });
    }
    const deviceId = crypto.randomUUID();
    const issued = await pairing().issue(deviceId);
    expect(await pairing().claim(issued.code, from)).toEqual({ ok: false, reason: 'rate_limited' });
    expect(await pairing().claim(issued.code, ip())).toEqual({ ok: true, deviceId });
  });
});
