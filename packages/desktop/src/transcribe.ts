/**
 * transcribe.ts — 视频/音频转写（原 src-tauri/src/transcribe.rs，逐段搬来）。
 *
 * 阿里云 Paraformer 录音文件识别异步 API（paraformer-v2，带说话人分离）：提交 task → 轮询 → 取结果。
 * 两条链路共用一个异步内核，差别只在怎么拿到云端可访问的音频地址：
 *   - 本地视频/音频：mac 自带 afconvert 抽单声道音频 → 上传百炼临时存储得 oss:// 链接（Windows 和
 *     Tauri 版一样不支持）；
 *   - 播客：下载到本地（供点句跳播）→ 用重定向后的最终直链。
 * 转写结果按文件指纹缓存（和 Tauri 版同一个缓存目录），同一文件重转不再计费。
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_IDENTIFIER } from '@reading/core/paths';
import { isUiEn, tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { enqueue, executor } from './db';
import { emit } from './ipc';
import { allowMediaFile } from './protocol';

const AUTH_FAIL_TAG = '[AUTH]';
const ASR_SUBMIT_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription';
const ASR_TASK_URL = 'https://dashscope.aliyuncs.com/api/v1/tasks/';
const REMOTE_MODEL = 'paraformer-v2';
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

const inflight = new Set<string>();

function progress(phase: string, bookId: string, extra: Record<string, unknown> = {}): void {
  emit('transcribe-progress', { phase, bookId, ...extra });
}

function sha1Short(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

function fingerprint(mediaPath: string): string {
  try {
    const st = statSync(mediaPath);
    return sha1Short(`${mediaPath}|${st.size}|${Math.floor(st.mtimeMs / 1000)}`);
  } catch {
    return sha1Short(mediaPath);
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

async function workDir(fp: string): Promise<string> {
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

async function writeSegments(bookId: string, segments: Segment[]): Promise<void> {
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

async function loadCache(file: string): Promise<Segment[] | null> {
  try {
    const cache = JSON.parse(await fs.readFile(file, 'utf8')) as { segments?: Segment[] };
    return cache.segments?.length ? cache.segments : null;
  } catch {
    return null;
  }
}

async function saveCache(file: string, segments: Segment[]): Promise<void> {
  await fs.writeFile(file, JSON.stringify({ version: 1, model: REMOTE_MODEL, segments })).catch(() => {});
}

function authError(status: number): Error {
  return new Error(
    tr(
      `${AUTH_FAIL_TAG} 百炼 API Key 无效或未授权（HTTP ${status}）。请在「API 设置」核对填的是百炼/DashScope 的 Key 且已开通服务。`,
      `${AUTH_FAIL_TAG} Bailian API key is invalid or unauthorized (HTTP ${status}). In API settings, check that it's a Bailian/DashScope key with the service enabled.`,
    ),
  );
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
  const form = new FormData();
  form.append('OSSAccessKeyId', get('oss_access_key_id'));
  form.append('policy', get('policy'));
  form.append('Signature', get('signature'));
  form.append('x-oss-object-acl', get('x_oss_object_acl'));
  form.append('x-oss-forbid-overwrite', get('x_oss_forbid_overwrite'));
  form.append('key', objectKey);
  form.append('success_action_status', '200');
  // file 必须最后
  form.append('file', new Blob([await fs.readFile(filePath)], { type: 'application/octet-stream' }), filename);
  let up: Response;
  try {
    up = await fetch(get('upload_host'), { method: 'POST', body: form, headers: { 'User-Agent': UA } });
  } catch (e) {
    throw new Error(tr(`上传音频到临时存储失败: ${(e as Error).message}`, `Failed to upload audio to temporary storage: ${(e as Error).message}`));
  }
  if (!up.ok) {
    const body = (await up.text().catch(() => '')).trim();
    throw new Error(tr(`上传音频失败：HTTP ${up.status} ${body}`, `Failed to upload audio: HTTP ${up.status} ${body}`));
  }
  return `oss://${objectKey}`;
}

async function submitTask(key: string, audioUrl: string): Promise<string> {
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
        parameters: { channel_id: [0], diarization_enabled: true, timestamp_alignment_enabled: true, language_hints: ['zh', 'en'] },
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
  const out: Segment[] = [];
  for (const t of v?.transcripts ?? []) {
    for (const s of t?.sentences ?? []) {
      const text = String(s?.text ?? '').trim();
      if (!text) continue;
      out.push({
        idx: out.length,
        beginMs: Number(s.begin_time ?? 0),
        endMs: Number(s.end_time ?? 0),
        text,
        speakerId: typeof s.speaker_id === 'number' ? s.speaker_id : null,
      });
    }
  }
  return out;
}

/** 共享内核：缓存命中 → 提交 → 轮询 → 取结果 → 缓存 → 落库 */
async function runAsyncTranscription(key: string, bookId: string, audioUrl: string, cacheFile: string): Promise<Segment[]> {
  const cached = await loadCache(cacheFile);
  if (cached) {
    progress('cache_hit', bookId, { sentences: cached.length });
    await writeSegments(bookId, cached);
    progress('done', bookId, { sentences: cached.length, cached: true });
    return cached;
  }
  progress('asr', bookId);
  const taskId = await submitTask(key, audioUrl);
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
  await saveCache(cacheFile, segments);
  progress('writing', bookId, { sentences: segments.length });
  await writeSegments(bookId, segments);
  progress('done', bookId, { sentences: segments.length, cached: false });
  return segments;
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
        let audioUrl = '';
        if (!(await loadCache(cacheFile))) {
          progress('upload', bookId);
          audioUrl = await uploadToDashscope(key, existsSync(m4a) ? m4a : wav);
        }
        const segments = await runAsyncTranscription(key, bookId, audioUrl, cacheFile);
        ok = true;
        return segments;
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

registerCommand('transcribe_remote', async a => {
  const { bookId, audioUrl } = a.input ?? {};
  const key = requireKey(a.input?.key);
  const fp = sha1Short(String(audioUrl));
  return withInflight(
    fp,
    tr('该播客正在转写中，请等当前任务完成后再试', 'This podcast is already being transcribed. Try again when the current task finishes.'),
    async () => {
      const dir = await workDir(fp);
      const cacheFile = path.join(dir, 'transcript.json');
      progress('download', bookId);
      const extMatch = /\.([A-Za-z0-9]{1,5})$/.exec(String(audioUrl).split('?')[0]);
      const out = path.join(dir, `audio.${extMatch ? extMatch[1] : 'audio'}`);
      let finalUrl = String(audioUrl);
      const existing = await fs.stat(out).catch(() => null);
      if (!existing || existing.size === 0) {
        let res: Response;
        try {
          res = await fetch(String(audioUrl), { headers: { 'User-Agent': UA } });
        } catch (e) {
          throw new Error(tr(`下载音频失败: ${(e as Error).message}`, `Failed to download audio: ${(e as Error).message}`));
        }
        if (!res.ok) throw new Error(tr(`下载音频失败：HTTP ${res.status}`, `Failed to download audio: HTTP ${res.status}`));
        finalUrl = res.url || finalUrl;
        await fs.writeFile(out, new Uint8Array(await res.arrayBuffer()));
      }
      const segments = await runAsyncTranscription(key, bookId, finalUrl, cacheFile);
      return { segments, mediaPath: out };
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

/** 转写阅读器播放前调：只放行这一个文件给 asset 协议 */
registerCommand('allow_media_file', async a => {
  const validated = await validateMediaPath(String(a.path));
  allowMediaFile(validated);
  allowMediaFile(String(a.path));
});
