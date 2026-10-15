import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { BASE, connectDevice, newDevice, openDeviceSocket } from './helpers';

describe('设备鉴权与连接', () => {
  it('首次绑定后，同 id 换 secret 401', async () => {
    const dev = newDevice();
    const first = await connectDevice(dev);
    first.ws.close(1000, 'bye');
    await first.closed;

    const intruder = { deviceId: dev.deviceId, secret: newDevice().secret };
    const res = await openDeviceSocket(intruder);
    expect(res.status).toBe(401);

    const again = await connectDevice(dev);
    again.ws.close(1000, 'bye');
  });

  it('格式不对的凭据 401，非 WebSocket 426', async () => {
    const res = await SELF.fetch(`${BASE}/device?device_id=not-a-uuid`, {
      headers: { Upgrade: 'websocket', Authorization: 'Bearer abc' },
    });
    expect(res.status).toBe(401);
    const dev = newDevice();
    const plain = await SELF.fetch(`${BASE}/device?device_id=${dev.deviceId}`, {
      headers: { Authorization: `Bearer ${dev.secret}` },
    });
    expect(plain.status).toBe(426);
  });

  it('第二条连接踢掉旧的（4001 replaced）', async () => {
    const dev = newDevice();
    const first = await connectDevice(dev);
    const second = await connectDevice(dev, { onCall: () => ({ content: [], from: 'second' }) });
    const closed = await first.closed;
    expect(closed.code).toBe(4001);
    expect(closed.reason).toBe('replaced');
    second.ws.close(1000, 'bye');
  });

  it('/pair/code 走同一套设备鉴权', async () => {
    const dev = newDevice();
    const ok = await SELF.fetch(`${BASE}/pair/code?device_id=${dev.deviceId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dev.secret}` },
    });
    expect(ok.status).toBe(200);
    const bad = await SELF.fetch(`${BASE}/pair/code?device_id=${dev.deviceId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newDevice().secret}` },
    });
    expect(bad.status).toBe(401);
  });

  it('/healthz 200', async () => {
    const res = await SELF.fetch(`${BASE}/healthz`);
    expect(res.status).toBe(200);
  });
});
