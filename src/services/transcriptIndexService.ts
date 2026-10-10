/**
 * transcriptIndexService.ts — BEV-218/③ 把转写并入既有「分块 + 向量」管线（RAG），
 * 让 AI 面板能检索/引用某个时间块。复用 Rust `write_chapter_phase1` 原子写 + embeddingService 向量化。
 *
 * 红线②：transcript 无 CFI——用合成时间码 `t:<ms>` / `t:<start>-<end>` 占 cfi_* 列（列只是 TEXT），
 * 既满足 NOT NULL 约束，又把时间信息带进检索结果，供引用标到对应时间点。
 */
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getDb } from './db';
import { createEmbeddingMounter, getSiliconflowKey } from './embeddingService';
import type { ParagraphChunk, Sentence } from '@/types/mindmap';
import type { TranscriptSegmentInput } from './transcriptReadService';

export const TRANSCRIPT_CHAPTER_HREF = 'transcript';
/** 合成时间码前缀（区别于 epub 的 epubcfi）——引用展示处据此把 cfi 还原为 mm:ss。 */
export const TIME_CFI_PREFIX = 't:';
/**
 * 单个 chunk 字数上限——与 epub chunkingService 对齐（maxChunkChars: 1500）。
 * 在「整句（转写句）边界」落刀：攒到加上下一句会超此上限就收口、开新块，绝不切断句子/时间点。
 * 缺这道上限会切出超大块（实测 1.5 万字），超出向量模型输入而整批向量化失败 → 转写检索不到。
 */
const MAX_CHUNK_CHARS = 1500;

export interface TranscriptChunkBundle {
  chapterChunk: {
    id: string;
    bookId: string;
    chapterHref: string;
    chapterTitle: string | null;
    charCount: number;
    cfiStart: string | null;
    cfiEnd: string | null;
    summaryOrder: number;
  };
  paragraphChunks: ParagraphChunk[];
  sentences: Sentence[];
}

/**
 * 纯函数：把逐句转写构造成 chapter_chunk(1) + paragraph_chunks(时间块) + sentences(逐句)。
 * 分块规则与阅读面板一致（按 paragraph 归并，null 各自成块），保证「检索命中块 = 阅读看到的块」。可单测。
 */
export function buildTranscriptChunks(
  bookId: string,
  title: string,
  segments: TranscriptSegmentInput[],
  now: number = Date.now(),
): TranscriptChunkBundle {
  const chapterChunkId = `${bookId}:transcript`;
  const paragraphChunks: ParagraphChunk[] = [];
  const sentences: Sentence[] = [];

  let cur: { key: string; chunk: ParagraphChunk; parts: string[]; chars: number; n: number } | null = null;
  let seq = 0;
  const closeChunk = () => {
    if (cur) {
      cur.chunk.text = cur.parts.join('');
      cur.chunk.charCount = cur.chunk.text.length;
      cur = null;
    }
  };

  for (const s of segments) {
    const key = s.paragraph != null ? `p${s.paragraph}` : `s${s.idx}`;
    const txt = s.cleanText && s.cleanText.trim() ? s.cleanText : s.text;
    // 收口条件：①段落变了；②当前块非空且再加这句会超字数上限（按整句落刀，不切断句子/时间点）
    if (cur && (cur.key !== key || cur.chars + txt.length > MAX_CHUNK_CHARS)) {
      closeChunk();
    }
    if (!cur) {
      const chunk: ParagraphChunk = {
        id: `${chapterChunkId}:p${seq}`,
        bookId,
        chapterChunkId,
        text: '',
        charCount: 0,
        cfiStart: `${TIME_CFI_PREFIX}${s.startMs}`,
        cfiEnd: `${TIME_CFI_PREFIX}${s.endMs}`,
        seq,
        contextText: null, // 转写正文尚未注释；转写流程当前不挂上下文注释（BEV-377 第三步门控）
        structGroupId: null, // 转写文本无结构组概念（C1 只覆盖 EPUB/PDF/Article 分块）
      };
      paragraphChunks.push(chunk);
      cur = { key, chunk, parts: [], chars: 0, n: 0 };
      seq += 1;
    }
    cur.parts.push(txt);
    cur.chars += txt.length;
    cur.chunk.cfiEnd = `${TIME_CFI_PREFIX}${s.endMs}`;
    sentences.push({
      id: `${bookId}:s${s.idx}`,
      bookId,
      chapterHref: TRANSCRIPT_CHAPTER_HREF,
      ordinal: s.idx,
      text: txt,
      cfiRange: `${TIME_CFI_PREFIX}${s.startMs}-${s.endMs}`,
      createdAt: now,
      chunkId: cur.chunk.id,
      seqInChunk: cur.n,
    });
    cur.n += 1;
  }
  closeChunk();

  const charCount = paragraphChunks.reduce((a, c) => a + c.charCount, 0);
  return {
    chapterChunk: {
      id: chapterChunkId,
      bookId,
      chapterHref: TRANSCRIPT_CHAPTER_HREF,
      chapterTitle: title || null,
      charCount,
      cfiStart: segments.length ? `${TIME_CFI_PREFIX}${segments[0].startMs}` : null,
      cfiEnd: segments.length ? `${TIME_CFI_PREFIX}${segments[segments.length - 1].endMs}` : null,
      summaryOrder: 0,
    },
    paragraphChunks,
    sentences,
  };
}

/**
 * 把一本 transcript 并入语义管线：写三层数据（Rust 原子，幂等：先删后插）+ 向量化（有硅基流动 key 才做）。
 * 后台调用、不阻塞；无 key 时仍写分块/句（向量缺失，行为同未配 key 的普通书）。
 */
export async function indexTranscriptForRag(bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<
    Array<{ idx: number; start_ms: number; end_ms: number; text: string; clean_text: string | null; paragraph: number | null }>
  >('SELECT idx, start_ms, end_ms, text, clean_text, paragraph FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC', [bookId]);
  if (!rows.length) return;

  const titleRows = await db.select<Array<{ title: string }>>('SELECT title FROM books WHERE id = ? LIMIT 1', [bookId]);
  const title = titleRows[0]?.title ?? '视频'; // i18n-exception: 写进检索索引的章节标题

  const segments: TranscriptSegmentInput[] = rows.map(r => ({
    idx: r.idx,
    startMs: r.start_ms,
    endMs: r.end_ms,
    text: r.text,
    cleanText: r.clean_text,
    paragraph: r.paragraph,
  }));

  const { chapterChunk, paragraphChunks, sentences } = buildTranscriptChunks(bookId, title, segments);

  await invoke('write_chapter_phase1', { chapterChunk, paragraphChunks, sentences });

  const key = await getSiliconflowKey().catch(() => '');
  if (key) {
    const mounter = createEmbeddingMounter(key);
    mounter.mountChapter(paragraphChunks);
    await mounter.finish();
  }
}

/**
 * 安全网：转写「有句但向量没齐」（首次向量化失败 / 旧版超大块 / 网络波动）时后台重新索引一次；
 * 已就绪则跳过。供转写阅读器打开时调用，自愈历史未向量化的转写，让 AI 能检索它。幂等、不阻塞。
 */
export async function ensureTranscriptIndexed(bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<Array<{ segs: number; chunks: number; embeds: number }>>(
    `SELECT
       (SELECT COUNT(*) FROM transcript_segments WHERE book_id = ?) AS segs,
       (SELECT COUNT(*) FROM paragraph_chunks    WHERE book_id = ?) AS chunks,
       (SELECT COUNT(*) FROM chunk_embeddings     WHERE book_id = ?) AS embeds`,
    [bookId, bookId, bookId],
  );
  const segs = rows[0]?.segs ?? 0;
  const chunks = rows[0]?.chunks ?? 0;
  const embeds = rows[0]?.embeds ?? 0;
  if (segs === 0) return; // 没转写句，无需索引
  if (chunks > 0 && embeds >= chunks) return; // 块与向量齐备 → 已就绪
  await indexTranscriptForRag(bookId); // 缺块或缺向量 → 重新索引（write_chapter_phase1 先删后插，幂等）
}
