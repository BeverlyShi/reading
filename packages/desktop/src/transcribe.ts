/**
 * transcribe.ts — 视频/音频转写（原 src-tauri/src/transcribe.rs，逐段搬来）。
 *
 * 阿里云百炼录音文件识别异步 API（模型见 @reading/core/transcribe，带说话人分离）：提交 task → 轮询 → 取结果。
 * 两条链路共用一个异步内核，差别只在怎么拿到云端可访问的音频地址：
 *   - 本地视频/音频（含已下载到本地的播客）：mac 自带 afconvert 抽单声道音频 → 上传百炼临时存储得
 *     oss:// 链接（Windows 和 Tauri 版一样不支持）；
 *   - 播客还没下载：先下载到本地（供点句跳播，download_media 单独也能调）→ 用重定向后的最终直链。
 * 转写结果按「模型 + 文件指纹」缓存（和 Tauri 版同一个缓存目录），同一文件同一模型重转不再计费；force 跳过缓存。
 * 时长超过两小时不开说话人分离（官方建议上限），进度事件里带 note 告诉界面。
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_IDENTIFIER } from '@reading/core/paths';
import {
  NOTE_NO_DIARIZATION_OVER_2H,
  TRANSCRIBE_MODEL,
  buildAsrParameters,
  cacheUsable,
  detectMp3Truncation,
  fingerprintSource,
  id3v2TagSize,
  parseAfinfoDuration,
  parseTranscriptionResult,
  type AsrParameters,
  type MediaTruncation,
} from '@reading/core/transcribe';
import { isUiEn, tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { enqueue, executor } from './db';
import { emit } from './ipc';
import { allowMediaFile } from './protocol';

const AUTH_FAIL_TAG = '[AUTH]';
const ASR_SUBMIT_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription';
const ASR_TASK_URL = 'https://dashscope.aliyuncs.com/api/v1/tasks/';
const REMOTE_MODEL = TRANSCRIBE_MODEL;
const UPLOAD_POLICY_URL = 'https://dashscope.aliyuncs.com/api/v1/uploads';
const POLL_INTERVAL_MS = 3000;
const POLL_MAX_TRIES = 400;
const UA = 'wenji/0.1';

const MEDIA_EXTS = ['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'opus', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'];

export interface Segment {
  idx: number;
  beginMs: number;
  endMs: number;
  text: string;
  speakerId?: number | null;
}

/** 两个转写命令的返回：usage 是查询任务返回里的原样计费信息（缓存命中时取缓存里存的那份） */
export interface TranscribeOutput {
  segments: Segment[];
  usage?: unknown;
  cached: boolean;
}

const inflight = new Set<string>();
/** 同一链接的下载在飞时共用一个 promise（后台下载与点「提取文字」撞上不会写同一个文件两次） */
const downloads = new Map<string, Promise<{ mediaPath: string; finalUrl: string }>>();

export function progress(phase: string, bookId: string, extra: Record<string, unknown> = {}): void {
  emit('transcribe-progress', { phase, bookId, ...extra });
}

export function sha1Short(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

function fingerprint(mediaPath: string): string {
  try {
    const st = statSync(mediaPath);
    return sha1Short(fingerprintSource(`${mediaPath}|${st.size}|${Math.floor(st.mtimeMs / 1000)}`));
  } catch {
    return sha1Short(fingerprintSource(mediaPath));
  }
}

/** 和 Tauri 的 app_cache_dir 同一个位置，老缓存接着用 */
function cacheRoot(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', APP_IDENTIFIER);
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), APP_IDENTIFIER);
  }
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), APP_IDENTIFIER);
}

export async function workDir(fp: string): Promise<string> {
  const dir = path.join(cacheRoot(), 'transcribe', fp);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** 校验媒体路径：解开软链、必须是普通文件、扩展名在白名单 */
export async function validateMediaPath(p: string): Promise<string> {
  let real: string;
  try {
    real = await fs.realpath(p);
  } catch (e) {
    throw new Error(tr(`无法规范化路径 '${p}': ${(e as Error).message}`, `Failed to resolve path '${p}': ${(e as Error).message}`));
  }
  const st = await fs.stat(real);
  if (!st.isFile()) throw new Error(tr(`路径不是常规文件: ${real}`, `Path is not a regular file: ${real}`));
  const ext = path.extname(real).slice(1).toLowerCase();
  if (!MEDIA_EXTS.includes(ext)) throw new Error(tr(`不支持的媒体格式: .${ext}`, `Unsupported media format: .${ext}`));
  return real;
}

function runAfconvert(fmtArgs: string[], input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/afconvert', [...fmtArgs, input, output], (err, _stdout, stderr) => {
      if (err) {
        reject(
          new Error(
            tr(
              `afconvert 抽音频失败（该文件可能无音轨）: ${String(stderr).trim() || err.message}`,
              `afconvert failed to extract audio (the file may have no audio track): ${String(stderr).trim() || err.message}`,
            ),
          ),
        );
      } else resolve();
    });
  });
}

/** 抽音频：返回 (m4a 可播放音频, wav 16k 单声道)。命中缓存跳过 */
async function extractAudio(mediaPath: string, dir: string): Promise<{ m4a: string; wav: string }> {
  if (process.platform !== 'darwin') {
    throw new Error(tr('本地视频/音频转写目前只支持 macOS', 'Local video/audio transcription is only supported on macOS for now'));
  }
  const wav = path.join(dir, 'audio_16k_mono.wav');
  const m4a = path.join(dir, 'audio.m4a');
  if (!existsSync(wav)) await runAfconvert(['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1'], mediaPath, wav);
  if (!existsSync(m4a)) {
    // 单声道 aac：体积比 wav 小一个数量级；失败不致命，回退上传 wav
    await runAfconvert(['-f', 'm4af', '-d', 'aac', '-c', '1'], mediaPath, m4a).catch(() => {});
  }
  return { m4a, wav };
}

/** 读音频时长（毫秒）：macOS 用 afinfo，读不到返回 null */
function probeDurationMs(file: string): Promise<number | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise(resolve => {
    execFile('/usr/bin/afinfo', [file], (err, stdout) => {
      resolve(err ? null : parseAfinfoDuration(String(stdout)));
    });
  });
}

export async function writeSegments(bookId: string, segments: Segment[]): Promise<void> {
  await enqueue(async () => {
    const ex = executor();
    await ex.execute('BEGIN IMMEDIATE');
    try {
      await ex.execute('DELETE FROM transcript_segments WHERE book_id = ?', [bookId]);
      for (const s of segments) {
        await ex.execute(
          'INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)',
          [bookId, s.idx, s.beginMs, s.endMs, s.text, s.speakerId ?? null],
        );
      }
      await ex.execute('COMMIT');
    } catch (e) {
      await ex.execute('ROLLBACK').catch(() => {});
      throw e;
    }
  });
}

async function loadCache(file: string): Promise<{ segments: Segment[]; usage?: unknown } | null> {
  try {
    const cache = JSON.parse(await fs.readFile(file, 'utf8')) as { segments: Segment[]; usage?: unknown };
    return cacheUsable(cache, REMOTE_MODEL) ? { segments: cache.segments, usage: cache.usage } : null;
  } catch {
    return null;
  }
}

async function saveCache(file: string, segments: Segment[], usage: unknown): Promise<void> {
  await fs.writeFile(file, JSON.stringify({ version: 2, model: REMOTE_MODEL, usage: usage ?? null, segments })).catch(() => {});
}

function authError(status: number): Error {
  return new Error(
    tr(
      `${AUTH_FAIL_TAG} 百炼 API Key 无效或未授权（HTTP ${status}）。请在「API 设置」核对填的是百炼/DashScope 的 Key 且已开通服务。`,
      `${AUTH_FAIL_TAG} Bailian API key is invalid or unauthorized (HTTP ${status}). In API settings, check that it's a Bailian/DashScope key with the service enabled.`,
    ),
  );
}

/** 上传到临时存储最多试几次（只对网络层失败重试）、每次多等多久 */
const UPLOAD_ATTEMPTS = 3;
const UPLOAD_RETRY_MS = 3000;

function megabytesOf(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** fetch 的报错只说「fetch failed」，真正的原因（ECONNRESET、超时、证书）在 cause 里 */
export function errorDetail(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = (e as Error & { cause?: unknown }).cause;
  if (!cause) return e.message;
  const code = (cause as { code?: string }).code;
  const message = cause instanceof Error ? cause.message : String(cause);
  return `${e.message}（${[code, message].filter(Boolean).join(' ')}）`;
}

/** 上传本地音频到百炼临时存储，返回 oss:// 链接（48 小时有效） */
async function uploadToDashscope(key: string, filePath: string): Promise<string> {
  const filename = path.basename(filePath);
  let policyRes: Response;
  try {
    policyRes = await fetch(`${UPLOAD_POLICY_URL}?action=getPolicy&model=${REMOTE_MODEL}`, {
      headers: { Authorization: `Bearer ${key}`, 'User-Agent': UA },
    });
  } catch (e) {
    throw new Error(tr(`取上传凭证失败: ${(e as Error).message}`, `Failed to get upload credentials: ${(e as Error).message}`));
  }
  if (policyRes.status === 401 || policyRes.status === 403) throw authError(policyRes.status);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v = (await policyRes.json().catch(() => {
    throw new Error(tr('上传凭证返回非法 JSON', 'Upload credentials returned invalid JSON'));
  })) as any;
  const d = v?.data ?? {};
  const get = (k: string): string => {
    if (typeof d[k] !== 'string') {
      throw new Error(tr(`上传凭证缺少字段 ${k}：${v?.message ?? ''}`, `Upload credentials missing field ${k}: ${v?.message ?? ''}`));
    }
    return d[k];
  };
  const objectKey = `${get('upload_dir')}/${filename}`;
  const bytes = await fs.readFile(filePath);
  const buildForm = () => {
    const form = new FormData();
    form.append('OSSAccessKeyId', get('oss_access_key_id'));
    form.append('policy', get('policy'));
    form.append('Signature', get('signature'));
    form.append('x-oss-object-acl', get('x_oss_object_acl'));
    form.append('x-oss-forbid-overwrite', get('x_oss_forbid_overwrite'));
    form.append('key', objectKey);
    form.append('success_action_status', '200');
    // file 必须最后
    form.append('file', new Blob([bytes], { type: 'application/octet-stream' }), filename);
    return form;
  };
  // 网络层失败（连接被重置、超时）重试两次：2026-11-22 一期 54 分钟的播客两次都在这一步「fetch failed」，
  // 报错里也没写底层原因。HTTP 报错（4xx / 5xx）不重试，照原样往上报
  let up: Response | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < UPLOAD_ATTEMPTS && !up; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, UPLOAD_RETRY_MS * attempt));
    try {
      up = await fetch(get('upload_host'), { method: 'POST', body: buildForm(), headers: { 'User-Agent': UA } });
    } catch (e) {
      lastError = e;
      console.warn(`[transcribe] upload attempt ${attempt + 1}/${UPLOAD_ATTEMPTS} failed (${megabytesOf(bytes.length)}): ${errorDetail(e)}`);
    }
  }
  if (!up) {
    const detail = errorDetail(lastError);
    throw new Error(tr(
      `上传音频到临时存储失败（${megabytesOf(bytes.length)}，试了 ${UPLOAD_ATTEMPTS} 次）: ${detail}`,
      `Failed to upload audio to temporary storage (${megabytesOf(bytes.length)}, ${UPLOAD_ATTEMPTS} attempts): ${detail}`,
    ));
  }
  if (!up.ok) {
    const body = (await up.text().catch(() => '')).trim();
    throw new Error(tr(`上传音频失败：HTTP ${up.status} ${body}`, `Failed to upload audio: HTTP ${up.status} ${body}`));
  }
  return `oss://${objectKey}`;
}

async function submitTask(key: string, audioUrl: string, parameters: AsrParameters): Promise<string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    'X-DashScope-Async': 'enable',
    'Content-Type': 'application/json',
    'User-Agent': UA,
  };
  if (audioUrl.startsWith('oss://')) headers['X-DashScope-OssResourceResolve'] = 'enable';
  let res: Response;
  try {
    res = await fetch(ASR_SUBMIT_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: REMOTE_MODEL,
        input: { file_urls: [audioUrl] },
        parameters,
      }),
    });
  } catch (e) {
    throw new Error(tr(`提交转写任务失败: ${(e as Error).message}`, `Failed to submit transcription task: ${(e as Error).message}`));
  }
  if (res.status === 401 || res.status === 403) throw authError(res.status);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v = (await res.json().catch(() => ({}))) as any;
  const taskId = v?.output?.task_id;
  if (typeof taskId !== 'string') {
    const msg = v?.message ?? (isUiEn() ? 'no task_id' : '无 task_id');
    throw new Error(tr(`提交转写任务失败：${msg}`, `Failed to submit transcription task: ${msg}`));
  }
  return taskId;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function pollTask(key: string, taskId: string, bookId: string): Promise<any> {
  for (let i = 0; i < POLL_MAX_TRIES; i++) {
    let res: Response;
    try {
      res = await fetch(`${ASR_TASK_URL}${taskId}`, { headers: { Authorization: `Bearer ${key}`, 'User-Agent': UA } });
    } catch (e) {
      throw new Error(tr(`查询转写任务失败: ${(e as Error).message}`, `Failed to query transcription task: ${(e as Error).message}`));
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = (await res.json().catch(() => ({}))) as any;
    const st = v?.output?.task_status;
    if (st === 'SUCCEEDED') return v;
    if (st === 'FAILED') {
      const msg = v?.output?.message ?? 'FAILED';
      throw new Error(tr(`转写任务失败: ${msg}`, `Transcription task failed: ${msg}`));
    }
    progress('asr_polling', bookId);
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
  throw new Error(tr('转写超时：任务长时间未完成，请稍后重试', 'Transcription timed out: the task took too long. Try again later.'));
}

async function fetchTranscription(url: string): Promise<Segment[]> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA } });
  } catch (e) {
    throw new Error(tr(`下载转写结果失败: ${(e as Error).message}`, `Failed to download transcription result: ${(e as Error).message}`));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v = (await res.json().catch(() => {
    throw new Error(tr('转写结果非法 JSON', 'Transcription result is invalid JSON'));
  })) as any;
  return parseTranscriptionResult(v);
}

/**
 * 共享内核：缓存命中 → 取音频地址（本地链路此时才上传）→ 提交 → 轮询 → 取结果 → 缓存 → 落库。
 * force 跳过缓存命中；durationMs 已知且超两小时则不开说话人分离。
 */
async function runAsyncTranscription(
  key: string,
  bookId: string,
  getAudioUrl: () => Promise<string>,
  cacheFile: string,
  opts: { force?: boolean; durationMs?: number | null },
): Promise<TranscribeOutput> {
  const cached = opts.force ? null : await loadCache(cacheFile);
  if (cached) {
    progress('cache_hit', bookId, { sentences: cached.segments.length });
    await writeSegments(bookId, cached.segments);
    progress('done', bookId, { sentences: cached.segments.length, cached: true });
    return { segments: cached.segments, usage: cached.usage ?? undefined, cached: true };
  }
  const audioUrl = await getAudioUrl();
  const { parameters, diarizationSkipped } = buildAsrParameters(opts.durationMs);
  progress('asr', bookId, diarizationSkipped ? { note: NOTE_NO_DIARIZATION_OVER_2H } : {});
  const taskId = await submitTask(key, audioUrl, parameters);
  const result = await pollTask(key, taskId, bookId);
  const transUrl = result?.output?.results?.[0]?.transcription_url;
  if (typeof transUrl !== 'string') {
    throw new Error(
      tr('转写结果缺少 transcription_url（该单集可能无法识别）', 'Transcription result is missing transcription_url (this episode may not be recognizable)'),
    );
  }
  const segments = await fetchTranscription(transUrl);
  if (segments.length === 0) {
    throw new Error(tr('转写返回 0 句，请确认音频里有语音内容', 'Transcription returned no sentences. Check that the audio contains speech.'));
  }
  const usage = result?.usage ?? undefined;
  await saveCache(cacheFile, segments, usage);
  progress('writing', bookId, { sentences: segments.length });
  await writeSegments(bookId, segments);
  progress('done', bookId, { sentences: segments.length, cached: false });
  return { segments, usage, cached: false };
}

/** 输入里的时长提示（界面从 <audio> 读到的），不是正数就当不知道 */
function durationHint(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function requireKey(key: unknown): string {
  const k = String(key ?? '').trim();
  if (!k) throw new Error(tr('未配置阿里云百炼 API Key，请在设置中填写', "Alibaba Cloud Bailian API key isn't set. Add it in Settings."));
  return k;
}

async function withInflight<T>(fp: string, busyMessage: string, fn: () => Promise<T>): Promise<T> {
  if (inflight.has(fp)) throw new Error(busyMessage);
  inflight.add(fp);
  try {
    return await fn();
  } finally {
    inflight.delete(fp);
  }
}

registerCommand('transcribe_media', async a => {
  const { bookId, mediaPath } = a.input ?? {};
  const force = a.input?.force === true;
  const key = requireKey(a.input?.key);
  const validated = await validateMediaPath(String(mediaPath));
  const fp = fingerprint(validated);
  return withInflight(
    fp,
    tr('该文件正在转写中，请等当前任务完成后再试', 'This file is already being transcribed. Try again when the current task finishes.'),
    async () => {
      const dir = await workDir(fp);
      const cacheFile = path.join(dir, 'transcript.json');
      progress('extract', bookId);
      const { m4a, wav } = await extractAudio(validated, dir);
      let ok = false;
      try {
        const durationMs = (await probeDurationMs(wav)) ?? durationHint(a.input?.durationMs);
        const out = await runAsyncTranscription(
          key,
          bookId,
          async () => {
            progress('upload', bookId);
            return uploadToDashscope(key, existsSync(m4a) ? m4a : wav);
          },
          cacheFile,
          { force, durationMs },
        );
        ok = true;
        return out;
      } finally {
        // 失败时清掉抽出来的音频（保留转写缓存）
        if (!ok) {
          await fs.rm(m4a, { force: true }).catch(() => {});
          await fs.rm(wav, { force: true }).catch(() => {});
        }
      }
    },
  );
});

/** 把播客音频下载到本地并写回 books.media_path（已下好就直接用）。finalUrl = 重定向后的直链，供云端识别 */
function downloadMedia(bookId: string, audioUrl: string): Promise<{ mediaPath: string; finalUrl: string }> {
  const existing = downloads.get(audioUrl);
  if (existing) return existing;
  const job = (async () => {
    const dir = await workDir(sha1Short(audioUrl));
    progress('download', bookId);
    const extMatch = /\.([A-Za-z0-9]{1,5})$/.exec(audioUrl.split('?')[0]);
    // 扩展名不在白名单就按 mp3 存：本地转写与播放都要过 validateMediaPath
    const ext = extMatch && MEDIA_EXTS.includes(extMatch[1].toLowerCase()) ? extMatch[1].toLowerCase() : 'mp3';
    const out = path.join(dir, `audio.${ext}`);
    let finalUrl = audioUrl;
    const st = await fs.stat(out).catch(() => null);
    if (!st || st.size === 0) {
      let res: Response;
      try {
        res = await fetch(audioUrl, { headers: { 'User-Agent': UA } });
      } catch (e) {
        throw new Error(tr(`下载音频失败: ${(e as Error).message}`, `Failed to download audio: ${(e as Error).message}`));
      }
      if (!res.ok) throw new Error(tr(`下载音频失败：HTTP ${res.status}`, `Failed to download audio: HTTP ${res.status}`));
      finalUrl = res.url || finalUrl;
      // 先写临时文件再改名：下载中途失败不会留下半截文件被当成已下好
      const tmp = `${out}.part`;
      await fs.writeFile(tmp, new Uint8Array(await res.arrayBuffer()));
      await fs.rename(tmp, out);
    }
    if (bookId) {
      await enqueue(() => executor().execute('UPDATE books SET media_path = ? WHERE id = ?', [out, bookId]));
    }
    return { mediaPath: out, finalUrl };
  })();
  downloads.set(audioUrl, job);
  job.then(
    () => downloads.delete(audioUrl),
    () => downloads.delete(audioUrl),
  );
  return job;
}

/** 导入播客后后台调：只下载、不转写（未转写也能播放） */
registerCommand('download_media', async a => {
  const { bookId, audioUrl } = a.input ?? {};
  const { mediaPath } = await downloadMedia(String(bookId ?? ''), String(audioUrl));
  progress('done', bookId, { download: true });
  return { mediaPath };
});

/** 播客还没下载到本地时的转写：先下载（写回 media_path），再用直链走云端识别 */
registerCommand('transcribe_remote', async a => {
  const { bookId, audioUrl } = a.input ?? {};
  const force = a.input?.force === true;
  const key = requireKey(a.input?.key);
  const fp = sha1Short(fingerprintSource(String(audioUrl)));
  return withInflight(
    fp,
    tr('该播客正在转写中，请等当前任务完成后再试', 'This podcast is already being transcribed. Try again when the current task finishes.'),
    async () => {
      const dir = await workDir(fp);
      const cacheFile = path.join(dir, 'transcript.json');
      const { mediaPath, finalUrl } = await downloadMedia(String(bookId ?? ''), String(audioUrl));
      const durationMs = (await probeDurationMs(mediaPath)) ?? durationHint(a.input?.durationMs);
      const out = await runAsyncTranscription(key, bookId, async () => finalUrl, cacheFile, { force, durationMs });
      return { ...out, mediaPath };
    },
  );
});

/** 界面分批清洗后一次事务回写 clean_text / paragraph */
registerCommand('write_transcript_cleanup', async a => {
  const updates: Array<{ idx: number; cleanText: string; paragraph: number }> = a.updates ?? [];
  if (updates.length === 0) return;
  await enqueue(async () => {
    const ex = executor();
    await ex.execute('BEGIN IMMEDIATE');
    try {
      for (const u of updates) {
        await ex.execute('UPDATE transcript_segments SET clean_text = ?, paragraph = ? WHERE book_id = ? AND idx = ?', [
          u.cleanText,
          u.paragraph,
          a.bookId,
          u.idx,
        ]);
      }
      await ex.execute('COMMIT');
    } catch (e) {
      await ex.execute('ROLLBACK').catch(() => {});
      throw e;
    }
  });
});

/** 转写阅读器播放前调：只放行这一个文件给 asset 协议；顺带回文件修改时间（页头「录制于」用） */
/**
 * 删一本转写原文时清掉它在缓存里的东西：播客 / YouTube 下载的音频所在目录（media_path 落在缓存 transcribe/ 里才删），
 * 按指纹算出的转写缓存目录。用户自己的音视频文件不碰。
 */
registerCommand('remove_transcribe_cache', async a => {
  const mediaPath = String(a.mediaPath ?? '');
  if (!mediaPath) return;
  const root = path.resolve(cacheRoot(), 'transcribe');
  const inside = (p: string) => {
    const rel = path.relative(root, p);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
  };
  const dirs = new Set<string>();
  const parent = path.dirname(path.resolve(mediaPath));
  if (inside(parent)) dirs.add(parent);
  // 按指纹算的目录（抽出的音频与转写缓存）一并清：下载到缓存里的音频（YouTube 音频）也走本地转写，产物落在这里
  dirs.add(path.join(root, fingerprint(mediaPath)));
  for (const dir of dirs) {
    if (inside(dir)) await fs.rm(dir, { recursive: true, force: true });
  }
});

/** 只读 MP3 开头判断是不是半截文件（只看文件头，几 MB 的封面标签也不用读进来）；读不了或不是 MP3 返回 null */
async function probeMp3Truncation(file: string): Promise<MediaTruncation | null> {
  if (path.extname(file).toLowerCase() !== '.mp3') return null;
  try {
    const handle = await fs.open(file, 'r');
    try {
      const { size } = await handle.stat();
      const head = Buffer.alloc(10);
      await handle.read(head, 0, 10, 0);
      const audioStart = id3v2TagSize(head);
      const audio = Buffer.alloc(8192);
      const { bytesRead } = await handle.read(audio, 0, audio.length, audioStart);
      return detectMp3Truncation(audio.subarray(0, bytesRead), size - audioStart);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

registerCommand('allow_media_file', async a => {
  const validated = await validateMediaPath(String(a.path));
  allowMediaFile(validated);
  allowMediaFile(String(a.path));
  const st = await fs.stat(validated).catch(() => null);
  return { mtimeMs: st ? Math.floor(st.mtimeMs) : null, truncation: await probeMp3Truncation(validated) };
});
