/**
 * youtube/chromeLogin.ts — 借用户 Chrome 里已登录的 YouTube 账号（只在 macOS）。
 *
 * 有的网络（IP 被 YouTube 标记）下，不登录取视频一律被「请登录证明你不是机器人」拦住；app 里登 Google
 * 又会被判成不安全的浏览器。所以在用户点了同意之后，读 Chrome 主账号的 youtube.com cookie 给取流用：
 * - 只读 youtube.com 这一个域的 cookie，不上传；交给 yt-dlp 时写成一个只有本人可读的临时文件，用完即删；
 * - Chrome 把 cookie 加密存着，钥匙串里的「Chrome Safe Storage」是密钥，读它时 macOS 会弹窗请用户允许；
 * - Cookies 库 Chrome 开着时也在写，先拷一份到临时目录再读，读完删掉。
 *
 * Windows 上 Chrome 127 起改用 App-Bound 加密，外部程序解不开，这里直接报「暂不支持」。
 */
import { execFile } from 'node:child_process';
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type ChromeLoginErrorCode = 'unsupported-platform' | 'no-chrome' | 'no-login' | 'keychain-denied';

export class ChromeLoginError extends Error {
  constructor(readonly code: ChromeLoginErrorCode, message: string) {
    super(message);
    this.name = 'ChromeLoginError';
  }
}

/** 这几个 cookie 至少有一个，才算这个 Chrome 账号登录了 YouTube */
const LOGIN_COOKIE_NAMES = ['SID', '__Secure-3PSID', 'LOGIN_INFO'];

export function chromeDataDir(home = homedir()): string {
  return path.join(home, 'Library/Application Support/Google/Chrome');
}

/** Local State 里的账号目录，最近用过的排前面；读不出来就只试 Default */
export function profileOrder(localStateJson: string | null): string[] {
  try {
    const state = JSON.parse(localStateJson ?? '') as { profile?: { last_used?: string; info_cache?: Record<string, unknown> } };
    const all = Object.keys(state.profile?.info_cache ?? {});
    const last = state.profile?.last_used;
    const ordered = last && all.includes(last) ? [last, ...all.filter(p => p !== last)] : all;
    return ordered.length ? ordered : ['Default'];
  } catch {
    return ['Default'];
  }
}

/** Chrome 的 Cookies 库在账号目录下，新版本挪进了 Network/ */
export function cookieDbPath(dataDir: string, profile: string): string | null {
  for (const rel of ['Network/Cookies', 'Cookies']) {
    const p = path.join(dataDir, profile, rel);
    if (existsSync(p)) return p;
  }
  return null;
}

/** macOS 上 Chrome 用钥匙串密码派生 AES 密钥：PBKDF2-SHA1，盐 saltysalt，1003 轮，16 字节 */
export function chromeCookieKey(password: string): Buffer {
  return pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
}

/**
 * 解一条 v10 加密的 cookie 值。库版本 ≥ 24 时明文前面多 32 字节 host_key 的 SHA-256，要去掉。
 * 不是 v10 或者解不开返回 null。
 */
export function decryptChromeCookie(encrypted: Uint8Array, key: Buffer, hostKey: string, dbVersion: number): string | null {
  const buf = Buffer.from(encrypted);
  if (buf.length <= 3 || buf.subarray(0, 3).toString('latin1') !== 'v10') return null;
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    let plain = Buffer.concat([decipher.update(buf.subarray(3)), decipher.final()]);
    if (dbVersion >= 24 && plain.length >= 32 && plain.subarray(0, 32).equals(createHash('sha256').update(hostKey).digest())) {
      plain = plain.subarray(32);
    }
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

interface CookieRow {
  host_key: string;
  name: string;
  value: string;
  encrypted_value: Uint8Array;
  path: string;
  is_secure: number;
  /** 1601-01-01 起的秒数（SQL 里先除掉微秒：原值超出 JS 安全整数，node:sqlite 读原值会报错） */
  expires_secs: number;
}

export interface ChromeCookie {
  domain: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  /** Unix 秒；0 = 会话 cookie */
  expires: number;
}

/** Chrome 的过期时间从 1601-01-01 起算（这里已换成秒）；0 表示会话 cookie */
export function chromeTimeToUnix(secondsSince1601: number): number {
  if (!secondsSince1601) return 0;
  return Math.max(0, Math.floor(secondsSince1601) - 11_644_473_600);
}

interface YouTubeCookies {
  rows: CookieRow[];
  dbVersion: number;
}

function readYouTubeRows(dbFile: string): YouTubeCookies {
  const dir = mkdtempSync(path.join(tmpdir(), 'wenji-yt-'));
  try {
    const copy = path.join(dir, 'Cookies');
    copyFileSync(dbFile, copy);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      const meta = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: string } | undefined;
      const rows = db.prepare(
        "SELECT host_key, name, value, encrypted_value, path, is_secure, expires_utc / 1000000 AS expires_secs FROM cookies WHERE host_key = 'youtube.com' OR host_key LIKE '%.youtube.com'",
      ).all() as unknown as CookieRow[];
      return { rows, dbVersion: Number(meta?.value ?? 0) };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function hasLoginCookie(rows: Array<{ name: string }>): boolean {
  return rows.some(r => LOGIN_COOKIE_NAMES.includes(r.name));
}

/** 写成 Netscape cookies.txt（yt-dlp 的 --cookies 读这个格式） */
export function netscapeCookieFile(cookies: readonly ChromeCookie[]): string {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const c of cookies) {
    if (!c.value || /[\t\r\n]/.test(c.name + c.value)) continue;
    const domain = c.domain;
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    lines.push([domain, includeSub, c.path || '/', c.secure ? 'TRUE' : 'FALSE', String(c.expires), c.name, c.value].join('\t'));
  }
  return `${lines.join('\n')}\n`;
}

function keychainPassword(): Promise<string> {
  return new Promise((resolve, reject) => {
    // 用户可能要想一会儿再点「允许」，给足时间
    execFile('security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage'], { timeout: 120_000 }, (err, stdout) => {
      const pass = String(stdout ?? '').trim();
      if (err || !pass) reject(new ChromeLoginError('keychain-denied', 'Keychain access to Chrome Safe Storage was denied'));
      else resolve(pass);
    });
  });
}

/** 读 Chrome 里登录了 YouTube 的那个账号的 youtube.com cookie */
export async function readChromeYouTubeCookies(): Promise<ChromeCookie[]> {
  if (process.platform !== 'darwin') {
    throw new ChromeLoginError('unsupported-platform', 'Borrowing the Chrome login is only supported on macOS');
  }
  const dataDir = chromeDataDir();
  if (!existsSync(dataDir)) throw new ChromeLoginError('no-chrome', 'Chrome is not installed');
  let localState: string | null = null;
  try {
    localState = readFileSync(path.join(dataDir, 'Local State'), 'utf8');
  } catch { /* 没有就只试 Default */ }

  let found: YouTubeCookies | null = null;
  for (const profile of profileOrder(localState)) {
    const dbFile = cookieDbPath(dataDir, profile);
    if (!dbFile) continue;
    let cookies: YouTubeCookies;
    try {
      cookies = readYouTubeRows(dbFile);
    } catch {
      continue;
    }
    if (hasLoginCookie(cookies.rows)) {
      found = cookies;
      break;
    }
  }
  if (!found) throw new ChromeLoginError('no-login', 'No Chrome profile is signed in to YouTube');

  const key = chromeCookieKey(await keychainPassword());
  const { rows, dbVersion } = found;
  const cookies = rows
    .map(r => ({
      domain: r.host_key,
      name: r.name,
      value: r.value || decryptChromeCookie(r.encrypted_value, key, r.host_key, dbVersion) || '',
      path: r.path,
      secure: !!r.is_secure,
      expires: chromeTimeToUnix(r.expires_secs),
    }))
    .filter(c => c.value);
  if (!hasLoginCookie(cookies)) throw new ChromeLoginError('keychain-denied', 'Could not decrypt the Chrome cookies');
  return cookies;
}
