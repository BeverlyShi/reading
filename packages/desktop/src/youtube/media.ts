/**
 * youtube/media.ts — YouTube 资料「提取文字」的两步（主进程，都用 yt-dlp）：
 *   1. youtube_subtitles_transcribe：先拿视频自带的字幕（不下载视频、不计费），挑原语言那条（规则见 subtitles.ts），
 *      解析成句子级的段直接写进 transcript_segments（不分说话人）；没有能用的字幕回 found: false。
 *   2. youtube_download_audio：没有字幕时只下纯音频（m4a，格式见 AUDIO_FORMAT）到缓存 transcribe/<指纹>/，
 *      写回 books.media_path，之后界面照本地音视频走 transcribe_media（afconvert → 百炼）。
 *      放在缓存里，删书时 remove_transcribe_cache 连带清掉。画面不下，播放仍用在线流。
 * 被要求登录时沿用「在 app 里播放」的规矩：用户同意过（界面传 allowChromeLogin）才借 Chrome 的登录。
 */
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from '../commands';
import { enqueue, executor } from '../db';
import { progress, sha1Short, workDir, writeSegments } from '../transcribe';
import { baseYtDlpArgs, runYtDlpWithLogin, watchUrlOf, type StreamFailure } from './stream';
import { isVideoId } from './streamUtils';
import { AUDIO_FORMAT, captionSegments, pickSubtitleTrack, subLangsArg, ytDlpDownloadPercent, type SubtitleInfo } from './subtitles';
import { ensureYtDlp } from './ytDlpTool';

/** 下音频最长等多久：几个小时的视频在慢网络下也要下得完 */
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
/** 进度事件最多这么频繁发一次 */
const PROGRESS_EVERY_MS = 1000;

/** 命令失败：code 给界面挑文案（login-needed 去问要不要借 Chrome 登录），reason 是 yt-dlp 的原话 */
class YouTubeMediaError extends Error {
  constructor(readonly code: StreamFailure, reason?: string) {
    super(`[YOUTUBE:${code}] ${reason ?? code}`);
  }
}

function failureMessage(code: StreamFailure, reason?: string): string {
  switch (code) {
    case 'login-needed':
      return tr('YouTube 要求登录验证。', 'YouTube asked to sign in.');
    case 'unavailable':
      return tr(`这个视频放不了（私享、已删除或有地区限制）。${reason ?? ''}`, `This video isn't available (private, removed, or region-locked). ${reason ?? ''}`);
    case 'tool-unavailable':
      return tr(`YouTube 组件没装好：${reason ?? ''}`, `The YouTube component isn't installed: ${reason ?? ''}`);
    case 'no-format':
      return tr('这个视频没有能下载的音频。', 'This video has no downloadable audio.');
    default:
      return reason ?? tr('YouTube 请求失败', 'YouTube request failed');
  }
}

function fail(code: StreamFailure, reason?: string): never {
  throw new YouTubeMediaError(code, failureMessage(code, reason).trim());
}

async function ytDlpBin(): Promise<string> {
  try {
    return await ensureYtDlp();
  } catch (err) {
    fail('tool-unavailable', err instanceof Error ? err.message : String(err));
  }
}

function videoDir(videoId: string): Promise<string> {
  return workDir(sha1Short(`youtube:${videoId}`));
}

async function subtitles(bookId: string, videoId: string, allowChromeLogin: boolean) {
  const bin = await ytDlpBin();
  progress('subtitles', bookId);
  // 第一遍只要视频信息（字幕清单、原语言），不下任何东西
  const info = await runYtDlpWithLogin(
    bin,
    cookieArgs => [...baseYtDlpArgs(), '--skip-download', '--ignore-no-formats-error', '-J', ...cookieArgs, '--', watchUrlOf(videoId)],
    { allowChromeLogin },
  );
  if (!info.ok) fail(info.code, info.reason);
  let parsed: SubtitleInfo;
  try {
    parsed = JSON.parse(info.run.stdout) as SubtitleInfo;
  } catch {
    fail('failed', tr('读不懂 yt-dlp 返回的视频信息', "Couldn't read the video info from yt-dlp"));
  }
  const track = pickSubtitleTrack(parsed);
  if (!track) return { found: false as const };

  const dir = await videoDir(videoId);
  const infoFile = path.join(dir, 'info.json');
  await writeFile(infoFile, info.run.stdout);
  const clearSubs = async () => {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (name.startsWith('sub.')) await rm(path.join(dir, name), { force: true });
    }
  };
  try {
    await clearSubs();
    // 第二遍拿上一遍的信息只下这一条字幕
    const got = await runYtDlpWithLogin(
      bin,
      cookieArgs => [
        ...baseYtDlpArgs(), '--load-info-json', infoFile, '--skip-download',
        track.auto ? '--write-auto-subs' : '--write-subs',
        '--sub-langs', subLangsArg(track.lang),
        '--sub-format', 'json3/vtt/best',
        '-o', path.join(dir, 'sub.%(ext)s'),
        ...cookieArgs,
      ],
      { allowChromeLogin },
    );
    if (!got.ok) fail(got.code, got.reason);
    const file = (await readdir(dir)).find(name => name.startsWith('sub.') && /\.(json3|vtt)$/i.test(name));
    if (!file) return { found: false as const };
    const segments = captionSegments(await readFile(path.join(dir, file), 'utf8'), path.extname(file).slice(1));
    if (segments.length === 0) return { found: false as const };
    progress('writing', bookId, { sentences: segments.length });
    await writeSegments(bookId, segments.map(s => ({ ...s, speakerId: null })));
    progress('done', bookId, { sentences: segments.length, cached: false });
    return { found: true as const, lang: track.lang, auto: track.auto, segments };
  } finally {
    await clearSubs();
    await rm(infoFile, { force: true });
  }
}

/** 同一个视频的音频下载在飞时共用一个 promise（重复点「提取文字」不会写同一个文件两次） */
const audioDownloads = new Map<string, Promise<string>>();

async function findAudio(dir: string): Promise<string | null> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!/^audio\.(m4a|mp4)$/i.test(name)) continue;
    const file = path.join(dir, name);
    const st = await stat(file).catch(() => null);
    if (st && st.size > 0) return file;
  }
  return null;
}

function downloadAudio(bookId: string, videoId: string, allowChromeLogin: boolean): Promise<string> {
  const existing = audioDownloads.get(videoId);
  if (existing) return existing;
  const job = (async () => {
    const dir = await videoDir(videoId);
    let file = await findAudio(dir);
    if (!file) {
      const bin = await ytDlpBin();
      progress('download', bookId);
      let lastAt = 0;
      let buffered = '';
      const got = await runYtDlpWithLogin(
        bin,
        cookieArgs => [
          ...baseYtDlpArgs(), '--newline', '--no-mtime',
          '-f', AUDIO_FORMAT,
          '-o', path.join(dir, 'audio.%(ext)s'),
          ...cookieArgs, '--', watchUrlOf(videoId),
        ],
        {
          allowChromeLogin,
          timeoutMs: DOWNLOAD_TIMEOUT_MS,
          onStdout: chunk => {
            buffered += chunk;
            const lines = buffered.split(/\r?\n/);
            buffered = lines.pop() ?? '';
            for (const line of lines) {
              const percent = ytDlpDownloadPercent(line);
              if (percent == null || Date.now() - lastAt < PROGRESS_EVERY_MS) continue;
              lastAt = Date.now();
              progress('download', bookId, { percent: Math.round(percent) });
            }
          },
        },
      );
      // 中途失败留下的 audio.*.part 不算下好了（findAudio 不认），下次 yt-dlp 接着下
      if (!got.ok) fail(got.code, got.reason);
      file = await findAudio(dir);
      if (!file) fail('no-format');
    }
    if (bookId) await enqueue(() => executor().execute('UPDATE books SET media_path = ? WHERE id = ?', [file, bookId]));
    return file;
  })();
  audioDownloads.set(videoId, job);
  job.then(
    () => audioDownloads.delete(videoId),
    () => audioDownloads.delete(videoId),
  );
  return job;
}

registerCommand('youtube_subtitles_transcribe', async a => {
  const { bookId, videoId } = a.input ?? {};
  if (!isVideoId(videoId)) throw new Error(tr('无效的 YouTube 视频 ID', 'Invalid YouTube video ID'));
  return subtitles(String(bookId ?? ''), videoId, a.input?.allowChromeLogin === true);
});

registerCommand('youtube_download_audio', async a => {
  const { bookId, videoId } = a.input ?? {};
  if (!isVideoId(videoId)) throw new Error(tr('无效的 YouTube 视频 ID', 'Invalid YouTube video ID'));
  const mediaPath = await downloadAudio(String(bookId ?? ''), videoId, a.input?.allowChromeLogin === true);
  return { mediaPath };
});
