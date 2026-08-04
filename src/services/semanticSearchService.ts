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
import { normalizeHref } from '../utils/hrefUtils';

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
  fusedRank?: number; // BEV-377：该 hit 在本书 RRF 融合列表中的名次（0 起）；跨量纲排序/截断一律用它，不用 score
}

/** 该书已索引字数缓存（索引完成后字数不变；重索引场景可接受会话级缓存偏差） */
const bookIndexedCharsCache = new Map<string, number>();

/**
 * 取该书 paragraph_chunks 的已索引总字数（BEV-377 第二步：短文档直读判据）。
 * 查询失败（表未迁移就绪 / DB 连接瞬时异常）时语义为"未知"，返回 null 而非向上抛错——
 * 调用方把 null 当作"不满足直读条件"继续走正常检索路径（该路径自有外层 try 兜底）。
 */
export async function getBookIndexedChars(bookId: string): Promise<number | null> {
  const cached = bookIndexedCharsCache.get(bookId);
  if (cached !== undefined) return cached;

  try {
    const db = await getDb();
    const rows = await db.select<Array<{ total: number }>>(
      'SELECT COALESCE(SUM(char_count), 0) AS total FROM paragraph_chunks WHERE book_id = $1',
      [bookId],
    );
    const total = rows[0]?.total ?? 0;
    bookIndexedCharsCache.set(bookId, total);
    return total;
  } catch (e) {
    console.warn(`[search] 查询已索引字数失败（book=${bookId}），按"未知"处理，跳过直读判定:`, e);
    return null;
  }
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
    structGroupId: (r.struct_group_id as string | null) ?? null,
  };
}

/**
 * BEV-377 第二步：取该书全部 paragraph_chunks（按章节+段落顺序），组装为「直读」命中。
 * 短文档判据命中时的唯一数据来源——不做 embed/cosine/FTS/rerank，topK 不截断。
 */
export async function fetchAllChunksOfBook(
  bookId: string,
  chapterChunkIds?: string[],
): Promise<SemanticSearchHit[]> {
  if (chapterChunkIds && chapterChunkIds.length === 0) return [];
  const db = await getDb();
  const chapterFilter = chapterChunkIds
    ? ` AND p.chapter_chunk_id IN (${chapterChunkIds.map((_, index) => `$${index + 2}`).join(', ')})`
    : '';
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, c.chapter_title, b.language
       FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
       LEFT JOIN books b ON p.book_id = b.id
       WHERE p.book_id = $1${chapterFilter}
       ORDER BY p.chapter_chunk_id, p.seq`,
    [bookId, ...(chapterChunkIds ?? [])],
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
  opts?: { rerank?: boolean; chapterChunkIds?: string[] },
): Promise<SemanticSearchHit[]> {
  const text = queryText.trim();
  if (!text) return [];

  // BEV-377 第二步：短文档直读分流，先于取 key——是确定性通路，无需 embedding。
  // indexedChars 为 null 表示查询失败（未知），不满足直读条件，继续走下方正常检索路径。
  const indexedChars = await getBookIndexedChars(bookId);
  if (indexedChars !== null && indexedChars > 0 && indexedChars < DIRECT_READ_MAX_CHARS) {
    return fetchAllChunksOfBook(bookId, opts?.chapterChunkIds);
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
    // BEV-377 code review #6：向量路候选数不与 BM25 共用同一常数——精排时保持改造前的
    // RERANK_CANDIDATES（30），避免候选池从"top-30 向量直取"退化为"top-20 向量融合"；
    // 非精排时至少覆盖 topK，避免 topK 较大时候选反而不够用。
    const vectorCandK = opts?.rerank ? RERANK_CANDIDATES : Math.max(HYBRID_CAND_K, topK);
    const [vectorRaw, ftsRaw] = await Promise.all([
      invoke<SearchResultRaw>('search_similar_chunks', {
        bookId,
        queryEmbedding,
        topK: vectorCandK,
        chapterChunkIds: opts?.chapterChunkIds,
      }),
      invoke<FtsSearchResultRaw>('search_chunks_fts', {
        bookId,
        query: text,
        topK: HYBRID_CAND_K,
        chapterChunkIds: opts?.chapterChunkIds,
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
    pool.forEach(({ chunkId, rrfScore }, fusedRank) => {
      const chunk = chunkById.get(chunkId);
      if (!chunk) return;
      const vectorScore = vectorScoreByChunk.get(chunkId);
      const isBm25Only = vectorScore === undefined;
      hits.push({
        chunk,
        // BEV-377 code review #7：BM25-only 命中不再把 rrfScore 冒充 cosine 塞进 score
        // （量纲差 ~30 倍，下游展示/降级排序会系统性低估它），统一置 0；ftsRank 单独保留。
        score: isBm25Only ? 0 : vectorScore,
        ftsRank: isBm25Only ? rrfScore : undefined,
        fusedRank,
        bookLang: bookLangs.get(chunkId),
        chapterTitle: chapterTitles.get(chunkId),
      });
    });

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

/** chapter href → 实际 chapter_chunks.id（超长章节可能对应多行）。 */
export async function getChapterChunkIds(bookId: string, href: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; chapter_href: string }>>(
    'SELECT id, chapter_href FROM chapter_chunks WHERE book_id = $1 ORDER BY summary_order',
    [bookId],
  );
  const wanted = normalizeHref(href);
  return rows.filter(row => normalizeHref(row.chapter_href) === wanted).map(row => row.id);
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
  // getBookIndexedChars 内部已自带 try/catch（单本失败返回 null=未知），这里天然容错，
  // 不会因某一本书查询失败而让 Promise.all 整体 reject。
  const charsByBook = await Promise.all(
    bookIds.map(async (id) => [id, await getBookIndexedChars(id)] as const),
  );
  const shortBookIds = new Set(
    charsByBook.filter(([, chars]) => chars !== null && chars > 0 && chars < DIRECT_READ_MAX_CHARS).map(([id]) => id),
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

    // BEV-328：精排时每本书取更多候选；BEV-377 code review #6：向量路每本候选数保持
    // 改造前的 CROSS_RERANK_K_PER_BOOK，不因新增 BM25 通路被间接砍量。也是"每本书分配
    // 的候选池大小"（融合后按此截断，见下方 perBookPoolK）。
    const perBookPoolK = opts?.rerank ? CROSS_RERANK_K_PER_BOOK : kPerBook;
    // BM25 候选数与向量路解耦，不必共用同一常数（同单书路径 HYBRID_CAND_K 口径）
    const ftsCandKPerBook = HYBRID_CAND_K;

    // 并行搜每本书（向量 + BM25 混合，RRF 融合）；单本失败各自兜底为空，不拖累整体
    const perBook = await Promise.all(longBookIds.map(async (bookId) => {
      try {
        const [vectorRaw, ftsRaw] = await Promise.all([
          invoke<SearchResultRaw>('search_similar_chunks', {
            bookId,
            queryEmbedding,
            topK: perBookPoolK,
          }),
          invoke<FtsSearchResultRaw>('search_chunks_fts', {
            bookId,
            query: text,
            topK: ftsCandKPerBook,
          }).catch((e) => {
            console.warn(`[search] 跨书 BM25 检索失败（book=${bookId}）：`, e);
            return { results: [] } as FtsSearchResultRaw;
          }),
        ]);
        const vectorScoreByChunk = new Map(vectorRaw.results.map((r) => [r.chunkId, r.score]));
        const fused = rrfMerge([vectorRaw.results, ftsRaw.results]);
        // BEV-377 code review #7 附带项：融合结果按"每本书分配的候选池大小"截断
        // （此前未截断，与函数文档语义不符）；fusedRank = 本书 RRF 融合列表内名次。
        return fused.slice(0, perBookPoolK).map(({ chunkId, rrfScore }, fusedRank) => {
          const vectorScore = vectorScoreByChunk.get(chunkId);
          const isBm25Only = vectorScore === undefined;
          return {
            chunkId,
            // BM25-only 命中不再把 rrfScore 冒充 cosine 塞进 score，统一置 0
            score: isBm25Only ? 0 : vectorScore,
            ftsRank: isBm25Only ? rrfScore : undefined,
            fusedRank,
          };
        });
      } catch (e) {
        console.warn(`[search] 跨书检索单本失败（book=${bookId}）：`, e);
        return [] as Array<{ chunkId: string; score: number; ftsRank?: number; fusedRank: number }>;
      }
    }));

    const flat = perBook.flat();
    if (flat.length === 0) return directHits;

    // BEV-377 code review #7：向量 cosine 与 BM25 RRF 分量纲不同，不能混用 score 真实排序/
    // 截断——改用 fusedRank（本书内 RRF 名次）升序，同名次按 score 降序兜底。
    flat.sort((a, b) => a.fusedRank - b.fusedRank || b.score - a.score);

    // BEV-328：精排时合并候选池截到 ≤50；非精排（当前死路径）按 kPerBook×书数截断，
    // 与函数文档"每本书分配的候选池大小"语义一致（此前 flat.length 完全不截断）
    const poolLimit = opts?.rerank ? 50 : kPerBook * longBookIds.length;
    const pool = flat.slice(0, poolLimit);

    // 批量回填文本/CFI（跨书一次取回），再按上面排好的顺序组装
    const { chunks: chunkById, chapterTitles, bookLangs } = await fetchChunksById(pool.map((r) => r.chunkId));
    const hits: SemanticSearchHit[] = [];
    for (const { chunkId, score, ftsRank, fusedRank } of pool) {
      const chunk = chunkById.get(chunkId);
      if (chunk) {
        hits.push({
          chunk,
          score,
          ftsRank,
          fusedRank,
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
