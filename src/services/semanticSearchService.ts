/**
 * semanticSearchService.ts
 * 语义检索（BEV-41）：query 文本 → bge-m3 向量 → Rust top-k cosine → 回填 paragraph_chunks。
 * BEV-377 第二步：新增 BM25（FTS5）通路，与向量召回经 RRF 融合（混合检索）；
 * 短文档（索引字数 < DIRECT_READ_MAX_CHARS）走「直读」——跳过 embed/检索/精排，
 * 直接返回全书 paragraph_chunks（不设 topK 截断，也不需要 siliconflow key）。
 *
 * 对外只暴露 searchSimilarChunks / searchAcrossBooks，供 BEV-10 问答 RAG 直接消费。
 * Rust 侧（search_similar_chunks / search_chunks_fts）只返回 {chunkId, score}，
 * 文本/CFI 在此层回填。不设相似度阈值、不过滤——是否截断由调用方（BEV-10）决定。
 */

import { invoke } from '@tauri-apps/api/core';
import { getDb } from './db';
import { embedQuery, getSiliconflowKey } from './embeddingService';
import { rerankDocuments } from './rerankService';
import type { ParagraphChunk } from '../types/mindmap';

/** Rust search_similar_chunks 的返回结构 */
interface SearchResultRaw {
  results: { chunkId: string; score: number }[];
  skipped: number;
}

/** Rust search_chunks_fts 的返回结构（BEV-377 第二步：BM25 通路） */
interface FtsSearchResultRaw {
  results: { chunkId: string; score: number }[];
}

/** BEV-328：精排候选数（单书） */
const RERANK_CANDIDATES = 30;

/** BEV-328：跨书每本候选数 */
const CROSS_RERANK_K_PER_BOOK = 8;

/** BEV-377 第二步：短文档直读的字数阈值——索引字数低于此值时跳过检索，全文直读 */
const DIRECT_READ_MAX_CHARS = 6000;

/** BEV-377 第二步：混合召回时向量/BM25 每路候选数（融合前，与 topK/是否精排无关） */
const HYBRID_CAND_K = 20;

/** BEV-377 第二步：RRF 融合平滑常数（越大，排名靠后的差异越被抹平） */
const RRF_K = 60;

/** 检索命中：paragraph_chunk 全量字段 + cosine 相似度 + 精排分数 + 章节标题 */
export interface SemanticSearchHit {
  chunk: ParagraphChunk;
  score: number; // cosine 向量相似度（BEV-377：纯 BM25 命中时为 RRF 融合分）
  rerankScore?: number; // BEV-328：精排分数（0~1，无精排时留空）
  bookLang?: string; // BEV-328：书籍语言（如 'en'/'zh'）
  chapterTitle?: string; // BEV-321：来自 chapter_chunks.chapter_title
  directRead?: boolean; // BEV-377：短文档直读命中（全书返回，非检索排序）
  ftsRank?: number; // BEV-377：纯 BM25（无向量命中）时的 RRF 分，供排查用
}

/** 该书已索引字数缓存（索引完成后字数不变；重索引场景可接受会话级缓存偏差） */
const bookIndexedCharsCache = new Map<string, number>();

/** 取该书 paragraph_chunks 的已索引总字数（BEV-377 第二步：短文档直读判据）。 */
export async function getBookIndexedChars(bookId: string): Promise<number> {
  const cached = bookIndexedCharsCache.get(bookId);
  if (cached !== undefined) return cached;

  const db = await getDb();
  const rows = await db.select<Array<{ total: number }>>(
    'SELECT COALESCE(SUM(char_count), 0) AS total FROM paragraph_chunks WHERE book_id = $1',
    [bookId],
  );
  const total = rows[0]?.total ?? 0;
  bookIndexedCharsCache.set(bookId, total);
  return total;
}

/** paragraph_chunks 行（含 JOIN 出的 chapter_title / language）→ ParagraphChunk 的共享映射。 */
function rowToParagraphChunk(r: Record<string, unknown>): ParagraphChunk {
  return {
    id: r.id as string,
    bookId: r.book_id as string,
    chapterChunkId: r.chapter_chunk_id as string,
    text: r.text as string,
    charCount: (r.char_count as number) ?? 0,
    cfiStart: (r.cfi_start as string | null) ?? null,
    cfiEnd: (r.cfi_end as string | null) ?? null,
    seq: (r.seq as number) ?? 0,
    contextText: (r.context_text as string | null) ?? null,
  };
}

/**
 * BEV-377 第二步：取该书全部 paragraph_chunks（按章节+段落顺序），组装为「直读」命中。
 * 短文档判据命中时的唯一数据来源——不做 embed/cosine/FTS/rerank，topK 不截断。
 */
export async function fetchAllChunksOfBook(bookId: string): Promise<SemanticSearchHit[]> {
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, c.chapter_title, b.language
       FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
       LEFT JOIN books b ON p.book_id = b.id
       WHERE p.book_id = $1
       ORDER BY p.chapter_chunk_id, p.seq`,
    [bookId],
  );
  return rows.map((r) => ({
    chunk: rowToParagraphChunk(r),
    score: 1,
    directRead: true,
    bookLang: (r.language as string | null) ?? undefined,
    chapterTitle: (r.chapter_title as string | null) ?? undefined,
  }));
}

/**
 * BEV-377 第二步：Reciprocal Rank Fusion——把多路排好序的候选列表融合成一个排序。
 * 每个列表按下标 rank（0 起）贡献 `1/(k + rank + 1)`，同一 chunkId 跨列表累加，去重。
 * 纯函数，供单测直接驱动。
 */
export function rrfMerge(
  lists: { chunkId: string }[][],
  k: number = RRF_K,
): { chunkId: string; rrfScore: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const prev = scores.get(item.chunkId) ?? 0;
      scores.set(item.chunkId, prev + 1 / (k + rank + 1));
    });
  }
  return Array.from(scores.entries())
    .map(([chunkId, rrfScore]) => ({ chunkId, rrfScore }))
    .sort((a, b) => b.rrfScore - a.rrfScore);
}

/**
 * 语义检索：返回与 query 最相似的 top-k paragraph_chunk（按 score 降序）。
 * 支持可选的精排（BEV-328）。BEV-377 第二步：短文档直读 + 向量/BM25 混合召回（RRF）。
 *
 * 无 siliconflow key、空 query、或书未向量化时返回空数组（不抛错）——但短文档直读
 * 不受 key 限制（直读分流在取 key 之前判定，是确定性通路，行为增强）。
 *
 * @param bookId    书籍 ID（只检索这一本书的向量）
 * @param queryText 查询文本
 * @param topK      返回条数上限
 * @param opts      可选参数 { rerank?: boolean }
 */
export async function searchSimilarChunks(
  bookId: string,
  queryText: string,
  topK: number,
  opts?: { rerank?: boolean },
): Promise<SemanticSearchHit[]> {
  const text = queryText.trim();
  if (!text) return [];

  // BEV-377 第二步：短文档直读分流，先于取 key——是确定性通路，无需 embedding。
  const indexedChars = await getBookIndexedChars(bookId);
  if (indexedChars > 0 && indexedChars < DIRECT_READ_MAX_CHARS) {
    return fetchAllChunksOfBook(bookId);
  }

  const apiKey = await getSiliconflowKey();
  if (!apiKey) {
    console.warn('[search] 无 siliconflow key，跳过语义检索');
    return [];
  }

  // 向量化 + 检索任一失败（代理不可用 / 网络错 / 书未向量化）→ 返回空，不抛错（honor docstring）。
  // 让上层（对话 RAG / 关系推断）优雅降级：无检索照常进行，而非整条链路报错中断。
  try {
    const queryEmbedding = await embedQuery(text, apiKey);

    // 混合召回：向量 top-k 与 BM25 top-k 并行；BM25 失败（表未就绪/语法异常）降级为空列表
    const [vectorRaw, ftsRaw] = await Promise.all([
      invoke<SearchResultRaw>('search_similar_chunks', {
        bookId,
        queryEmbedding,
        topK: HYBRID_CAND_K,
      }),
      invoke<FtsSearchResultRaw>('search_chunks_fts', {
        bookId,
        query: text,
        topK: HYBRID_CAND_K,
      }).catch((e) => {
        console.warn('[search] BM25 检索失败，降级为纯向量结果:', e);
        return { results: [] } as FtsSearchResultRaw;
      }),
    ]);
    if (vectorRaw.skipped > 0) {
      console.warn(`[search] ${vectorRaw.skipped} 条向量因损坏/维度不符被跳过`);
    }

    const vectorScoreByChunk = new Map(vectorRaw.results.map((r) => [r.chunkId, r.score]));
    const fused = rrfMerge([vectorRaw.results, ftsRaw.results]);
    if (fused.length === 0) return [];

    // 精排时多取候选，否则按融合序先取 2 倍 topK 兜底（后续按需截断）
    const poolLimit = opts?.rerank ? RERANK_CANDIDATES : topK * 2;
    const pool = fused.slice(0, poolLimit);

    // 按 chunk_id 批量取回 paragraph_chunks，再按融合序组装（IN 不保序）
    const { chunks: chunkById, chapterTitles, bookLangs } = await fetchChunksById(pool.map((r) => r.chunkId));
    const hits: SemanticSearchHit[] = [];
    for (const { chunkId, rrfScore } of pool) {
      const chunk = chunkById.get(chunkId);
      if (!chunk) continue;
      const vectorScore = vectorScoreByChunk.get(chunkId);
      hits.push({
        chunk,
        score: vectorScore ?? rrfScore,
        ftsRank: vectorScore === undefined ? rrfScore : undefined,
        bookLang: bookLangs.get(chunkId),
        chapterTitle: chapterTitles.get(chunkId),
      });
    }

    // BEV-328：精排逻辑
    if (opts?.rerank && hits.length > 0) {
      try {
        const texts = hits.map(h => h.chunk.contextText ? h.chunk.contextText + '\n' + h.chunk.text : h.chunk.text);
        const rerankScores = await rerankDocuments(text, texts);

        // 如果精排返回结果，附加分数并重新排序
        if (rerankScores.length === hits.length && rerankScores.some(s => s > 0)) {
          for (let i = 0; i < hits.length; i++) {
            hits[i].rerankScore = rerankScores[i];
          }
          // 按精排分数降序排列，取前 topK 个
          hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
          return hits.slice(0, topK);
        }
      } catch (e) {
        console.warn('[search] 精排失败，降级回纯 cosine:', e);
      }
      // 精排失败/降级：直接返回融合排序的结果
    }

    return hits.slice(0, topK);
  } catch (e) {
    console.warn('[search] 语义检索失败，降级为无检索（embedding 代理是否配置？）:', e);
    return [];
  }
}

/**
 * 跨书语义检索（二期）：query 只向量化【一次】，对多本书并行 top-k，合并后按 score 降序。
 * 每条命中的 chunk.bookId 即出处。任一失败静默降级（同 searchSimilarChunks，不抛错）；
 * 单本检索失败不拖累其他书。复用 Rust 单书命令（每本各调一次、共享同一 queryEmbedding），不改 Rust。
 * 支持可选的精排（BEV-328）。BEV-377 第二步：先按已索引字数分流出短书直读，
 * 长书走向量/BM25 混合召回（RRF）；短书结果不经 rerank，直接并入最终结果。
 *
 * @param bookIds   要检索的书 id 列表（本主题成员书）
 * @param queryText 查询文本
 * @param kPerBook  每本书取的段数（成本预算）
 * @param opts      可选参数 { rerank?: boolean }
 */
export async function searchAcrossBooks(
  bookIds: string[],
  queryText: string,
  kPerBook: number,
  opts?: { rerank?: boolean },
): Promise<SemanticSearchHit[]> {
  const text = queryText.trim();
  if (!text || bookIds.length === 0) return [];

  // BEV-377 第二步：先分流出短书（全量直读，跳过检索），其余书照常混合召回。
  const charsByBook = await Promise.all(
    bookIds.map(async (id) => [id, await getBookIndexedChars(id)] as const),
  );
  const shortBookIds = new Set(
    charsByBook.filter(([, chars]) => chars > 0 && chars < DIRECT_READ_MAX_CHARS).map(([id]) => id),
  );
  const longBookIds = bookIds.filter((id) => !shortBookIds.has(id));

  const directHits = (
    await Promise.all(Array.from(shortBookIds).map((id) => fetchAllChunksOfBook(id)))
  ).flat();

  if (longBookIds.length === 0) {
    return directHits; // 全部是短书，无需 embedQuery
  }

  const apiKey = await getSiliconflowKey();
  if (!apiKey) {
    console.warn('[search] 无 siliconflow key，跳过跨书检索');
    return directHits;
  }

  try {
    const queryEmbedding = await embedQuery(text, apiKey); // 只向量化一次

    // BEV-328：精排时每本书取更多候选
    const candKPerBook = opts?.rerank ? CROSS_RERANK_K_PER_BOOK : kPerBook;

    // 并行搜每本书（向量 + BM25 混合，RRF 融合）；单本失败各自兜底为空，不拖累整体
    const perBook = await Promise.all(longBookIds.map(async (bookId) => {
      try {
        const [vectorRaw, ftsRaw] = await Promise.all([
          invoke<SearchResultRaw>('search_similar_chunks', {
            bookId,
            queryEmbedding,
            topK: candKPerBook,
          }),
          invoke<FtsSearchResultRaw>('search_chunks_fts', {
            bookId,
            query: text,
            topK: candKPerBook,
          }).catch((e) => {
            console.warn(`[search] 跨书 BM25 检索失败（book=${bookId}）：`, e);
            return { results: [] } as FtsSearchResultRaw;
          }),
        ]);
        const vectorScoreByChunk = new Map(vectorRaw.results.map((r) => [r.chunkId, r.score]));
        const fused = rrfMerge([vectorRaw.results, ftsRaw.results]);
        return fused.map(({ chunkId, rrfScore }) => ({
          chunkId,
          score: vectorScoreByChunk.get(chunkId) ?? rrfScore,
        }));
      } catch (e) {
        console.warn(`[search] 跨书检索单本失败（book=${bookId}）：`, e);
        return [] as { chunkId: string; score: number }[];
      }
    }));

    const flat = perBook.flat();
    if (flat.length === 0) return directHits;

    // 按融合 score 降序排列（向量命中用 cosine，纯 BM25 命中用 rrfScore）
    flat.sort((a, b) => b.score - a.score);

    // BEV-328：精排时合并候选池截到 ≤50
    const poolLimit = opts?.rerank ? 50 : flat.length;
    const pool = flat.slice(0, poolLimit);

    // 批量回填文本/CFI（跨书一次取回），再按 score 顺序组装
    const { chunks: chunkById, chapterTitles, bookLangs } = await fetchChunksById(pool.map((r) => r.chunkId));
    const hits: SemanticSearchHit[] = [];
    for (const { chunkId, score } of pool) {
      const chunk = chunkById.get(chunkId);
      if (chunk) {
        hits.push({
          chunk,
          score,
          bookLang: bookLangs.get(chunkId),
          chapterTitle: chapterTitles.get(chunkId),
        });
      }
    }

    // BEV-328：精排逻辑
    if (opts?.rerank && hits.length > 0) {
      try {
        const texts = hits.map(h => h.chunk.contextText ? h.chunk.contextText + '\n' + h.chunk.text : h.chunk.text);
        const rerankScores = await rerankDocuments(text, texts);

        // 如果精排返回结果
        if (rerankScores.length === hits.length && rerankScores.some(s => s > 0)) {
          for (let i = 0; i < hits.length; i++) {
            hits[i].rerankScore = rerankScores[i];
          }
          // 按精排分数降序排列
          hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
          return [...hits, ...directHits];
        }
      } catch (e) {
        console.warn('[search] 跨书精排失败，降级回纯 cosine:', e);
      }
      // 精排失败/降级：直接返回 cosine 排序的结果（已在上面排序）
    }

    return [...hits, ...directHits];
  } catch (e) {
    console.warn('[search] 跨书检索失败，降级为无检索：', e);
    return directHits;
  }
}

/** 按 id 批量取回 paragraph_chunks（BEV-321：JOIN chapter_chunks 补充章节标题；BEV-328：JOIN books 补充语言）。 */
export async function fetchChunksById(
  ids: string[],
): Promise<{ chunks: Map<string, ParagraphChunk>; chapterTitles: Map<string, string>; bookLangs: Map<string, string> }> {
  const db = await getDb();
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, c.chapter_title, b.language
       FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
       LEFT JOIN books b ON p.book_id = b.id
       WHERE p.id IN (${placeholders})`,
    ids,
  );
  const chunks = new Map<string, ParagraphChunk>();
  const chapterTitles = new Map<string, string>();
  const bookLangs = new Map<string, string>();
  for (const r of rows) {
    chunks.set(r.id as string, rowToParagraphChunk(r));
    if (r.chapter_title) {
      chapterTitles.set(r.id as string, r.chapter_title as string);
    }
    if (r.language) {
      bookLangs.set(r.id as string, r.language as string);
    }
  }
  return { chunks, chapterTitles, bookLangs };
}
