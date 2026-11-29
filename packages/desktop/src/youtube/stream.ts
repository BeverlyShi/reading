/**
 * youtube/stream.ts — 「在 app 里播放」：用 yt-dlp 取 YouTube 视频的直连地址，给界面的 <video> 放。
 *
 * 为什么不只用嵌入播放器：有的网络下 YouTube 嵌入一律弹「请登录证明你不是机器人」，app 里又登不了 Google。
 * 为什么用 yt-dlp：YouTube 的取流规则经常变，yt-dlp 几乎天天跟着更新；自己追等于维护一个爬虫。
 * 2026-11 实测 YouTube.js + BotGuard 令牌在 Electron 里流请求大多 403，yt-dlp 走嵌入播放器身份稳定可用。
 *
 * 流程：
 *   1. 先不登录跑 yt-dlp；
 *   2. 被要求登录、且用户同意过借 Chrome 登录 → 读 Chrome 的 youtube.com cookie（chromeLogin.ts），
 *      写成只有本人可读的临时 cookies.txt 交给 yt-dlp，跑完即删（读到的登录在内存里留半小时，免得反复弹钥匙串）；
 *      没同意过就回 login-needed，界面去问用户。
 * yt-dlp 解 YouTube 的 JS 题要一个 JS 运行环境：借 app 自己的 Electron（ELECTRON_RUN_AS_NODE=1 时就是 Node）。
 * 取到的地址按 expire 缓存，到期前同一视频不重复取。
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registerCommand } from '../commands';
import {
  ChromeLoginError,
  netscapeCookieFile,
  readChromeYouTubeCookies,
  type ChromeCookie,
  type ChromeLoginErrorCode,
} from './chromeLogin';
import {
  classifyYtDlpError,
  isVideoId,
  parseYtDlpJson,
  streamExpiresAt,
  YTDLP_FORMAT,
  ytDlpErrorReason,
  type YtDlpFailure,
} from './streamUtils';
import { currentToolProgress, ensureYtDlp, isYtDlpInstalled } from './ytDlpTool';

export type StreamFailure = YtDlpFailure | 'still-blocked' | 'tool-unavailable' | ChromeLoginErrorCode;

export type StreamResult =
  | { ok: true; url: string; quality: string | null; expiresAt: number; usedLogin: boolean }
  | { ok: false; code: StreamFailure; reason?: string };

type Success = Extract<StreamResult, { ok: true }>;

const RUN_TIMEOUT_MS = 90_000;

/** 这次运行里不登录已经被拦过：同意借登录后就直接走登录，省一轮 */
let anonymousBlocked = false;
const cache = new Map<string, Success>();
/** 读过的 Chrome 登录在内存里留半小时：免得每个视频都弹一次钥匙串 */
const LOGIN_TTL_MS = 30 * 60_000;
let loginCookies: { cookies: ChromeCookie[]; at: number } | null = null;
const running = new Set<ChildProcess>();

export interface YtDlpRun {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * 跑一次 yt-dlp（取流、字幕、下音频共用）。timeoutMs 缺省 90 秒；onStdout 收逐块输出（下载进度用），
 * 输出照样整段攒着回给调用方。
 */
export function runYtDlp(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number; onStdout?: (chunk: string) => void } = {},
): Promise<YtDlpRun> {
  return new Promise(resolve => {
    const child = execFile(
      bin,
      args,
      {
        timeout: opts.timeoutMs ?? RUN_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        running.delete(child);
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? Number((err as { code: number }).code) : 1) : 0;
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') + (err && !stderr ? err.message : '') });
      },
    );
    if (opts.onStdout) child.stdout?.on('data', chunk => opts.onStdout!(String(chunk)));
    running.add(child);
  });
}

/** yt-dlp 的公共参数：不读用户配置、不刷警告、只要这一个视频；把 app 自己的可执行文件当 Node 用（env 里有 ELECTRON_RUN_AS_NODE=1） */
export function baseYtDlpArgs(): string[] {
  return ['--no-config', '--no-warnings', '--no-playlist', '--js-runtimes', `node:${process.execPath}`];
}

export function watchUrlOf(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/** 借 Chrome 登录：读到的 cookie 写成只有本人可读的临时 cookies.txt，fn 跑完即删 */
async function withChromeCookieFile<T>(fn: (cookieFile: string) => Promise<T>): Promise<T> {
  if (!loginCookies || Date.now() - loginCookies.at > LOGIN_TTL_MS) {
    loginCookies = { cookies: await readChromeYouTubeCookies(), at: Date.now() };
  }
  const { cookies } = loginCookies;
  const dir = await mkdtemp(path.join(tmpdir(), 'wenji-yt-'));
  try {
    const file = path.join(dir, 'cookies.txt');
    await writeFile(file, netscapeCookieFile(cookies), { mode: 0o600 });
    return await fn(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type LoginRunResult =
  | { ok: true; run: YtDlpRun; usedLogin: boolean }
  | { ok: false; code: StreamFailure; reason?: string };

/**
 * 跑一次要过 YouTube 登录关的 yt-dlp（字幕、下音频用；取流走下面自己的 attempt）：先不登录，
 * 被要求登录且用户同意过就借 Chrome 登录再跑；没同意过回 login-needed，由界面去问。
 * makeArgs 拿到的是 `--cookies <文件>` 这一截（不登录时为空），拼进自己的参数里。
 */
export async function runYtDlpWithLogin(
  bin: string,
  makeArgs: (cookieArgs: string[]) => string[],
  opts: { allowChromeLogin: boolean; timeoutMs?: number; onStdout?: (chunk: string) => void },
): Promise<LoginRunResult> {
  const once = async (cookieFile: string | null): Promise<LoginRunResult> => {
    const run = await runYtDlp(bin, makeArgs(cookieFile ? ['--cookies', cookieFile] : []), opts);
    if (run.code === 0) return { ok: true, run, usedLogin: !!cookieFile };
    const kind = classifyYtDlpError(run.stderr);
    return { ok: false, code: kind === 'login-needed' && cookieFile ? 'still-blocked' : kind, reason: ytDlpErrorReason(run.stderr) };
  };
  try {
    let result: LoginRunResult | null = null;
    if (!(anonymousBlocked && opts.allowChromeLogin)) {
      result = await once(null);
      if (!result.ok && result.code === 'login-needed') anonymousBlocked = true;
    }
    if ((!result || (!result.ok && result.code === 'login-needed')) && opts.allowChromeLogin) {
      result = await withChromeCookieFile(file => once(file));
    }
    if (!result) return { ok: false, code: 'failed' };
    if (!result.ok && result.code === 'still-blocked') loginCookies = null;
    return result;
  } catch (err) {
    if (err instanceof ChromeLoginError) return { ok: false, code: err.code, reason: err.message };
    return { ok: false, code: 'failed', reason: err instanceof Error ? err.message : String(err) };
  }
}

async function attempt(bin: string, videoId: string, cookieFile: string | null): Promise<StreamResult> {
  const args = [
    ...baseYtDlpArgs(),
    '--no-progress',
    '-f', YTDLP_FORMAT,
    '-j',
    ...(cookieFile ? ['--cookies', cookieFile] : []),
    '--', watchUrlOf(videoId),
  ];
  const { code, stdout, stderr } = await runYtDlp(bin, args);
  if (code === 0) {
    const picked = parseYtDlpJson(stdout);
    if (!picked) return { ok: false, code: 'no-format' };
    return { ok: true, url: picked.url, quality: picked.quality, expiresAt: streamExpiresAt(picked.url), usedLogin: !!cookieFile };
  }
  const kind = classifyYtDlpError(stderr);
  return { ok: false, code: kind === 'login-needed' && cookieFile ? 'still-blocked' : kind, reason: ytDlpErrorReason(stderr) };
}

function attemptWithChromeLogin(bin: string, videoId: string): Promise<StreamResult> {
  return withChromeCookieFile(file => attempt(bin, videoId, file));
}

export async function resolveYouTubeStream(videoId: string, opts: { allowChromeLogin: boolean; fresh?: boolean }): Promise<StreamResult> {
  const hit = opts.fresh ? undefined : cache.get(videoId);
  if (hit && hit.expiresAt - Date.now() > 10 * 60_000 && (opts.allowChromeLogin || !hit.usedLogin)) return hit;
  let bin: string;
  try {
    bin = await ensureYtDlp();
  } catch (err) {
    return { ok: false, code: 'tool-unavailable', reason: err instanceof Error ? err.message : String(err) };
  }
  try {
    let result: StreamResult | null = null;
    if (!(anonymousBlocked && opts.allowChromeLogin)) {
      result = await attempt(bin, videoId, null);
      if (!result.ok && result.code === 'login-needed') anonymousBlocked = true;
    }
    if ((!result || (!result.ok && result.code === 'login-needed')) && opts.allowChromeLogin) {
      result = await attemptWithChromeLogin(bin, videoId);
    }
    if (!result) return { ok: false, code: 'failed' };
    if (result.ok) cache.set(videoId, result);
    // 借了登录还被拦：可能 Chrome 里的登录已经换过，下次重新读
    if (!result.ok && result.code === 'still-blocked') loginCookies = null;
    return result;
  } catch (err) {
    if (err instanceof ChromeLoginError) return { ok: false, code: err.code, reason: err.message };
    return { ok: false, code: 'failed', reason: err instanceof Error ? err.message : String(err) };
  }
}

export function shutdownYouTubeStream(): void {
  for (const child of running) child.kill();
  running.clear();
}

registerCommand('youtube_stream_resolve', async a => {
  if (!isVideoId(a.videoId)) return { ok: false, code: 'failed', reason: 'Invalid video id' } satisfies StreamResult;
  // fresh：界面上的地址放不了了（过期 / 换了网络），跳过缓存重新取
  return resolveYouTubeStream(a.videoId, { allowChromeLogin: a.allowChromeLogin === true, fresh: a.fresh === true });
});

/** 界面据此决定加载文案：第一次要先下载播放组件 */
registerCommand('youtube_stream_tool_ready', () => isYtDlpInstalled());

/** 正在安装时的当前进度（界面中途打开时先拿一次，之后听 youtube-tool-progress 事件） */
registerCommand('youtube_stream_tool_progress', () => currentToolProgress());
