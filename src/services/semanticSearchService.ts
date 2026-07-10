/**
 * semanticSearchService.ts
 * 语义检索（BEV-41）：query 文本 → bge-m3 向量 → Rust top-k cosine → 回填 paragraph_chunks。
 *
 * 对外只暴露一个 searchSimilarChunks，供 BEV-10 问答 RAG 直接消费。
 * Rust 侧（search_similar_chunks）只返回 {chunkId, score}，文本/CFI 在此层回填。
 * 不设相似度阈值、不过滤——是否截断由调用方（BEV-10）决定。
 */

import { invoke } from '@tauri-apps/api/core';
import { getDb } from './db';
import { embedQuery, getSiliconflowKey } from './embeddingService';
import type { ParagraphChunk } from '../types/mindmap';

/** Rust search_similar_chunks 的返回结构 */
interface SearchResultRaw {
  results: { chunkId: string; score: number }[];
  skipped: number;
}

/** 检索命中：paragraph_chunk 全量字段 + cosine 相似度 + 章节标题 */
export interface SemanticSearchHit {
  chunk: ParagraphChunk;
  score: number;
  chapterTitle?: string; // BEV-321：来自 chapter_chunks.chapter_title
}

/**
 * 语义检索：返回与 query 最相似的 top-k paragraph_chunk（按 score 降序）。
 *
 * 无 siliconflow key、空 query、或书未向量化时返回空数组（不抛错）。
 *
 * @param bookId    书籍 ID（只检索这一本书的向量）
 * @param queryText 查询文本
 * @param topK      返回条数上限
 */
export async function searchSimilarChunks(
  bookId: string,
  queryText: string,
  topK: number,
): Promise<SemanticSearchHit[]> {
  const text = queryText.trim();
  if (!text) return [];

  const apiKey = await getSiliconflowKey();
  if (!apiKey) {
    console.warn('[search] 无 siliconflow key，跳过语义检索');
    return [];
  }

  // 向量化 + 检索任一失败（代理不可用 / 网络错 / 书未向量化）→ 返回空，不抛错（honor docstring）。
  // 让上层（对话 RAG / 关系推断）优雅降级：无检索照常进行，而非整条链路报错中断。
  try {
    const queryEmbedding = await embedQuery(text, apiKey);

    const { results, skipped } = await invoke<SearchResultRaw>('search_similar_chunks', {
      bookId,
      queryEmbedding,
      topK,
    });
    if (skipped > 0) {
      console.warn(`[search] ${skipped} 条向量因损坏/维度不符被跳过`);
    }
    if (results.length === 0) return [];

    // 按 chunk_id 批量取回 paragraph_chunks，再按检索 score 顺序组装（IN 不保序）
    const { chunks: chunkById, chapterTitles } = await fetchChunksById(results.map((r) => r.chunkId));
    const hits: SemanticSearchHit[] = [];
    for (const { chunkId, score } of results) {
      const chunk = chunkById.get(chunkId);
      if (chunk) {
        hits.push({
          chunk,
          score,
          chapterTitle: chapterTitles.get(chunkId),
        });
      }
    }
    return hits;
  } catch (e) {
    console.warn('[search] 语义检索失败，降级为无检索（embedding 代理是否配置？）:', e);
    return [];
  }
}

/**
 * 跨书语义检索（二期）：query 只向量化【一次】，对多本书并行 top-k，合并后按 score 降序。
 * 每条命中的 chunk.bookId 即出处。任一失败静默降级（同 searchSimilarChunks，不抛错）；
 * 单本检索失败不拖累其他书。复用 Rust 单书命令（每本各调一次、共享同一 queryEmbedding），不改 Rust。
 *
 * @param bookIds   要检索的书 id 列表（本主题成员书）
 * @param queryText 查询文本
 * @param kPerBook  每本书取的段数（成本预算）
 */
export async function searchAcrossBooks(
  bookIds: string[],
  queryText: string,
  kPerBook: number,
): Promise<SemanticSearchHit[]> {
  const text = queryText.trim();
  if (!text || bookIds.length === 0) return [];

  const apiKey = await getSiliconflowKey();
  if (!apiKey) {
    console.warn('[search] 无 siliconflow key，跳过跨书检索');
    return [];
  }

  try {
    const queryEmbedding = await embedQuery(text, apiKey); // 只向量化一次
    // 并行搜每本书；单本失败各自兜底为空，不拖累整体
    const perBook = await Promise.all(bookIds.map(async (bookId) => {
      try {
        const { results } = await invoke<SearchResultRaw>('search_similar_chunks', {
          bookId,
          queryEmbedding,
          topK: kPerBook,
        });
        return results;
      } catch (e) {
        console.warn(`[search] 跨书检索单本失败（book=${bookId}）：`, e);
        return [] as { chunkId: string; score: number }[];
      }
    }));

    const flat = perBook.flat();
    if (flat.length === 0) return [];

    // 批量回填文本/CFI（跨书一次取回），再按 score 降序组装
    const { chunks: chunkById, chapterTitles } = await fetchChunksById(flat.map((r) => r.chunkId));
    const hits: SemanticSearchHit[] = [];
    for (const { chunkId, score } of flat) {
      const chunk = chunkById.get(chunkId);
      if (chunk) {
        hits.push({
          chunk,
          score,
          chapterTitle: chapterTitles.get(chunkId),
        });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits;
  } catch (e) {
    console.warn('[search] 跨书检索失败，降级为无检索：', e);
    return [];
  }
}

/** 按 id 批量取回 paragraph_chunks（BEV-321：JOIN chapter_chunks 补充章节标题）。 */
export async function fetchChunksById(
  ids: string[],
): Promise<{ chunks: Map<string, ParagraphChunk>; chapterTitles: Map<string, string> }> {
  const db = await getDb();
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, c.chapter_title
       FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
       WHERE p.id IN (${placeholders})`,
    ids,
  );
  const chunks = new Map<string, ParagraphChunk>();
  const chapterTitles = new Map<string, string>();
  for (const r of rows) {
    chunks.set(r.id as string, {
      id: r.id as string,
      bookId: r.book_id as string,
      chapterChunkId: r.chapter_chunk_id as string,
      text: r.text as string,
      charCount: (r.char_count as number) ?? 0,
      cfiStart: (r.cfi_start as string | null) ?? null,
      cfiEnd: (r.cfi_end as string | null) ?? null,
      seq: (r.seq as number) ?? 0,
    });
    if (r.chapter_title) {
      chapterTitles.set(r.id as string, r.chapter_title as string);
    }
  }
  return { chunks, chapterTitles };
}
