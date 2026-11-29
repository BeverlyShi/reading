/**
 * transcriptionService.ts — 转写前端编排层。
 *
 * 主进程命令 `transcribe_media` 做重活（抽音频 + 上传百炼临时存储 + 录音文件识别异步 API
 * 带 diarization + 写 transcript_segments 原始文本与 speaker_id，BEV-258），
 * 本层负责：① 取百炼 Key 并触发（导入不自动转写，用户在阅读页点「提取文字」才走到这里）；
 * ② 把 `transcribe-progress` 事件转交 UI（BEV-216 消费）；
 * ③ 可选 DeepSeek 清洗——**红线①：绝不改动 ASR 句子边界**，校验失败或任一环节出错即回退原始转写；
 * ④ 播客导入后只把音频下载到本地（download_media），未转写也能播放；
 * ⑤ YouTube 视频先拿自带字幕，没有字幕才下纯音频走本地链路（startYouTubeTranscription）。
 */
import { invoke, listen, type Unlisten as UnlistenFn } from '@/platform';
import { isTauri } from './env';
import i18n from '@/i18n';
import { chatComplete } from './llm/llmClient';
import { buildCleanupPrompt } from './prompts/transcript';
import { getApiKey as getDeepSeekKey } from './translationService';
import { getKeychainKey, saveKeychainKey } from './apiKeyStore';
import { resolvePodcastEpisode } from './podcast';
import { youTubeVideoIdOf } from './youtube';
import { hasChromeLoginConsent } from './youtubePlayback';
import { TRANSCRIBE_PROVIDER } from '@reading/core/transcribe';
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

/** 一次转写的结果：usage 是百炼查询返回里的计费信息原样（字段不固定），缓存命中时取缓存里的那份 */
export interface TranscribeResult {
  usage?: unknown;
  cached: boolean;
}

interface CommandOutput {
  segments: TranscriptSegment[];
  usage?: unknown;
  cached?: boolean;
  mediaPath?: string;
}

/**
 * 红线①：清洗后必须与原文「句子边界数量/顺序未变」——即返回的 idx 集合与原 idx 集合**完全相同**。
 * 任何增删/合并/拆分都会改变集合 → 返回 false → 调用方回退原始转写。
 */
export function boundariesPreserved(origIdx: number[], returnedIdx: number[]): boolean {
  if (origIdx.length !== returnedIdx.length) return false;
  const ret = new Set(returnedIdx);
  if (ret.size !== origIdx.length) return false; // 返回有重复 idx
  return origIdx.every(i => ret.has(i));
}

/**
 * 触发一本 transcript book 的转写。命令返回时主进程已把原始逐句写入 transcript_segments；
 * 随后本层做可选清洗（写回 clean_text/paragraph）。无百炼 Key 时抛错由调用方提示。
 */
export async function startTranscription(
  book: Book,
  onProgress?: (p: TranscribeProgress) => void,
  opts: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!isTauri()) return { cached: false };
  if (book.format !== 'transcript' || !book.mediaPath) return { cached: false };

  const key = await getDashscopeKey();
  if (!key) throw new Error(i18n.t('import:transcribe.noDashscopeKey'));

  let unlisten: UnlistenFn | undefined;
  if (onProgress) {
    unlisten = await listen<TranscribeProgress>('transcribe-progress', e => {
      const p = e.payload as TranscribeProgress & { bookId?: string };
      // 事件是全局广播；只透传本书的（cache_hit/done 等不带 bookId 的阶段一并放行）
      if (!p.bookId || p.bookId === book.id) onProgress(p);
    });
  }
  try {
    const out = await invoke<CommandOutput>('transcribe_media', {
      input: { bookId: book.id, mediaPath: book.mediaPath, key, force: opts.force === true, durationMs: opts.durationMs ?? null },
    });
    // 清洗是锦上添花——失败绝不能拖垮已转好的结果
    if (opts.cleanup !== false) {
      await cleanupTranscript(book.id, out.segments).catch(err =>
        console.warn('[transcription] cleanup skipped, keeping raw transcript:', err),
      );
    }
    return { usage: out.usage, cached: out.cached === true };
  } finally {
    unlisten?.();
  }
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
 * 触发一期还没下载到本地的播客的转写（BEV-250 远端链路；已下载的走 startTranscription）。差异：
 *  ① 音频在远端——先从 source_url **重新解析**出音频直链（音频 URL 不入库，source_url 为锚点）；
 *  ② 调主进程 transcribe_remote：下载音频（并写回 books.media_path）+ 录音文件识别异步 API（带说话人分离）；
 *  ③ 下载得到的本地路径回调上层更新内存（供点句跳播）。
 * 清洗（红线①）与本地链路复用同一套 cleanupTranscript。
 */
export async function startPodcastTranscription(
  book: Book,
  onProgress?: (p: TranscribeProgress) => void,
  onMediaPath?: (path: string) => void,
  opts: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!isTauri()) return { cached: false };
  if (book.format !== 'transcript') return { cached: false };
  const url = book.sourceUrl;
  if (!url) throw new Error(i18n.t('import:transcribe.noSourceUrl'));

  const key = await getDashscopeKey();
  if (!key) throw new Error(i18n.t('import:transcribe.noDashscopeKey'));

  // 重新解析音频直链（适配器联网，~1 次请求）——音频 URL 不入库，保证可重试 / 结构变更自愈
  const episode = await resolvePodcastEpisode(url);

  let unlisten: UnlistenFn | undefined;
  if (onProgress) {
    unlisten = await listen<TranscribeProgress>('transcribe-progress', e => {
      const p = e.payload as TranscribeProgress & { bookId?: string };
      if (!p.bookId || p.bookId === book.id) onProgress(p);
    });
  }
  try {
    const result = await invoke<CommandOutput>('transcribe_remote', {
      input: { bookId: book.id, audioUrl: episode.audioUrl, key, force: opts.force === true, durationMs: opts.durationMs ?? null },
    });
    // 主进程已把下载到本地的音频路径写回 media_path，这里只更新内存（供点句跳播 / 离线）
    if (result.mediaPath) onMediaPath?.(result.mediaPath);
    // 清洗是锦上添花——失败绝不能拖垮已转好的结果
    if (opts.cleanup !== false) {
      await cleanupTranscript(book.id, result.segments).catch(err =>
        console.warn('[podcast] cleanup skipped, keeping raw transcript:', err),
      );
    }
    return { usage: result.usage, cached: result.cached === true };
  } finally {
    unlisten?.();
  }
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
 *  ① 先拿视频自带的字幕（主进程 youtube_subtitles_transcribe，直接写 transcript_segments，不计费）；
 *  ② 没有能用的字幕才要百炼 Key：只下纯音频到缓存（youtube_download_audio，写回 media_path，回调上层更新内存），
 *     再照本地音视频走 transcribe_media。画面不下，播放仍用在线流。
 * 被 YouTube 要求登录时沿用「在 app 里播放」里用户的同意（借 Chrome 登录）。清洗与本地链路同一套。
 */
export async function startYouTubeTranscription(
  book: Book,
  onProgress?: (p: TranscribeProgress) => void,
  onMediaPath?: (path: string) => void,
  opts: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!isTauri()) return { cached: false };
  const videoId = youTubeVideoIdOf(book);
  if (!videoId) return { cached: false };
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
      if (opts.cleanup !== false) {
        await cleanupTranscript(book.id, subs.segments).catch(err =>
          console.warn('[youtube] cleanup skipped, keeping raw subtitles:', err),
        );
      }
      return { cached: false };
    }

    const key = await getDashscopeKey();
    if (!key) throw new Error(i18n.t('import:transcribe.youtubeNoSubtitlesNoKey'));
    // 下过的音频在缓存里还在就直接用（主进程按视频认那个目录）；被系统清掉了就重下
    const { mediaPath } = await invoke<{ mediaPath: string }>('youtube_download_audio', {
      input: { bookId: book.id, videoId, allowChromeLogin },
    }).catch(err => { throw new Error(youTubeErrorMessage(err)); });
    if (mediaPath !== book.mediaPath) onMediaPath?.(mediaPath);
    const out = await invoke<CommandOutput>('transcribe_media', {
      input: { bookId: book.id, mediaPath, key, force: opts.force === true, durationMs: opts.durationMs ?? null },
    });
    if (opts.cleanup !== false) {
      await cleanupTranscript(book.id, out.segments).catch(err =>
        console.warn('[youtube] cleanup skipped, keeping raw transcript:', err),
      );
    }
    return { usage: out.usage, cached: out.cached === true };
  } finally {
    unlisten?.();
  }
}

/** 每批清洗的句子数。长转写按此分批送 DeepSeek，避免单请求过长 → 模型漏句 → 整篇清洗静默失效。 */
const CLEANUP_BATCH_SIZE = 100;

/** 一批清洗的归一化结果（已做完红线①校验：失败批 cleanText=原文、groups=整批一段）。 */
export interface NormalizedBatch {
  /** 本批句子的原始 idx（顺序） */
  idxs: number[];
  /** idx → 文本（采纳清洗时为清洗后，否则为原文） */
  cleanText: Record<number, string>;
  /** 段落分组（每组为 idx 列表）；回退批为 [idxs]（整批归一段） */
  groups: number[][];
}

/** 写库用的单句更新（与主进程 write_transcript_cleanup 的入参对应，camelCase）。 */
export interface CleanupUpdate {
  idx: number;
  cleanText: string;
  paragraph: number;
}

/**
 * 纯函数：把分批清洗结果拼成全库 UPDATE 列表。**段号跨批累加**保持全局单调，
 * 每批至少占一个段号，避免相邻批重号。可单测。
 */
export function assembleCleanup(batches: NormalizedBatch[]): CleanupUpdate[] {
  const updates: CleanupUpdate[] = [];
  let paraBase = 0;
  for (const b of batches) {
    const paraOf = new Map<number, number>();
    let count = 0;
    b.groups.forEach((g, gi) => {
      if (!Array.isArray(g) || !g.length) return;
      for (const idx of g) paraOf.set(Number(idx), paraBase + gi);
      count = Math.max(count, gi + 1);
    });
    for (const idx of b.idxs) {
      updates.push({
        idx,
        cleanText: b.cleanText[idx] ?? '',
        paragraph: paraOf.get(idx) ?? paraBase, // 漏在分组外的句子 → 归本批第一段
      });
    }
    paraBase += Math.max(count, 1); // 至少占一个段号，下一批接续不重号
  }
  return updates;
}

/** 调 DeepSeek 清洗一批：补标点 + 分自然段。返回逐句文本与段落分组（含红线①所需的 idx 集合）。 */
async function cleanupBatch(
  slice: TranscriptSegment[],
  deepseekKey: string,
): Promise<{ cleaned: Map<number, string>; paragraphs: number[][] }> {
  const numbered = slice.map(s => `${s.idx}: ${s.text}`).join('\n');
  const { content } = await chatComplete('transcriptClean', [
    { role: 'user', content: buildCleanupPrompt(numbered) },
  ], { temperature: 0, responseFormat: 'json', apiKey: deepseekKey });
  const parsed = JSON.parse(content || '{}');

  const cleaned = new Map<number, string>();
  for (const x of parsed.sentences ?? []) {
    cleaned.set(Number(x.idx), String(x.text ?? '').trim());
  }
  const paragraphs: number[][] = Array.isArray(parsed.paragraphs) ? parsed.paragraphs : [];
  return { cleaned, paragraphs };
}

/**
 * DeepSeek 清洗：补标点 + 分自然段，**分批**送、**逐批**校验红线①，再一笔事务回写。
 * 红线①：每批返回的句子 idx 集合须与本批原集合**完全一致**；某批不一致/出错 → 仅该批回退原文，不连累全篇。
 */
async function cleanupTranscript(bookId: string, segments: TranscriptSegment[]): Promise<void> {
  if (!segments.length) return;
  const deepseekKey = await getDeepSeekKey().catch(() => '');
  if (!deepseekKey) return; // 无 Key → 跳过清洗，阅读用原始转写

  const batches: NormalizedBatch[] = [];
  for (let i = 0; i < segments.length; i += CLEANUP_BATCH_SIZE) {
    const slice = segments.slice(i, i + CLEANUP_BATCH_SIZE);
    const idxs = slice.map(s => s.idx);
    const fallback: Record<number, string> = {};
    for (const s of slice) fallback[s.idx] = s.text;
    try {
      const { cleaned, paragraphs } = await cleanupBatch(slice, deepseekKey);
      // 红线①：本批边界守恒才采纳清洗，否则整批回退原文
      if (boundariesPreserved(idxs, [...cleaned.keys()])) {
        const cleanText: Record<number, string> = {};
        for (const idx of idxs) cleanText[idx] = cleaned.get(idx) || fallback[idx];
        batches.push({ idxs, cleanText, groups: paragraphs.length ? paragraphs : [idxs] });
      } else {
        batches.push({ idxs, cleanText: fallback, groups: [idxs] });
      }
    } catch (err) {
      console.warn('[transcription] batch cleanup failed, falling back to raw text for this batch:', err);
      batches.push({ idxs, cleanText: fallback, groups: [idxs] });
    }
  }

  const updates = assembleCleanup(batches);
  // 一笔事务批量回写 clean_text/paragraph（主进程命令，取代逐句无事务 UPDATE）
  await invoke('write_transcript_cleanup', { bookId, updates });
}
