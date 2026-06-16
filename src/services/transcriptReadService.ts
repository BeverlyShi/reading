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
}

/**
 * 把逐句转写按 paragraph 归并成时间块。
 * - paragraph 非空：同段相邻句归一块（清洗已分自然段）。
 * - paragraph 为 null（未清洗）：每句各自成块，保证仍可读、可点。
 */
export function groupIntoBlocks(segments: TranscriptSegmentInput[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let cur: { key: string; startMs: number; endMs: number; parts: string[]; idxStart: number } | null = null;
  const flush = () => {
    if (cur) {
      blocks.push({ startMs: cur.startMs, endMs: cur.endMs, text: cur.parts.join(''), segIdxStart: cur.idxStart });
      cur = null;
    }
  };
  for (const s of segments) {
    const key = s.paragraph != null ? `p${s.paragraph}` : `s${s.idx}`;
    const txt = s.cleanText && s.cleanText.trim() ? s.cleanText : s.text;
    if (!cur || cur.key !== key) {
      flush();
      cur = { key, startMs: s.startMs, endMs: s.endMs, parts: [txt], idxStart: s.idx };
    } else {
      cur.parts.push(txt);
      cur.endMs = s.endMs;
    }
  }
  flush();
  return blocks;
}

export async function loadTranscriptBlocks(bookId: string): Promise<TranscriptBlock[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<
    Array<{ idx: number; start_ms: number; end_ms: number; text: string; clean_text: string | null; paragraph: number | null }>
  >(
    'SELECT idx, start_ms, end_ms, text, clean_text, paragraph FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC',
    [bookId],
  );
  return groupIntoBlocks(
    rows.map(r => ({
      idx: r.idx,
      startMs: r.start_ms,
      endMs: r.end_ms,
      text: r.text,
      cleanText: r.clean_text,
      paragraph: r.paragraph,
    })),
  );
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
