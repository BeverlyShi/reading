/**
 * youtubePlayback.ts — YouTube 视频「在 app 里播放」的前端一侧：单机偏好 + 调主进程取流。
 *
 * 偏好落 localStorage（settings 表没有通用 kv，同 transcribePrefs）：
 * - youtube.player = 'native' | 'embed'：上次选的播放方式，下次打开视频照用；
 * - youtube.chromeLogin = 'granted'：用户同意过借用 Chrome 里的 YouTube 登录。
 * 取流在主进程（packages/desktop/src/youtube/stream.ts，用 yt-dlp）。
 */
import { invoke, listen, type Unlisten } from '@/platform';

const PLAYER_KEY = 'youtube.player';
const CHROME_LOGIN_KEY = 'youtube.chromeLogin';

export type YouTubePlayerMode = 'embed' | 'native';

export type YouTubeStreamFailure =
  | 'login-needed'
  | 'still-blocked'
  | 'unavailable'
  | 'no-format'
  | 'tool-unavailable'
  | 'unsupported-platform'
  | 'no-chrome'
  | 'no-login'
  | 'keychain-denied'
  | 'failed';

export type YouTubeStreamResult =
  | { ok: true; url: string; quality: string | null; expiresAt: number; usedLogin: boolean }
  | { ok: false; code: YouTubeStreamFailure; reason?: string };

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 存不了就只管这一次 */
  }
}

export function getYouTubePlayerMode(): YouTubePlayerMode {
  return read(PLAYER_KEY) === 'native' ? 'native' : 'embed';
}

export function setYouTubePlayerMode(mode: YouTubePlayerMode): void {
  write(PLAYER_KEY, mode);
}

export function hasChromeLoginConsent(): boolean {
  return read(CHROME_LOGIN_KEY) === 'granted';
}

export function grantChromeLoginConsent(): void {
  write(CHROME_LOGIN_KEY, 'granted');
}

/** fresh：手上的地址放不了了（约 6 小时过期 / 换了网络），跳过主进程的缓存重新取 */
export function resolveYouTubeStream(videoId: string, allowChromeLogin: boolean, fresh = false): Promise<YouTubeStreamResult> {
  return invoke<YouTubeStreamResult>('youtube_stream_resolve', { videoId, allowChromeLogin, ...(fresh ? { fresh: true } : {}) });
}

/** 播放组件（yt-dlp）装好没有：没装的话第一次要先下载，加载文案不同 */
export async function isYouTubeToolReady(): Promise<boolean> {
  try {
    return await invoke<boolean>('youtube_stream_tool_ready');
  } catch {
    return false;
  }
}

/** 第一次装播放组件的进度（主进程 youtube/ytDlpTool.ts 推的 youtube-tool-progress 事件） */
export interface YouTubeToolProgress {
  phase: 'download' | 'verify' | 'unpack' | 'first-run';
  received: number;
  /** 0 = 不知道总大小 */
  total: number;
}

/** 先拿一次当前进度（安装已经在进行时），再持续收新进度；返回取消订阅 */
export async function watchYouTubeToolProgress(onProgress: (p: YouTubeToolProgress) => void): Promise<Unlisten> {
  const unlisten = await listen<YouTubeToolProgress>('youtube-tool-progress', e => onProgress(e.payload));
  try {
    const current = await invoke<YouTubeToolProgress | null>('youtube_stream_tool_progress');
    if (current) onProgress(current);
  } catch {
    /* 拿不到就等事件 */
  }
  return unlisten;
}
