import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { providerOptions, REFRESH_TOKEN_IDLE_TTL_SECONDS } from '../src/index';
import { BASE, connectDevice, newDevice, rpc, type TestDevice } from './helpers';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkce() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

async function register(redirectUris: string[] = [CALLBACK]) {
  return SELF.fetch(`${BASE}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
}

async function pairCode(dev: TestDevice): Promise<string> {
  const res = await SELF.fetch(`${BASE}/pair/code?device_id=${dev.deviceId}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${dev.secret}` },
  });
  return (await res.json<{ code: string }>()).code;
}

/** 走到「配对码页面已打开」：返回 handle、cookie 与 PKCE */
async function openAuthorizePage() {
  const client = await (await register()).json<{ client_id: string }>();
  const { verifier, challenge } = await pkce();
  const url = new URL(`${BASE}/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st-123',
    scope: 'mcp',
    resource: `${BASE}/mcp`,
  }).toString();
  const page = await SELF.fetch(url, { redirect: 'manual' });
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain('连接深读 / Connect ReadingWiki');
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  expect(handle).toBeTruthy();
  const cookie = page.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { clientId: client.client_id, verifier, handle: handle!, cookie };
}

function submitCode(page: { handle: string; cookie: string }, code: string, ip: string) {
  return SELF.fetch(`${BASE}/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: page.cookie,
      'CF-Connecting-IP': ip,
    },
    body: new URLSearchParams({ handle: page.handle, code }).toString(),
  });
}

describe('OAuth + 配对码整链', () => {
  it('发现文档可取', async () => {
    const as = await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server`);
    expect(as.status).toBe(200);
    const meta = await as.json<any>();
    expect(meta.registration_endpoint).toBe(`${BASE}/register`);
    expect(meta.scopes_supported).toEqual(['mcp']);
    const pr = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(pr.status).toBe(200);
    expect((await pr.json<any>()).resource).toBe(`${BASE}/mcp`);
    const root = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource`);
    expect(root.status).toBe(200);
    expect((await root.json<any>()).resource).toBe(`${BASE}/mcp`);
  });

  it('refresh 有效期随使用顺延 90 天（一次配对长期有效）', () => {
    expect(REFRESH_TOKEN_IDLE_TTL_SECONDS).toBe(90 * 24 * 60 * 60);
    expect(providerOptions(env).refreshTokenIdleTTL).toBe(REFRESH_TOKEN_IDLE_TTL_SECONDS);
  });

  it('没 token 打 /mcp 401', async () => {
    const res = await SELF.fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rpc('ping')),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata');
  });

  it('DCR 拒绝不在白名单里的回调', async () => {
    expect((await register(['https://evil.example.com/cb'])).status).toBe(400);
    expect((await register(['http://127.0.0.1:33418/callback'])).status).toBe(201);
  });

  it('注册 → 配对码授权 → 换 token → 用 token 调 /mcp', async () => {
    const dev = newDevice();
    const device = await connectDevice(dev, {
      onCall: (frame) =>
        frame.method === 'tools/list'
          ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: 'pong' }] },
    });

    const page = await openAuthorizePage();
    const ip = `ip-${crypto.randomUUID()}`;

    const code = await pairCode(dev);

    // 错码：页面重出，带错误行，handle 不被消耗
    const wrong = await submitCode(page, code === '000000' ? '111111' : '000000', ip);
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain('配对码不对或已过期 / Wrong or expired code');

    const ok = await submitCode(page, code, ip);
    expect(ok.status).toBe(302);
    const location = new URL(ok.headers.get('Location')!);
    expect(`${location.origin}${location.pathname}`).toBe(CALLBACK);
    expect(location.searchParams.get('state')).toBe('st-123');
    const authCode = location.searchParams.get('code')!;
    expect(authCode).toBeTruthy();

    const tokenRes = await SELF.fetch(`${BASE}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: CALLBACK,
        client_id: page.clientId,
        code_verifier: page.verifier,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = await tokenRes.json<any>();
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();

    const call = (body: unknown) =>
      SELF.fetch(`${BASE}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${tokens.access_token}`,
        },
        body: JSON.stringify(body),
      });

    const init = await call(rpc('initialize', { protocolVersion: '2025-11-25' }));
    expect((await init.json<any>()).result.protocolVersion).toBe('2025-11-25');
    const list = await call(rpc('tools/list'));
    expect((await list.json<any>()).result.tools[0].name).toBe('echo');
    const result = await call(rpc('tools/call', { name: 'echo', arguments: {} }));
    expect((await result.json<any>()).result.content[0].text).toBe('pong');

    // 码用过即废：同一页再提交被拒（码已失效）
    const reused = await submitCode(page, code, ip);
    expect(reused.status).toBe(400);

    // refresh 换新 token，新 token 照样能用
    const refreshed = await SELF.fetch(`${BASE}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: page.clientId,
      }).toString(),
    });
    expect(refreshed.status).toBe(200);
    const renewed = await refreshed.json<any>();
    expect(renewed.refresh_token).toBeTruthy();
    const ping = await SELF.fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${renewed.access_token}` },
      body: JSON.stringify(rpc('ping')),
    });
    expect((await ping.json<any>()).result).toEqual({});

    device.ws.close(1000, 'bye');
  });

  it('同一 IP 连错 5 次后 429', async () => {
    const page = await openAuthorizePage();
    const ip = `ip-${crypto.randomUUID()}`;
    for (let i = 0; i < 5; i++) {
      expect((await submitCode(page, 'abcdef', ip)).status).toBe(400);
    }
    expect((await submitCode(page, 'abcdef', ip)).status).toBe(429);
  });
});
