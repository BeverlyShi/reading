#!/usr/bin/env node
// 命令行走一遍 OAuth（DCR → 配对码页 → 换 token），打印 access token，供 curl / Inspector 调 /mcp。
// 配对码默认用 relay/.fake-device.json 那台假设备现申请，相当于「用户在授权页输入了 app 上的码」；
// --identity-file 指向深读 app 数据目录下的 relay_device.json，就是拿真 app 那台设备配对。
//
//   node scripts/get-token.mjs [--base https://mcp.readingwiki.com] [--identity-file <path>]
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REDIRECT_URI = 'http://127.0.0.1:33418/callback';

const argv = process.argv.slice(2);
const argValue = (flag) => {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
};
const BASE = (argValue('--base') ?? 'https://mcp.readingwiki.com').replace(/\/$/, '');
const IDENTITY_FILE = argValue('--identity-file') ?? fileURLToPath(new URL('../.fake-device.json', import.meta.url));

if (!existsSync(IDENTITY_FILE)) {
  console.error(`找不到设备身份文件 ${IDENTITY_FILE}（假设备先跑一次 node scripts/fake-device.mjs 生成）`);
  process.exit(1);
}
// 两种身份文件：假设备的 { deviceId, secret }，app 的 { device_id, device_secret }
const raw = JSON.parse(readFileSync(IDENTITY_FILE, 'utf8'));
const identity = { deviceId: raw.deviceId ?? raw.device_id, secret: raw.secret ?? raw.device_secret };
const b64url = (buf) => buf.toString('base64url');

async function must(res, what) {
  if (!res.ok && res.status !== 302) throw new Error(`${what} 失败：HTTP ${res.status} ${await res.text()}`);
  return res;
}

// 1. 动态注册客户端
const client = await (
  await must(
    await fetch(`${BASE}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'get-token script',
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    }),
    '注册',
  )
).json();

// 2. 打开配对码页面（拿 handle 与绑定 cookie）
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash('sha256').update(verifier).digest());
const authorizeUrl = new URL(`${BASE}/authorize`);
authorizeUrl.search = new URLSearchParams({
  response_type: 'code',
  client_id: client.client_id,
  redirect_uri: REDIRECT_URI,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: b64url(randomBytes(8)),
  scope: 'mcp',
  resource: `${BASE}/mcp`,
}).toString();
const page = await must(await fetch(authorizeUrl, { redirect: 'manual' }), '打开授权页');
const html = await page.text();
const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
const cookie = page.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ');
if (!handle) throw new Error('授权页里没找到 handle');

// 3. 假设备申请配对码
const pairUrl = new URL(`${BASE}/pair/code`);
pairUrl.searchParams.set('device_id', identity.deviceId);
const { code } = await (
  await must(
    await fetch(pairUrl, { method: 'POST', headers: { Authorization: `Bearer ${identity.secret}` } }),
    '申请配对码',
  )
).json();

// 4. 提交配对码 → 302 带授权码
const submitted = await fetch(`${BASE}/authorize`, {
  method: 'POST',
  redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
  body: new URLSearchParams({ handle, code }).toString(),
});
if (submitted.status !== 302) throw new Error(`提交配对码失败：HTTP ${submitted.status}`);
const authCode = new URL(submitted.headers.get('Location')).searchParams.get('code');

// 5. 换 token
const tokens = await (
  await must(
    await fetch(`${BASE}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: REDIRECT_URI,
        client_id: client.client_id,
        code_verifier: verifier,
      }).toString(),
    }),
    '换 token',
  )
).json();

console.log(tokens.access_token);
