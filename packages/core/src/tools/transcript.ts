/**
 * tools/transcript.ts — 音视频（format === 'transcript'）给模型读的文字稿与转写状态，两侧宿主共用。
 *
 * 文字稿一句一行 `[mm:ss] 说话人1：句子`，说话人切换处空一行；content_raw 里存的是播客简介（show notes），
 * 有就放在最前面。拼法只在这里写一遍：读原文、在原文里搜、transcribe_media 的预览都是这一份，
 * 字符偏移是同一把尺子。
 *
 * 转写状态四种：已转写（转写句已落库）/ 转写中 / 转写失败 / 未转写。导入不再自动转写，
 * 「没有转写句」不再等于「转写中」——要看 app 里的任务状态（McpToolDeps.getTranscribeState）。
 */

import { pick, type Bilingual } from './lang.js';
import { toPlainText } from './plainText.js';
import type { McpBook, McpToolDeps, McpTranscriptSegment, McpUiLanguage } from './types.js';
import { TRANSCRIBE_EST_CNY_PER_HOUR } from '../transcribe/index.js';

/** app（PlatformDatabase）和无头侧（SqlExecutor）都有的那一个方法 */
interface SelectDb {
  select<T>(sql: string, params?: unknown[]): Promise<T>;
}

/** 一份音视频的转写状态：不是音视频的书没有这一项 */
export type TranscriptStatus = 'ready' | 'transcribing' | 'failed' | 'idle';

export const TRANSCRIPT_STATUS_LABEL: Record<TranscriptStatus, Bilingual> = {
  ready: { zh: '已转写', en: 'Transcribed' },
  transcribing: { zh: '转写中', en: 'Transcribing' },
  failed: { zh: '转写失败', en: 'Transcription failed' },
  idle: { zh: '未转写', en: 'Not transcribed' },
};

/** 正在跑的任务优先（强制重转时转写句还在）；其次看转写句落没落库，最后看上次失败没有 */
export function transcriptStatus(book: McpBook): TranscriptStatus | null {
  if (book.format !== 'transcript') return null;
  if (book.transcribeState === 'transcribing') return 'transcribing';
  if (book.transcriptReady) return 'ready';
  if (book.transcribeState === 'failed') return 'failed';
  return 'idle';
}

/** 给音视频填上 app 里此刻的转写任务状态；宿主没有这一项（无头侧）原样返回，一律按 idle */
export async function withTranscribeStates(books: McpBook[], deps: McpToolDeps): Promise<McpBook[]> {
  const get = deps.getTranscribeState;
  if (!get) return books;
  return Promise.all(books.map(async book => {
    if (book.format !== 'transcript') return book;
    const state = await get(book.id).catch(() => 'idle' as const);
    return state === 'idle' ? book : { ...book, transcribeState: state };
  }));
}

/** 读不到文字稿时交给模型的那句话（转写中 / 转写失败 / 未转写） */
export function transcriptPendingNote(status: Exclude<TranscriptStatus, 'ready'>, lang: McpUiLanguage): string {
  const cost = TRANSCRIBE_EST_CNY_PER_HOUR;
  const texts: Record<typeof status, Bilingual> = {
    transcribing: {
      zh: '这份还在转写中，现在读不到文字稿。如实告诉用户等转写完成后再试，不要编内容，也不要重复提交转写。',
      en: 'This one is still being transcribed, so its transcript cannot be read yet. Tell the user plainly to try again '
        + 'after transcription finishes; do not make up content or submit it again.',
    },
    failed: {
      zh: `这份上次转写失败了，现在没有文字稿。可调用 transcribe_media 重新提取文字（用户自付费，一小时约 ¥${cost}），先征得用户同意；不要编内容。`,
      en: `The last transcription of this one failed, so there is no transcript. You can call transcribe_media to try again `
        + `(the user pays, about ¥${cost} per hour) after the user agrees; do not make up content.`,
    },
    idle: {
      zh: `这份音视频还没转写，没有文字稿。可调用 transcribe_media 提取文字（用户自付费，一小时约 ¥${cost}），先征得用户同意；不要编内容。`,
      en: `This audio / video has not been transcribed yet, so there is no transcript. You can call transcribe_media to `
        + `extract the text (the user pays, about ¥${cost} per hour) after the user agrees; do not make up content.`,
    },
  };
  return pick(lang, texts[status]);
}

/** 时间点：一小时以内 mm:ss，一小时起 h:mm:ss */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${String(m).padStart(2, '0')}:${s}`;
}

/** 说话人编号：识别结果从 0 起，给人看从 1 起 */
function speakerLabel(speakerId: number, lang: McpUiLanguage): string {
  return lang === 'en' ? `Speaker ${speakerId + 1}: ` : `说话人${speakerId + 1}：`;
}

/** 一句一行的文字稿：没有说话人只写时间；说话人切换处空一行 */
export function formatTranscriptLines(segments: readonly McpTranscriptSegment[], lang: McpUiLanguage): string {
  const out: string[] = [];
  let prev: number | null | undefined;
  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;
    const speaker = seg.speakerId ?? null;
    if (prev !== undefined && speaker !== prev) out.push('');
    prev = speaker;
    out.push(`[${formatClock(seg.startMs)}] ${speaker == null ? '' : speakerLabel(speaker, lang)}${text}`);
  }
  return out.join('\n');
}

/** 简介（有的话）+ 文字稿。没有转写句时只剩简介；两样都没有是空串 */
export function formatTranscript(
  segments: readonly McpTranscriptSegment[],
  intro: string,
  lang: McpUiLanguage,
): string {
  const lines = formatTranscriptLines(segments, lang);
  const notes = toPlainText(intro);
  if (!notes) return lines;
  const head = `${pick(lang, { zh: '简介', en: 'Show notes' })}\n\n${notes}`;
  return lines ? `${head}\n\n${lines}` : head;
}

/** 时长：最后一句的结束时间；没有转写句为 0 */
export function transcriptDurationMs(segments: readonly McpTranscriptSegment[]): number {
  return segments.reduce((max, seg) => Math.max(max, seg.endMs || 0), 0);
}

/** 一份音视频的逐句转写（按 idx 升序），整理过的文字优先 */
export async function transcriptSegmentsFromDb(db: SelectDb, bookId: string): Promise<McpTranscriptSegment[]> {
  const rows = await db.select<Array<{ start_ms: number; end_ms: number; t: string | null; speaker_id: number | null }>>(
    'SELECT start_ms, end_ms, COALESCE(clean_text, text) AS t, speaker_id FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC',
    [bookId],
  );
  return rows.map(row => ({
    startMs: Number(row.start_ms) || 0,
    endMs: Number(row.end_ms) || 0,
    text: row.t ?? '',
    speakerId: typeof row.speaker_id === 'number' ? row.speaker_id : null,
  }));
}

/**
 * 一本书给模型读的纯文本（两侧宿主的 getBookRawText 都走这里）：
 * 音视频从 transcript_segments 组文字稿，content_raw 当简介放前面；其余格式读 content_raw，
 * 库里没登记这本书（format 读不到）时有转写句照样按文字稿拼。
 */
export async function bookRawTextFromDb(db: SelectDb, bookId: string, lang: McpUiLanguage = 'zh'): Promise<string> {
  const [formats, raws] = await Promise.all([
    db.select<Array<{ format: string | null }>>('SELECT format FROM books WHERE id = ? LIMIT 1', [bookId]),
    db.select<Array<{ raw_text: string | null }>>('SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1', [bookId]),
  ]);
  const raw = raws[0]?.raw_text ?? '';
  const format = formats[0]?.format;
  if (format !== 'transcript' && raw.trim()) return raw;
  if (format !== 'transcript' && format != null) return '';
  return formatTranscript(await transcriptSegmentsFromDb(db, bookId), format === 'transcript' ? raw : '', lang);
}
