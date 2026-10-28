/**
 * transcriptReadService.ts — BEV-217 转写阅读「读侧」：取转写句、按时间块分组、读写播放进度。
 * 与 transcriptionService（写侧/管线）分开，且 groupIntoBlocks 为纯函数便于单测。
 */
import { isTauri } from './env';
import { getDb } from './db';

export interface TranscriptSegmentInput {
  idx: number;
  startMs: number;
  endMs: number;
  text: string;
  cleanText?: string | null;
  paragraph?: number | null;
  /** 说话人编号（BEV-250 播客 diarization）；本地文件转写为 null。 */
  speakerId?: number | null;
}

/** 一个「时间块」= 一个清洗后的自然段（或无清洗时的单句）。点段跳播的单位。 */
export interface TranscriptBlock {
  /** 块起始毫秒（首句 start_ms）——点段跳播的目标时刻 */
  startMs: number;
  /** 块结束毫秒（末句 end_ms）——用于高亮区间判断 */
  endMs: number;
  /** 块正文（段内各句 clean_text||text 拼接） */
  text: string;
  /** 块首句序号（进度/提炼锚点用） */
  segIdxStart: number;
  /** 说话人编号（BEV-250）；无 diarization 时为 null。阅读视图按此分段展示说话人。 */
  speakerId?: number | null;
}

/**
 * 把逐句转写按 paragraph 归并成时间块。
 * - paragraph 非空：同段相邻句归一块（清洗已分自然段）。
 * - paragraph 为 null（未清洗）：每句各自成块，保证仍可读、可点。
 * - BEV-250：说话人切换处**强制断块**（diarization 的 speaker_id 进入分组键），
 *   保证一块只属一个说话人；speaker_id 全 null（本地文件链路）时退化为原 paragraph 分块。
 */
export function groupIntoBlocks(segments: TranscriptSegmentInput[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let cur: { key: string; startMs: number; endMs: number; parts: string[]; idxStart: number; speakerId: number | null } | null = null;
  const flush = () => {
    if (cur) {
      blocks.push({ startMs: cur.startMs, endMs: cur.endMs, text: cur.parts.join(''), segIdxStart: cur.idxStart, speakerId: cur.speakerId });
      cur = null;
    }
  };
  for (const s of segments) {
    const spk = s.speakerId ?? null;
    const base = s.paragraph != null ? `p${s.paragraph}` : `s${s.idx}`;
    const key = `${spk ?? '-'}|${base}`; // 说话人变化 → key 变 → 断块
    const txt = s.cleanText && s.cleanText.trim() ? s.cleanText : s.text;
    if (!cur || cur.key !== key) {
      flush();
      cur = { key, startMs: s.startMs, endMs: s.endMs, parts: [txt], idxStart: s.idx, speakerId: spk };
    } else {
      cur.parts.push(txt);
      cur.endMs = s.endMs;
    }
  }
  flush();
  return blocks;
}

/** 文字稿里的一句：点了从这里播，正在播时浅灰底 */
export interface TranscriptSentence {
  idx: number;
  startMs: number;
  endMs: number;
  text: string;
}

/** 文字稿的一段：段首时间点 + 说话人，段内逐句可点 */
export interface TranscriptParagraph {
  startMs: number;
  endMs: number;
  speakerId: number | null;
  sentences: TranscriptSentence[];
}

/**
 * 逐句转写 → 阅读页的段（句子保留，不拼接）。
 * - 有说话人：同一说话人连续的句子合成一段；清洗分过自然段（paragraph 非空）的再按自然段断开。
 * - 没说话人：按 paragraph 归段；paragraph 也为空（未清洗）则一句一段。
 */
export function groupIntoParagraphs(segments: TranscriptSegmentInput[]): TranscriptParagraph[] {
  const out: TranscriptParagraph[] = [];
  let curKey: string | null = null;
  for (const s of segments) {
    const spk = s.speakerId ?? null;
    const para = s.paragraph != null ? `p${s.paragraph}` : spk != null ? 'p-' : `s${s.idx}`;
    const key = `${spk ?? '-'}|${para}`;
    const text = s.cleanText && s.cleanText.trim() ? s.cleanText : s.text;
    const sentence = { idx: s.idx, startMs: s.startMs, endMs: s.endMs, text };
    const last = out[out.length - 1];
    if (last && key === curKey) {
      last.sentences.push(sentence);
      last.endMs = s.endMs;
    } else {
      out.push({ startMs: s.startMs, endMs: s.endMs, speakerId: spk, sentences: [sentence] });
      curKey = key;
    }
  }
  return out;
}

async function loadSegmentRows(bookId: string): Promise<TranscriptSegmentInput[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<
    Array<{ idx: number; start_ms: number; end_ms: number; text: string; clean_text: string | null; paragraph: number | null; speaker_id: number | null }>
  >(
    'SELECT idx, start_ms, end_ms, text, clean_text, paragraph, speaker_id FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC',
    [bookId],
  );
  return rows.map(r => ({
    idx: r.idx,
    startMs: r.start_ms,
    endMs: r.end_ms,
    text: r.text,
    cleanText: r.clean_text,
    paragraph: r.paragraph,
    speakerId: r.speaker_id,
  }));
}

export async function loadTranscriptParagraphs(bookId: string): Promise<TranscriptParagraph[]> {
  return groupIntoParagraphs(await loadSegmentRows(bookId));
}

export async function loadTranscriptBlocks(bookId: string): Promise<TranscriptBlock[]> {
  return groupIntoBlocks(await loadSegmentRows(bookId));
}

/**
 * BEV-250：用引文回查转写时间码（毫秒）。供「看原文·进原书这一处」在节点来源没有时间码哨兵
 * （旧 AI 节点 cfi=null）时的兜底——引文即 chunk 文本，按文本前缀命中 paragraph_chunks，
 * 读其 cfi_start（格式 `t:<ms>`）。命中不到返回 null。
 */
export async function findTranscriptMsByQuote(bookId: string, quote: string): Promise<number | null> {
  if (!isTauri()) return null;
  const q = quote.trim();
  if (!q) return null;
  const db = await getDb();
  const head = q.slice(0, 16); // 用前段做前缀匹配，容忍清洗/截断带来的尾部差异
  const rows = await db.select<Array<{ cfi_start: string | null }>>(
    `SELECT cfi_start FROM paragraph_chunks
       WHERE book_id = ? AND cfi_start LIKE 't:%'
         AND (text = ? OR text LIKE ? OR ? LIKE text || '%')
     ORDER BY seq ASC LIMIT 1`,
    [bookId, q, head + '%', q],
  );
  const m = /^t:(\d+)/.exec(rows[0]?.cfi_start ?? '');
  return m ? Number(m[1]) : null;
}

// ── 播放进度（红线②：用播放时间，不套 CFI）——走 settings 表，免迁移 ──────────────
const POS_PREFIX = 'transcript_pos:';

export async function getTranscriptPosition(bookId: string): Promise<number> {
  if (!isTauri()) return 0;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [POS_PREFIX + bookId]);
  const ms = Number(rows[0]?.value);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export async function saveTranscriptPosition(bookId: string, ms: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [POS_PREFIX + bookId, String(Math.round(ms))],
  );
}

/** 秒 → mm:ss（时间码 chip） */
export function formatTimecode(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 毫秒 → 播放器时间：不足一小时 m:ss，否则 h:mm:ss */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** 简介里的时间点（`04:25` / `1:02:10`）切成「文字 / 时间点」片段，时间点可点跳播 */
export type IntroPiece = { text: string; ms?: number };

export function splitTimecodes(text: string): IntroPiece[] {
  const out: IntroPiece[] = [];
  const re = /(?<![\d:])(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)(?![\d:])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    const h = m[1] ? Number(m[1]) : 0;
    out.push({ text: m[0], ms: ((h * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
