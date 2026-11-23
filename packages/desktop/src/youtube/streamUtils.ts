/**
 * youtube/streamUtils.ts — app 内播放 YouTube 用到的纯函数（不碰 electron，测试直接 import）。
 */

export const VIDEO_ID_RE = /^[\w-]{11}$/;

export function isVideoId(id: unknown): id is string {
  return typeof id === 'string' && VIDEO_ID_RE.test(id);
}

/**
 * yt-dlp 官方发布页上各平台的「目录版」压缩包和包里的可执行文件；没有的平台返回 null。
 * macOS 的包实测过（2026.10.26）；Windows / Linux 包里的文件名按发布页命名规则推的，装完会先试跑一次校验。
 */
export function ytDlpArchive(platform: NodeJS.Platform, arch: string): { archive: string; exe: string } | null {
  if (platform === 'darwin') return { archive: 'yt-dlp_macos.zip', exe: 'yt-dlp_macos' };
  if (platform === 'win32') {
    if (arch === 'arm64') return { archive: 'yt-dlp_win_arm64.zip', exe: 'yt-dlp.exe' };
    if (arch === 'ia32') return { archive: 'yt-dlp_win_x86.zip', exe: 'yt-dlp.exe' };
    return { archive: 'yt-dlp_win.zip', exe: 'yt-dlp.exe' };
  }
  if (platform === 'linux') {
    if (arch === 'arm64') return { archive: 'yt-dlp_linux_aarch64.zip', exe: 'yt-dlp_linux_aarch64' };
    if (arch === 'x64') return { archive: 'yt-dlp_linux.zip', exe: 'yt-dlp_linux' };
  }
  return null;
}

/** 从发布页的 SHA2-256SUMS 里找某个文件的 sha256（小写十六进制） */
export function sha256For(sums: string, assetName: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m && m[2].trim() === assetName) return m[1].toLowerCase();
  }
  return null;
}

/**
 * 只要音画合一、<video> 能直接放的 mp4（通常是 360p 的 itag 18）；没有就退而求其次挑任意合一的直链。
 * 分轨（高清）要另外合成，第一版不做。
 */
export const YTDLP_FORMAT = 'best[ext=mp4][vcodec!=none][acodec!=none][protocol^=http]/best[vcodec!=none][acodec!=none][protocol^=http]';

export type YtDlpFailure = 'login-needed' | 'unavailable' | 'no-format' | 'failed';

/** 把 yt-dlp 的报错归类：要登录 / 视频本身放不了 / 没有能直接放的格式 / 其他 */
export function classifyYtDlpError(stderr: string): YtDlpFailure {
  const text = stderr.toLowerCase();
  if (/not a bot|sign in to confirm|login_required|use --cookies/.test(text)) return 'login-needed';
  if (/requested format is not available|only images are available/.test(text)) return 'no-format';
  if (/video unavailable|private video|this video is unavailable|has been removed|members-only|age-restricted|not available in your country/.test(text)) {
    return 'unavailable';
  }
  return 'failed';
}

/** yt-dlp 报错里给人看的那一句（最后一条 ERROR:），去掉前缀 */
export function ytDlpErrorReason(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/).filter(l => l.startsWith('ERROR:'));
  const last = lines.at(-1);
  return last ? last.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?/, '').slice(0, 300) : undefined;
}

/** 读 yt-dlp -j 输出里选中的那个格式 */
export function parseYtDlpJson(stdout: string): { url: string; quality: string | null } | null {
  try {
    const data = JSON.parse(stdout) as { url?: unknown; height?: unknown; format_note?: unknown };
    if (typeof data.url !== 'string' || !/^https:\/\//.test(data.url)) return null;
    const height = typeof data.height === 'number' && data.height > 0 ? `${data.height}p` : null;
    const note = typeof data.format_note === 'string' && data.format_note ? data.format_note : null;
    return { url: data.url, quality: height ?? note };
  } catch {
    return null;
  }
}

/** 视频地址里 expire= 是到期的 Unix 秒；读不出来按 5 小时算 */
export function streamExpiresAt(url: string, now = Date.now()): number {
  try {
    const expire = Number(new URL(url).searchParams.get('expire'));
    if (Number.isFinite(expire) && expire > 0) return expire * 1000;
  } catch { /* 走默认 */ }
  return now + 5 * 3600_000;
}
