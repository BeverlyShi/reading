/**
 * outline/sourceJump.ts — 材料出处 → 回原文那一处（提炼到画布 · 批 3）
 *
 * 大纲材料带的是段落块的锚（`source_chunk_id`），画布上点它要落到阅读器里的具体位置。
 * 复用对话引用那条现成链路（Citation → citationJumpStore → ReaderPage 的 useCitationJump），
 * 所以这里只做一件事：把一个 chunk_id 翻成一条 Citation。
 *
 * 跳转位置取句级 CFI（sentences 表每句带 cfi_range，同 citationLocator 的口径），拿不到句子
 * 才退回段落起点 `paragraph_chunks.cfi_start`——readSectionService.findParagraphChunk 不带
 * cfi，所以这里自己查一条。chunk 查不到（书删了 / 索引重建过）返回 null，调用方提示「出处已失效」。
 */
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { fetchChunkSentences } from '@/services/citationLocator';
import type { Citation } from '@/services/aiChatService';

interface ChunkAnchorRow {
  book_id: string;
  cfi_start: string | null;
  book_title: string | null;
}

/** chunk_id → 一条可跳转的引用；锚失效（chunk 没了 / 没有任何 CFI）返回 null。 */
export async function resolveSourceCitation(chunkId: string): Promise<Citation | null> {
  if (!isTauri() || !chunkId) return null;
  const db = await getDb();
  const rows = await db.select<ChunkAnchorRow[]>(
    `SELECT p.book_id, p.cfi_start, b.title AS book_title
       FROM paragraph_chunks p
       LEFT JOIN books b ON b.id = p.book_id
      WHERE p.id = ? LIMIT 1`,
    [chunkId],
  );
  const row = rows[0];
  if (!row) return null;

  const sentences = await fetchChunkSentences(chunkId);
  const highlightCfis = sentences.map(s => s.cfiRange);
  const jumpCfi = highlightCfis[0] ?? row.cfi_start ?? '';
  if (!jumpCfi) return null;

  return {
    no: 1,
    // 段落编号是对话那条链路里「第几段候选」的意思，这里没有候选列表，给 0 占位
    chunkIndex: 0,
    quote: '',
    text: '',
    jumpCfi,
    highlightCfis: highlightCfis.length > 0 ? highlightCfis : [jumpCfi],
    bookId: row.book_id,
    ...(row.book_title ? { bookTitle: row.book_title } : {}),
    // 没有逐字声称要验，整段高亮即可
    trust: 'paragraph',
  };
}
