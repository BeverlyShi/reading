/**
 * 服务进程里的转写（任务 15）：transcribe.start / transcribe.state 的实现。
 *
 * 一本书一次只跑一个转写。start 做完前置检查就立即返回（带 jobId），之后在后台：
 *   本地媒体 → 抽音频 → 上传 → 识别；或没下载的播客（界面给 audioUrl）→ 下载 → 直链识别；
 *   → 落库逐句 → 按设置（settings.transcribe_cleanup，缺省整理）让模型补标点、分自然段 → 回写。
 * 进度与结局走 job 变更（kind = transcribe，subject = bookId），界面据此显示进度条、出完成提示、刷新文件夹里的转写稿。
 *
 * 留在主进程 / 界面的：YouTube 取字幕与下音频（要 yt-dlp 与 Chrome 登录，下好了再调这里转写）、
 * 播客页面解析出音频直链（要 DOMParser，界面解析后作为 audioUrl 传进来）、播放器的媒体放行（allow_media_file）。
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { ChangeBus, PartialHandlers } from '../../../api/client.js';
import { ApiError } from '../../../api/protocol.js';
import type { JobState } from '../../../api/schema.js';
import type { SqlExecutor } from '../../../db/types.js';
import { createNodeGateway } from '../../../gateway/node.js';
import { PROVIDERS } from '../../../gateway/providers/index.js';
import { readUiLanguageFromDb } from '../../../node/deps.js';
import type { McpStartTranscriptionResult } from '../../../tools/types.js';
import {
  NOTE_NO_DIARIZATION_OVER_2H,
  TRANSCRIBE_PROVIDER,
  cleanupSegments,
  fingerprintSource,
  summarizeUsage,
  type CleanupChat,
} from '../../../transcribe/index.js';
import { setUiLanguage, tr } from '../../../uiLang.js';
import { settingsRepo } from '../../settings.js';
import {
  downloadMedia,
  runAsyncTranscription,
  uploadToDashscope,
  type DashscopeContext,
  type ProgressFn,
  type TranscribeOutput,
} from './dashscope.js';
import {
  extractAudio as defaultExtractAudio,
  mediaFingerprint,
  probeDurationMs,
  probeMp3Truncation,
  sha1Short,
  validateMediaPath,
  workDir,
  type AudioExtractor,
} from './media.js';

export interface TranscribeServiceDeps {
  db: SqlExecutor;
  bus: ChangeBus;
  /** 一个事务里写完一批（repo.executeBatch） */
  writeBatch: (statements: Array<{ sql: string; params: unknown[] }>) => Promise<unknown>;
  /** 读 Key（默认 core/keychain：桌面服务进程里是主进程交来的那份，见 desktop serviceHost 的 modelKeys；每次现取）。provider = dashscope / deepseek */
  readKey?: (provider: 'dashscope' | 'deepseek') => Promise<string>;
  /** 清洗用的模型调用（默认 Node 网关的 transcriptClean 任务） */
  cleanupChat?: CleanupChat;
  fetch?: typeof fetch;
  extractAudio?: AudioExtractor;
  pollIntervalMs?: number;
  /** 诊断日志 */
  note?: (r: { kind: string; [k: string]: unknown }) => void;
}

type ViewLang = 'zh' | 'en';

/** 进度条上那句话与百分比（界面 deriveProgress 同一套文案；-1 = 沿用上一个百分比） */
const PHASES: Record<string, { percent: number; zh: string; en: string }> = {
  preparing: { percent: 3, zh: '准备中…', en: 'Preparing…' },
  extract: { percent: 5, zh: '抽取音频中…', en: 'Extracting audio…' },
  upload: { percent: 8, zh: '上传音频中…', en: 'Uploading audio…' },
  download: { percent: 8, zh: '下载音频中…', en: 'Downloading audio…' },
  asr: { percent: 15, zh: '提交转写任务…', en: 'Submitting transcription job…' },
  asr_polling: { percent: 55, zh: '云端识别中…', en: 'Recognizing in the cloud…' },
  cache_hit: { percent: 95, zh: '命中缓存…', en: 'Using cached result…' },
  writing: { percent: 96, zh: '写入中…', en: 'Writing…' },
  cleanup: { percent: 97, zh: '整理文字稿…', en: 'Tidying the transcript…' },
  done: { percent: 100, zh: '转写完成', en: 'Transcription complete' },
};

const NO_DIARIZATION_NOTE = { zh: '超过两小时，没有区分说话人', en: "Longer than two hours, so speakers aren't separated" };

function usageText(usage: unknown, lang: ViewLang): string | null {
  const s = summarizeUsage(usage);
  if (s?.kind === 'duration') return lang === 'en' ? `${s.minutes} billed minute${s.minutes === 1 ? '' : 's'}` : `计费时长 ${s.minutes} 分钟`;
  if (s?.kind === 'tokens') return lang === 'en' ? `${s.tokens} token${s.tokens === 1 ? '' : 's'} used` : `用量 ${s.tokens} tokens`;
  return null;
}

interface RunningJob {
  state: JobState;
  lang: ViewLang;
  note: string | null;
  ctrl: AbortController;
}

interface StartArgs {
  bookId: string;
  cleanup?: boolean;
  force?: boolean;
  audioUrl?: string;
  durationMs?: number;
}

/** 输入里的时长提示（界面从播放器读到的），不是正数就当不知道 */
function durationHint(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

async function defaultReadKey(provider: 'dashscope' | 'deepseek'): Promise<string> {
  const { getApiKey } = await import('../../../keychain/index.js');
  if (provider === 'deepseek') {
    const info = PROVIDERS.deepseek;
    return process.env[info.envVar]?.trim() || getApiKey(info.keychainAccount ?? 'deepseek') || '';
  }
  return getApiKey(TRANSCRIBE_PROVIDER) || '';
}

export class TranscribeService {
  private readonly running = new Map<string, RunningJob>();
  /** 最近一次失败（bookId → 消息）：transcribe.state 报 failed；下一次开始时清掉 */
  private readonly failures = new Map<string, string>();
  /** 正在跑的文件指纹（同一文件挂在两本书下也只跑一次） */
  private readonly inflight = new Set<string>();
  private readonly readKey: (provider: 'dashscope' | 'deepseek') => Promise<string>;
  private readonly finished = new Set<Promise<void>>();

  constructor(private readonly deps: TranscribeServiceDeps) {
    this.readKey = deps.readKey ?? defaultReadKey;
  }

  /** transcribe.state */
  state(bookId: string): { state: 'idle' | 'transcribing' | 'failed'; label: string | null } {
    const job = this.running.get(bookId);
    if (job) return { state: 'transcribing', label: job.state.label };
    return this.failures.has(bookId) ? { state: 'failed', label: null } : { state: 'idle', label: null };
  }

  /** 测试用：等所有后台转写跑完 */
  async idle(): Promise<void> {
    while (this.finished.size > 0) await Promise.allSettled([...this.finished]);
  }

  /** transcribe.start */
  async start(args: StartArgs): Promise<McpStartTranscriptionResult & { jobId?: string }> {
    const { db } = this.deps;
    const rows = await db.select<Array<{ id: string; title: string; format: string; media_path: string | null }>>(
      'SELECT id, title, format, media_path FROM books WHERE id = ?',
      [args.bookId],
    );
    const book = rows[0];
    if (!book) return { started: false, reason: 'not_found' };
    if (book.format !== 'transcript') return { started: false, reason: 'not_media' };
    if (this.running.has(book.id)) return { started: false, reason: 'already_running' };
    const key = (await this.readKey('dashscope').catch(() => '')).trim();
    if (!key) return { started: false, reason: 'missing_key' };

    const lang: ViewLang = (await readUiLanguageFromDb(db)) === 'en' ? 'en' : 'zh';
    setUiLanguage(lang);

    // 媒体：本地文件优先（已下载的播客、YouTube 音频、用户自己的文件）；没有就要界面给的直链
    let local: string | null = null;
    let truncation: { declaredMs: number; actualMs: number } | null = null;
    if (book.media_path && existsSync(book.media_path)) {
      local = await validateMediaPath(book.media_path);
      truncation = await probeMp3Truncation(local);
    } else if (!args.audioUrl) {
      throw new ApiError('precondition_failed', tr('这份资料还没有本地音视频文件', 'This item has no local media file yet'), { reason: 'no_media' });
    }
    const fp = local ? mediaFingerprint(local) : sha1Short(fingerprintSource(String(args.audioUrl)));
    if (this.inflight.has(fp)) return { started: false, reason: 'already_running' };

    const now = Date.now();
    const job: RunningJob = {
      state: {
        jobId: randomUUID(),
        kind: 'transcribe',
        phase: 'running',
        subject: book.id,
        progress: PHASES.preparing.percent / 100,
        label: PHASES.preparing[lang],
        error: null,
        startedAt: now,
        updatedAt: now,
      },
      lang,
      note: null,
      ctrl: new AbortController(),
    };
    this.running.set(book.id, job);
    this.failures.delete(book.id);
    this.inflight.add(fp);
    this.emit(job);

    const run = this.run(book.id, key, job, args, local, fp).finally(() => {
      this.inflight.delete(fp);
      this.finished.delete(run);
    });
    this.finished.add(run);

    return {
      started: true,
      jobId: job.state.jobId,
      ...(truncation ? { durationMs: truncation.actualMs, truncation } : {}),
    };
  }

  /** 服务关闭：停掉轮询 */
  close(): void {
    for (const job of this.running.values()) job.ctrl.abort();
  }

  private emit(job: RunningJob): void {
    this.deps.bus.publish('service', null, [{ entity: 'job', op: 'upsert', key: job.state.jobId, data: { ...job.state } }]);
  }

  private progressOf(job: RunningJob): ProgressFn {
    return (phase, extra = {}) => {
      if (extra.note === NOTE_NO_DIARIZATION_OVER_2H) job.note = NO_DIARIZATION_NOTE[job.lang];
      const view = PHASES[phase];
      if (!view) return;
      const label = !job.note ? view[job.lang] : job.lang === 'en' ? `${view.en} (${job.note})` : `${view.zh}（${job.note}）`;
      if (label === job.state.label && view.percent / 100 === job.state.progress) return;
      job.state = { ...job.state, label, progress: view.percent / 100, updatedAt: Date.now() };
      this.emit(job);
    };
  }

  private async run(bookId: string, key: string, job: RunningJob, args: StartArgs, local: string | null, fp: string): Promise<void> {
    const progress = this.progressOf(job);
    const ctx: DashscopeContext = {
      key,
      bookId,
      progress,
      writeBatch: this.deps.writeBatch,
      signal: job.ctrl.signal,
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ...(this.deps.pollIntervalMs !== undefined ? { pollIntervalMs: this.deps.pollIntervalMs } : {}),
    };
    try {
      const out = local
        ? await this.runLocal(ctx, local, fp, args)
        : await this.runRemote(ctx, String(args.audioUrl), fp, args);
      const cleanup = args.cleanup ?? ((await settingsRepo(this.deps.db).get('transcribe_cleanup')) as boolean | null) ?? true;
      if (cleanup) {
        progress('cleanup');
        await this.cleanup(bookId, out).catch(err => console.warn('[transcribe] cleanup skipped, keeping raw transcript:', err));
      }
      const usage = usageText(out.usage, job.lang);
      job.state = {
        ...job.state,
        phase: 'done',
        progress: 1,
        label: usage ? `${PHASES.done[job.lang]} · ${usage}` : PHASES.done[job.lang],
        updatedAt: Date.now(),
      };
      this.running.delete(bookId);
      this.emit(job);
      this.deps.note?.({ kind: 'transcribe-done', cached: out.cached, sentences: out.segments.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.failures.set(bookId, msg);
      job.state = { ...job.state, phase: 'failed', error: msg, updatedAt: Date.now() };
      this.running.delete(bookId);
      this.emit(job);
      this.deps.note?.({ kind: 'transcribe-failed' });
    }
  }

  private async runLocal(ctx: DashscopeContext, media: string, fp: string, args: StartArgs): Promise<TranscribeOutput> {
    const dir = await workDir(fp);
    const cacheFile = path.join(dir, 'transcript.json');
    ctx.progress('extract');
    const { m4a, wav } = await (this.deps.extractAudio ?? defaultExtractAudio)(media, dir);
    let ok = false;
    try {
      const durationMs = (await probeDurationMs(wav)) ?? durationHint(args.durationMs);
      const out = await runAsyncTranscription(
        ctx,
        async () => {
          ctx.progress('upload');
          return uploadToDashscope(ctx, existsSync(m4a) ? m4a : wav);
        },
        cacheFile,
        { force: args.force === true, durationMs },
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
  }

  private async runRemote(ctx: DashscopeContext, audioUrl: string, fp: string, args: StartArgs): Promise<TranscribeOutput> {
    const dir = await workDir(fp);
    const cacheFile = path.join(dir, 'transcript.json');
    const { mediaPath, finalUrl } = await downloadMedia(
      {
        bookId: ctx.bookId,
        progress: ctx.progress,
        ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
        setMediaPath: p => this.deps.db.execute('UPDATE books SET media_path = ? WHERE id = ?', [p, ctx.bookId]),
      },
      audioUrl,
    );
    const durationMs = (await probeDurationMs(mediaPath)) ?? durationHint(args.durationMs);
    return runAsyncTranscription(ctx, async () => finalUrl, cacheFile, { force: args.force === true, durationMs });
  }

  /** 让模型补标点、分自然段，一个事务回写 clean_text / paragraph。没 DeepSeek Key 就跳过 */
  private async cleanup(bookId: string, out: TranscribeOutput): Promise<void> {
    let chat = this.deps.cleanupChat;
    if (!chat) {
      const deepseekKey = (await this.readKey('deepseek').catch(() => '')).trim();
      if (!deepseekKey) return;
      const gateway = createNodeGateway({ readKey: async () => deepseekKey });
      chat = async prompt =>
        (await gateway.chatComplete('transcriptClean', [{ role: 'user', content: prompt }], { temperature: 0, responseFormat: 'json' })).content ?? '';
    }
    const updates = await cleanupSegments(out.segments, chat, err =>
      console.warn('[transcribe] batch cleanup failed, falling back to raw text for this batch:', err),
    );
    if (updates.length === 0) return;
    await this.deps.writeBatch(
      updates.map(u => ({
        sql: 'UPDATE transcript_segments SET clean_text = ?, paragraph = ? WHERE book_id = ? AND idx = ?',
        params: [u.cleanText, u.paragraph, bookId, u.idx],
      })),
    );
  }
}

/** transcribe.* 的契约处理函数 */
export function createTranscribeHandlers(service: TranscribeService): PartialHandlers {
  return {
    'transcribe.start': async args => service.start(args),
    'transcribe.state': async ({ bookId }) => service.state(bookId),
  };
}
