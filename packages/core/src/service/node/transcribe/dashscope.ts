/**
 * 阿里云百炼录音文件识别异步 API（模型见 core/transcribe，带说话人分离）：上传临时存储 → 提交 → 轮询 → 取结果。
 * 从 desktop/src/transcribe.ts 搬来（任务 15），逻辑不变；落库、进度、HTTP 改成由调用方注入。
 *
 * 两条链路共用一个异步内核，差别只在怎么拿到云端可访问的音频地址：
 *   - 本地视频/音频（含已下载到本地的播客、YouTube 音频）：抽单声道音频 → 上传百炼临时存储得 oss:// 链接；
 *   - 播客还没下载：先下载到本地（供点句跳播）→ 用重定向后的最终直链。
 * 转写结果按「模型 + 文件指纹」缓存，同一文件同一模型重转不再计费；force 跳过缓存。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  NOTE_NO_DIARIZATION_OVER_2H,
  TRANSCRIBE_MODEL,
  buildAsrParameters,
  cacheUsable,
  parseTranscriptionResult,
  type AsrParameters,
} from '../../../transcribe/index.js';
import { isUiEn, tr } from '../../../uiLang.js';
import { MEDIA_EXTS, errorDetail, sha1Short, workDir } from './media.js';

const AUTH_FAIL_TAG = '[AUTH]';
const ASR_SUBMIT_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription';
const ASR_TASK_URL = 'https://dashscope.aliyuncs.com/api/v1/tasks/';
const UPLOAD_POLICY_URL = 'https://dashscope.aliyuncs.com/api/v1/uploads';
const REMOTE_MODEL = TRANSCRIBE_MODEL;
const POLL_MAX_TRIES = 400;
const UA = 'wenji/0.1';

export interface Segment {
  idx: number;
  beginMs: number;
  endMs: number;
  text: string;
  speakerId?: number | null;
}

export interface TranscribeOutput {
  segments: Segment[];
  /** 查询任务返回里的原样计费信息（缓存命中时取缓存里存的那份） */
  usage?: unknown;
  cached: boolean;
}

/** 进度事件：phase 同主进程时代的 transcribe-progress（extract / upload / download / asr / asr_polling / cache_hit / writing / done） */
export type ProgressFn = (phase: string, extra?: Record<string, unknown>) => void;

export interface DashscopeContext {
  key: string;
  bookId: string;
  progress: ProgressFn;
  /** 一个事务里写完一批（服务里是 repo.executeBatch） */
  writeBatch: (statements: Array<{ sql: string; params: unknown[] }>) => Promise<unknown>;
  fetch?: typeof fetch;
  /** 轮询间隔（测试调小） */
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

const fetchOf = (ctx: DashscopeContext) => ctx.fetch ?? fetch;

export async function writeSegments(ctx: Pick<DashscopeContext, 'writeBatch'>, bookId: string, segments: Segment[]): Promise<void> {
  await ctx.writeBatch([
    { sql: 'DELETE FROM transcript_segments WHERE book_id = ?', params: [bookId] },
    ...segments.map(s => ({
      sql: 'INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)',
      params: [bookId, s.idx, s.beginMs, s.endMs, s.text, s.speakerId ?? null],
    })),
  ]);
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

/** 上传本地音频到百炼临时存储，返回 oss:// 链接（48 小时有效） */
export async function uploadToDashscope(ctx: DashscopeContext, filePath: string): Promise<string> {
  const f = fetchOf(ctx);
  const { key } = ctx;
  const filename = path.basename(filePath);
  let policyRes: Response;
  try {
    policyRes = await f(`${UPLOAD_POLICY_URL}?action=getPolicy&model=${REMOTE_MODEL}`, {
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
      up = await f(get('upload_host'), { method: 'POST', body: buildForm(), headers: { 'User-Agent': UA } });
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

async function submitTask(ctx: DashscopeContext, audioUrl: string, parameters: AsrParameters): Promise<string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${ctx.key}`,
    'X-DashScope-Async': 'enable',
    'Content-Type': 'application/json',
    'User-Agent': UA,
  };
  if (audioUrl.startsWith('oss://')) headers['X-DashScope-OssResourceResolve'] = 'enable';
  let res: Response;
  try {
    res = await fetchOf(ctx)(ASR_SUBMIT_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: REMOTE_MODEL, input: { file_urls: [audioUrl] }, parameters }),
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
async function pollTask(ctx: DashscopeContext, taskId: string): Promise<any> {
  const interval = ctx.pollIntervalMs ?? 3000;
  for (let i = 0; i < POLL_MAX_TRIES; i++) {
    if (ctx.signal?.aborted) throw new Error(tr('转写已取消', 'Transcription cancelled'));
    let res: Response;
    try {
      res = await fetchOf(ctx)(`${ASR_TASK_URL}${taskId}`, { headers: { Authorization: `Bearer ${ctx.key}`, 'User-Agent': UA } });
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
    ctx.progress('asr_polling');
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(tr('转写超时：任务长时间未完成，请稍后重试', 'Transcription timed out: the task took too long. Try again later.'));
}

async function fetchTranscription(ctx: DashscopeContext, url: string): Promise<Segment[]> {
  let res: Response;
  try {
    res = await fetchOf(ctx)(url, { headers: { 'User-Agent': UA } });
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
export async function runAsyncTranscription(
  ctx: DashscopeContext,
  getAudioUrl: () => Promise<string>,
  cacheFile: string,
  opts: { force?: boolean; durationMs?: number | null },
): Promise<TranscribeOutput> {
  const { bookId } = ctx;
  const cached = opts.force ? null : await loadCache(cacheFile);
  if (cached) {
    ctx.progress('cache_hit', { sentences: cached.segments.length });
    await writeSegments(ctx, bookId, cached.segments);
    return { segments: cached.segments, usage: cached.usage ?? undefined, cached: true };
  }
  const audioUrl = await getAudioUrl();
  const { parameters, diarizationSkipped } = buildAsrParameters(opts.durationMs);
  ctx.progress('asr', diarizationSkipped ? { note: NOTE_NO_DIARIZATION_OVER_2H } : {});
  const taskId = await submitTask(ctx, audioUrl, parameters);
  const result = await pollTask(ctx, taskId);
  const transUrl = result?.output?.results?.[0]?.transcription_url;
  if (typeof transUrl !== 'string') {
    throw new Error(
      tr('转写结果缺少 transcription_url（该单集可能无法识别）', 'Transcription result is missing transcription_url (this episode may not be recognizable)'),
    );
  }
  const segments = await fetchTranscription(ctx, transUrl);
  if (segments.length === 0) {
    throw new Error(tr('转写返回 0 句，请确认音频里有语音内容', 'Transcription returned no sentences. Check that the audio contains speech.'));
  }
  const usage = result?.usage ?? undefined;
  await saveCache(cacheFile, segments, usage);
  ctx.progress('writing', { sentences: segments.length });
  await writeSegments(ctx, bookId, segments);
  return { segments, usage, cached: false };
}

/** 同一链接的下载在飞时共用一个 promise（后台下载与点「提取文字」撞上不会写同一个文件两次） */
const downloads = new Map<string, Promise<{ mediaPath: string; finalUrl: string }>>();

/**
 * 把播客音频下载到缓存目录（已下好就直接用），并写回 books.media_path。finalUrl = 重定向后的直链，供云端识别。
 */
export function downloadMedia(
  ctx: Pick<DashscopeContext, 'bookId' | 'progress' | 'fetch'> & { setMediaPath: (p: string) => Promise<unknown> },
  audioUrl: string,
): Promise<{ mediaPath: string; finalUrl: string }> {
  const existing = downloads.get(audioUrl);
  if (existing) return existing;
  const job = (async () => {
    const dir = await workDir(sha1Short(audioUrl));
    ctx.progress('download');
    const extMatch = /\.([A-Za-z0-9]{1,5})$/.exec(audioUrl.split('?')[0]);
    // 扩展名不在白名单就按 mp3 存：本地转写与播放都要过 validateMediaPath
    const ext = extMatch && MEDIA_EXTS.includes(extMatch[1].toLowerCase()) ? extMatch[1].toLowerCase() : 'mp3';
    const out = path.join(dir, `audio.${ext}`);
    let finalUrl = audioUrl;
    const st = await fs.stat(out).catch(() => null);
    if (!st || st.size === 0) {
      let res: Response;
      try {
        res = await (ctx.fetch ?? fetch)(audioUrl, { headers: { 'User-Agent': UA } });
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
    if (ctx.bookId) await ctx.setMediaPath(out);
    return { mediaPath: out, finalUrl };
  })();
  downloads.set(audioUrl, job);
  job.then(
    () => downloads.delete(audioUrl),
    () => downloads.delete(audioUrl),
  );
  return job;
}
