/**
 * transcriptionService.ts — 转写的界面编排层。
 *
 * 识别本身（抽音频、上传百炼、录音文件识别、缓存、落库、DeepSeek 清洗）在知识库服务进程里跑（任务 15，
 * core/service/node/transcribe），这里经 transcribe.start 开一个后台任务、跟 job 变更拿进度与结局。本层负责：
 * ① 播客还没下载时先解析出音频直链（要 DOMParser，只能在界面），作为 audioUrl 交给服务；
 * ② YouTube 视频先拿自带字幕（主进程 youtube_subtitles_transcribe，不计费），字幕的清洗还在界面做
 *   （同一份 core 清洗逻辑）；没有字幕才让主进程下纯音频，再交给服务转写；
 * ③ 播客导入后只把音频下载到本地（download_media），未转写也能播放。
 * 红线①：清洗绝不改动 ASR 句子边界，逻辑在 @reading/core/transcribe 的 cleanupSegments。
 */
import { invoke, listen, type Unlisten as UnlistenFn } from '@/platform';
import { isTauri } from './env';
import i18n from '@/i18n';
import { chatComplete } from './llm/llmClient';
import { getApiKey as getDeepSeekKey } from './translationService';
import { getKeychainKey, saveKeychainKey } from './apiKeyStore';
import { resolvePodcastEpisode } from './podcast';
import { youTubeVideoIdOf } from './youtube';
import { hasChromeLoginConsent } from './youtubePlayback';
import { TRANSCRIBE_PROVIDER, cleanupSegments } from '@reading/core/transcribe';
import type { ChangeMessage } from '@reading/core/api';
import { getApi } from './api';
import { getTranscribeCleanup } from './transcribePrefs';
import type { Book } from '@/types/book';

const DASHSCOPE_PROVIDER = TRANSCRIBE_PROVIDER;

export async function getDashscopeKey(): Promise<string> {
  return getKeychainKey(DASHSCOPE_PROVIDER);
}

export async function saveDashscopeKey(key: string): Promise<void> {
  await saveKeychainKey(DASHSCOPE_PROVIDER, key);
}

export interface TranscribeProgress {
  phase: 'extract' | 'cache_hit' | 'chunked' | 'asr' | 'asr_sentence' | 'writing' | 'done' | string;
  [k: string]: unknown;
}

export interface TranscriptSegment {
  idx: number;
  beginMs: number;
  endMs: number;
  text: string;
}

export interface TranscribeOptions {
  /** 转写后用 DeepSeek 整理文字稿；默认整理 */
  cleanup?: boolean;
  /** 跳过转写缓存，重新提交识别（会重新计费） */
  force?: boolean;
  /** 界面读到的媒体时长（毫秒），主进程自己读不到时长时用它判断要不要关说话人分离 */
  durationMs?: number | null;
}

/** 一次转写的结果：doneLabel 是服务给的完成那句话（带计费时长 / 用量，界面放进完成提示的第二行） */
export interface TranscribeResult {
  doneLabel?: string | null;
}

/** 服务那边的进度：0–100 与那句话 */
export interface ServiceTranscribeProgress {
  percent: number;
  label: string;
}

export { boundariesPreserved, assembleCleanup, type NormalizedBatch, type CleanupUpdate } from '@reading/core/transcribe';

/** 服务的 transcribe.start 没开成时的说法 */
function notStartedMessage(reason: string): string {
  if (reason === 'missing_key') return i18n.t('import:transcribe.noDashscopeKey');
  return reason;
}

/**
 * 交给知识库服务转写，等它跑完：先订阅 job 变更再开任务（开任务那一刻的第一条进度就不会漏），
 * 按 subject = bookId 认这本书的转写任务。服务重启（resync）后问一次 transcribe.state，已经不在跑就按失败收尾。
 */
export async function runServiceTranscription(
  book: Book,
  opts: TranscribeOptions & { audioUrl?: string },
  onProgress?: (p: ServiceTranscribeProgress) => void,
): Promise<TranscribeResult> {
  const api = getApi();
  let jobId: string | null = null;
  let settle: { resolve: (r: TranscribeResult) => void; reject: (e: Error) => void } | null = null;
  const early: ChangeMessage[] = [];
  const handle = (msg: ChangeMessage) => {
    if (!settle) {
      early.push(msg);
      return;
    }
    if (msg.type === 'resync') {
      void api.call('transcribe.state', { bookId: book.id }).then(
        s => {
          if (s.state !== 'transcribing') settle?.reject(new Error(i18n.t('import:transcribe.stalled')));
        },
        () => {},
      );
      return;
    }
    for (const change of msg.changes) {
      if (change.entity !== 'job') continue;
      const job = change.data;
      if (job.kind !== 'transcribe' || job.subject !== book.id || (jobId && job.jobId !== jobId)) continue;
      if (job.phase === 'done') settle.resolve({ doneLabel: job.label });
      else if (job.phase === 'failed' || job.phase === 'cancelled') settle.reject(new Error(job.error ?? 'failed'));
      else if (job.label) onProgress?.({ percent: Math.round((job.progress ?? 0) * 100), label: job.label });
    }
  };
  const off = api.onChange(handle);
  try {
    const done = new Promise<TranscribeResult>((resolve, reject) => {
      settle = { resolve, reject };
    });
    const res = await api.call('transcribe.start', {
      bookId: book.id,
      ...(opts.cleanup === undefined ? {} : { cleanup: opts.cleanup }),
      ...(opts.force ? { force: true } : {}),
      ...(opts.audioUrl ? { audioUrl: opts.audioUrl } : {}),
      ...(opts.durationMs ? { durationMs: opts.durationMs } : {}),
    });
    if (!res.started) throw new Error(notStartedMessage(res.reason));
    jobId = res.jobId ?? null;
    for (const msg of early.splice(0)) handle(msg);
    return await done;
  } finally {
    off();
  }
}

/** 本地媒体（用户的音视频文件、已下载的播客）：直接交给服务 */
export async function startTranscription(
  book: Book,
  onProgress?: (p: ServiceTranscribeProgress) => void,
  opts: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!isTauri()) return {};
  if (book.format !== 'transcript' || !book.mediaPath) return {};
  return runServiceTranscription(book, opts, onProgress);
}

/**
 * 播客导入后把音频下载到本地（不转写）：从 source_url 重新解析音频直链，主进程下载并写回 books.media_path。
 * 返回本地路径，调用方据此更新内存里的书；非桌面环境 / 没有来源链接返回 null。
 */
export async function downloadPodcastMedia(book: Book): Promise<string | null> {
  if (!isTauri()) return null;
  if (book.format !== 'transcript' || book.mediaPath || !book.sourceUrl) return null;
  const episode = await resolvePodcastEpisode(book.sourceUrl);
  const { mediaPath } = await invoke<{ mediaPath: string }>('download_media', {
    input: { bookId: book.id, audioUrl: episode.audioUrl },
  });
  return mediaPath || null;
}

/**
 * 还没下载到本地的播客（BEV-250 远端链路）：先从 source_url **重新解析**出音频直链（音频 URL 不入库，source_url 为锚点），
 * 交给服务——服务下载到本地（写回 books.media_path）并用直链走云端识别。完成后从库里读回本地路径更新内存。
 */
export async function startPodcastTranscription(
  book: Book,
  onProgress?: (p: ServiceTranscribeProgress) => void,
  onMediaPath?: (path: string) => void,
  opts: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!isTauri()) return {};
  if (book.format !== 'transcript') return {};
  const url = book.sourceUrl;
  if (!url) throw new Error(i18n.t('import:transcribe.noSourceUrl'));
  const key = await getDashscopeKey();
  if (!key) throw new Error(i18n.t('import:transcribe.noDashscopeKey'));
  const episode = await resolvePodcastEpisode(url);
  const result = await runServiceTranscription(book, { ...opts, audioUrl: episode.audioUrl }, onProgress);
  // 服务下载到的本地路径写在库里了，读回来更新内存（点句跳播 / 离线播放）；读不到不影响转写结果
  // TODO(任务 16)：书库读走 books.get 后换掉这句裸 SQL
  try {
    const { getDb } = await import('./db');
    const rows = await (await getDb()).select<Array<{ media_path: string | null }>>('SELECT media_path FROM books WHERE id = $1', [book.id]);
    if (rows[0]?.media_path) onMediaPath?.(rows[0].media_path);
  } catch (err) {
    console.warn('[podcast] read back media_path failed', err);
  }
  return result;
}

/** 主进程 YouTube 命令的报错带 `[YOUTUBE:<code>]`：换成界面语言的说法，其余原样 */
export function youTubeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const code = /\[YOUTUBE:([\w-]+)\]/.exec(raw)?.[1];
  if (!code) return raw;
  if (code === 'login-needed') return i18n.t('import:transcribe.youtubeLoginNeeded');
  return raw.slice(raw.indexOf(']', raw.indexOf('[YOUTUBE:')) + 1).trim() || raw;
}

/**
 * YouTube 视频提取文字：
 *  ① 先拿视频自带的字幕（主进程 youtube_subtitles_transcribe，直接写 transcript_segments，不计费），按设置在界面清洗；
 *  ② 没有能用的字幕才要百炼 Key：只下纯音频到缓存（youtube_download_audio，写回 media_path，回调上层更新内存），
 *     再交给服务按本地音视频转写。画面不下，播放仍用在线流。
 * 被 YouTube 要求登录时沿用「在 app 里播放」里用户的同意（借 Chrome 登录）。
 * onProgress 收两种进度：主进程的 transcribe-progress 事件（字幕、下载）与服务的 job 进度。
 */
export async function startYouTubeTranscription(
  book: Book,
  onProgress?: (p: TranscribeProgress | ServiceTranscribeProgress) => void,
  onMediaPath?: (path: string) => void,
  opts: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!isTauri()) return {};
  const videoId = youTubeVideoIdOf(book);
  if (!videoId) return {};
  const allowChromeLogin = hasChromeLoginConsent();

  let unlisten: UnlistenFn | undefined;
  if (onProgress) {
    unlisten = await listen<TranscribeProgress>('transcribe-progress', e => {
      const p = e.payload as TranscribeProgress & { bookId?: string };
      if (!p.bookId || p.bookId === book.id) onProgress(p);
    });
  }
  try {
    const subs = await invoke<{ found: boolean; segments?: TranscriptSegment[] }>('youtube_subtitles_transcribe', {
      input: { bookId: book.id, videoId, allowChromeLogin },
    }).catch(err => { throw new Error(youTubeErrorMessage(err)); });
    if (subs.found && subs.segments?.length) {
      if (opts.cleanup ?? (await getTranscribeCleanup())) {
        await cleanupTranscript(book.id, subs.segments).catch(err =>
          console.warn('[youtube] cleanup skipped, keeping raw subtitles:', err),
        );
      }
      return {};
    }

    const key = await getDashscopeKey();
    if (!key) throw new Error(i18n.t('import:transcribe.youtubeNoSubtitlesNoKey'));
    // 下过的音频在缓存里还在就直接用（主进程按视频认那个目录）；被系统清掉了就重下
    const { mediaPath } = await invoke<{ mediaPath: string }>('youtube_download_audio', {
      input: { bookId: book.id, videoId, allowChromeLogin },
    }).catch(err => { throw new Error(youTubeErrorMessage(err)); });
    if (mediaPath !== book.mediaPath) onMediaPath?.(mediaPath);
    unlisten?.();
    unlisten = undefined;
    return await runServiceTranscription({ ...book, mediaPath }, opts, onProgress);
  } finally {
    unlisten?.();
  }
}

/**
 * YouTube 字幕的清洗：补标点 + 分自然段，分批送 DeepSeek、逐批校验红线①（core 的 cleanupSegments），再一笔事务回写。
 * 没 DeepSeek Key 就跳过，阅读用原始字幕。
 */
async function cleanupTranscript(bookId: string, segments: TranscriptSegment[]): Promise<void> {
  if (!segments.length) return;
  const deepseekKey = await getDeepSeekKey().catch(() => '');
  if (!deepseekKey) return;
  const updates = await cleanupSegments(
    segments,
    async prompt => (await chatComplete('transcriptClean', [{ role: 'user', content: prompt }], {
      temperature: 0,
      responseFormat: 'json',
      apiKey: deepseekKey,
    })).content ?? '',
    err => console.warn('[transcription] batch cleanup failed, falling back to raw text for this batch:', err),
  );
  if (updates.length === 0) return;
  await invoke('write_transcript_cleanup', { bookId, updates });
}
