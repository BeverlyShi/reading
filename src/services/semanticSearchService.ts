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
 *
 * BEV-378 A1：检索编排逻辑（短文档直读分流 / 混合召回 / RRF / 精排）已抽到
 * retrieval/pipeline.ts；本文件只是
 * 把 Tauri invoke / plugin-sql / embeddingService / rerankService 包成 RetrievalPorts
 * 喂给核心的适配器，所有导出签名保持不变。
 */

import { invoke } from '@tauri-apps/api/core';
import { getDb } from './db';
import { embedQuery, getSiliconflowKey } from './embeddingService';
import { rerankDocuments } from './rerankService';
import { NoApiKeyError } from './llm/types';
import i18n from '@/i18n';
import type { ParagraphChunk } from '../types/mindmap';
import { normalizeHref } from '../utils/hrefUtils';
import { rrfMerge } from './retrieval/rrf';
import { adjacentSeqs } from './retrieval/neighbors';
import { searchAcrossBooksCore, searchSimilarChunksCore, type SearchOpts } from './retrieval/pipeline';
import type { ChunkRow, MatchedBySource, RetrievalCandidate, RetrievalHit, RetrievalPorts } from './retrieval/ports';

export type { RetrievalPipelineTrace, MatchedBySource } from './retrieval/ports';
export type { SearchOpts } from './retrieval/pipeline';

export { rrfMerge };

/** Rust search_similar_chunks 的返回结构 */
interface SearchResultRaw {
  results: { chunkId: string; score: number }[];
  skipped: number;
}

/** Rust search_chunks_fts 的返回结构（BEV-377 第二步：BM25 通路） */
interface FtsSearchResultRaw {
  results: { chunkId: string; score: number }[];
}

/** 检索命中：paragraph_chunk 全量字段 + cosine 相似度 + 精排分数 + 章节标题 */
export interface SemanticSearchHit {
  chunk: ParagraphChunk;
  score: number; // cosine 向量相似度；BEV-377：纯 BM25 命中时置 0（不冒充 cosine，量纲差 ~30 倍）
  rerankScore?: number; // BEV-328：精排分数（0~1，无精排时留空）
  bookLang?: string; // BEV-328：书籍语言（如 'en'/'zh'）
  chapterTitle?: string; // BEV-321：来自 chapter_chunks.chapter_title
  // 阶段 5（Agent V2 §3.7）：来自 chapter_chunks.chapter_href——章节的稳定身份，
  // coverage 遍历单元归属（chapterRef）的唯一事实来源，与 chapterTitle 同一次 JOIN 带出。
  chapterHref?: string;
  directRead?: boolean; // BEV-377：短文档直读命中（全书返回，非检索排序）
  // P1-3b：ftsRank 已删除（此前字段名不实——BM25-only 命中时实际是 RRF 融合分，不是名次）；
  // 名次语义由 vectorRank/bm25Rank 承接，分数语义由 rrfScore 承接。
  vectorRank?: number; // P1-3b：该 hit 在向量路候选列表中的名次（0 起）；未命中向量路时不设置
  bm25Rank?: number; // P1-3b：该 hit 在本书 BM25 候选列表中的名次（0 起）；未命中 BM25 路时不设置
  bm25Score?: number; // P1-3b：BM25 原始分（Rust 已取负，越大越相关，与 cosine 口径对齐）；未命中 BM25 路时不设置
  rrfScore?: number; // P1-3b：该 hit 的 RRF 融合分数（双路/单路命中都会有，direct-read 不设置）
  fusedRank?: number; // BEV-377：该 hit 在本书 RRF 融合列表中的名次（0 起）；跨量纲排序/截断一律用它，不用 score
  matchedBy?: MatchedBySource[]; // P1-3b：命中来源（可多路并存）——vector-only/bm25-only/双路/direct_read
  lexicalQuery?: string; // P1-2：本书 BM25 实际使用的 lexical query（英文书经停用词过滤）；无 BM25/直读时不设置
  lexicalRulesApplied?: string[]; // P1-2：派生 lexicalQuery 时套用的规则标识，如 ['nfkc','stopwords_en']；zh/未知语言恒为 []
  lexicalFallback?: 'vector_only'; // P1-2：lexicalQuery 派生为空时跳过 BM25，只走向量召回
}

/** 该书已索引字数缓存（索引完成后字数不变；重索引场景可接受会话级缓存偏差） */
const bookIndexedCharsCache = new Map<string, number>();

/** 该书语言缓存（P1-2：语言创建后不变，会话级缓存可接受，同 bookIndexedCharsCache）。 */
const bookLanguageCache = new Map<string, string | null>();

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
    console.warn(`[search] 查询已索引字数失败（book=${bookId}），按"未知"处理，跳过直读判定:`, e); // i18n-exception: 开发者日志 / 报错，现有测试断言了这段中文
    return null;
  }
}

/**
 * P1-2：取该书正文语言（如 'en'/'zh'），供检索层派生 BM25 lexical query。
 * 查询失败/该书未设置语言时语义为"未知"，返回 null——deriveLexicalQuery 遇 null 按非英文
 * 处理（原文原样返回，不套英文停用词规则）。
 */
export async function getBookLanguage(bookId: string): Promise<string | null> {
  const cached = bookLanguageCache.get(bookId);
  if (cached !== undefined) return cached;

  try {
    const db = await getDb();
    const rows = await db.select<Array<{ language: string | null }>>(
      'SELECT language FROM books WHERE id = $1',
      [bookId],
    );
    const language = rows[0]?.language ?? null;
    bookLanguageCache.set(bookId, language);
    return language;
  } catch (e) {
    console.warn(`[search] Failed to read book language (book=${bookId}); treating as unknown:`, e);
    return null;
  }
}

/** paragraph_chunks 行（含 JOIN 出的 chapter_title / chapter_href / language）→ ChunkRow 的共享映射。 */
function rowToChunkRow(r: Record<string, unknown>): ChunkRow {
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
    chapterTitle: (r.chapter_title as string | null) ?? undefined,
    chapterHref: (r.chapter_href as string | null) ?? undefined,
    bookLang: (r.language as string | null) ?? undefined,
  };
}

/** ChunkRow → ParagraphChunk（剥离 chapterTitle/chapterHref/bookLang，三者在 SemanticSearchHit 上是 hit 级字段）。 */
function chunkRowToParagraphChunk(row: ChunkRow): ParagraphChunk {
  const {
    chapterTitle: _chapterTitle,
    chapterHref: _chapterHref,
    bookLang: _bookLang,
    ...paragraphChunk
  } = row;
  return paragraphChunk;
}

/** RetrievalHit（核心产出，chunk 是 ChunkRow）→ SemanticSearchHit（对外契约，chunk 是 ParagraphChunk）。 */
function hitFromCore(hit: RetrievalHit): SemanticSearchHit {
  const { chapterTitle, chapterHref, bookLang } = hit.chunk;
  return {
    chunk: chunkRowToParagraphChunk(hit.chunk),
    score: hit.score,
    rerankScore: hit.rerankScore,
    bookLang,
    chapterTitle,
    chapterHref,
    directRead: hit.directRead,
    vectorRank: hit.vectorRank,
    bm25Rank: hit.bm25Rank,
    bm25Score: hit.bm25Score,
    rrfScore: hit.rrfScore,
    fusedRank: hit.fusedRank,
    matchedBy: hit.matchedBy,
    lexicalQuery: hit.lexicalQuery,
    lexicalRulesApplied: hit.lexicalRulesApplied,
    lexicalFallback: hit.lexicalFallback,
  };
}

/**
 * BEV-377 第二步：取该书全部 paragraph_chunks（按章节+段落顺序）。
 * 短文档判据命中时的唯一数据来源——不做 embed/cosine/FTS/rerank，topK 不截断。
 */
async function loadAllChunksOfBookRows(bookId: string, chapterChunkIds?: string[]): Promise<ChunkRow[]> {
  if (chapterChunkIds && chapterChunkIds.length === 0) return [];
  const db = await getDb();
  const chapterFilter = chapterChunkIds
    ? ` AND p.chapter_chunk_id IN (${chapterChunkIds.map((_, index) => `$${index + 2}`).join(', ')})`
    : '';
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, c.chapter_title, c.chapter_href, b.language
       FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
       LEFT JOIN books b ON p.book_id = b.id
       WHERE p.book_id = $1${chapterFilter}
       ORDER BY p.chapter_chunk_id, p.seq`,
    [bookId, ...(chapterChunkIds ?? [])],
  );
  return rows.map(rowToChunkRow);
}

/** 取该书全部 paragraph_chunks，组装为「直读」命中（供直接调用，如 searchAcrossBooks 短书分流）。 */
export async function fetchAllChunksOfBook(
  bookId: string,
  chapterChunkIds?: string[],
): Promise<SemanticSearchHit[]> {
  const rows = await loadAllChunksOfBookRows(bookId, chapterChunkIds);
  return rows.map((row) => ({
    chunk: chunkRowToParagraphChunk(row),
    score: 1,
    directRead: true,
    matchedBy: ['direct_read'],
    bookLang: row.bookLang,
    chapterTitle: row.chapterTitle,
    chapterHref: row.chapterHref,
  }));
}

/** 无 siliconflow key / 网络失败等一律以 throw 表达，核心 pipeline 统一捕获降级。 */
async function embedQueryPort(text: string): Promise<number[]> {
  const apiKey = await getSiliconflowKey();
  if (!apiKey) {
    console.warn('[search] No siliconflow key; skipping semantic search');
    throw new NoApiKeyError(i18n.t('app:providers.siliconflow'));
  }
  return embedQuery(text, apiKey);
}

/** 把 Tauri invoke / plugin-sql / embeddingService / rerankService 包成核心要的 RetrievalPorts。 */
function buildPorts(): RetrievalPorts {
  return {
    async vectorSearch(bookId, queryEmbedding, topK, chapterChunkIds): Promise<RetrievalCandidate[]> {
      const raw = await invoke<SearchResultRaw>('search_similar_chunks', {
        bookId,
        queryEmbedding,
        topK,
        chapterChunkIds,
      });
      if (raw.skipped > 0) {
        console.warn(`[search] Skipped ${raw.skipped} vectors (corrupt or dimension mismatch)`);
      }
      return raw.results;
    },
    async ftsSearch(bookId, query, topK, chapterChunkIds): Promise<RetrievalCandidate[]> {
      const raw = await invoke<FtsSearchResultRaw>('search_chunks_fts', {
        bookId,
        query,
        topK,
        chapterChunkIds,
      });
      return raw.results;
    },
    async loadChunksByIds(ids): Promise<Map<string, ChunkRow>> {
      const { chunks, chapterTitles, chapterHrefs, bookLangs } = await fetchChunksById(ids);
      const rows = new Map<string, ChunkRow>();
      for (const [id, chunk] of chunks) {
        rows.set(id, {
          ...chunk,
          chapterTitle: chapterTitles.get(id),
          chapterHref: chapterHrefs.get(id),
          bookLang: bookLangs.get(id),
        });
      }
      return rows;
    },
    loadAllChunksOfBook: loadAllChunksOfBookRows,
    getBookIndexedChars,
    getBookLanguage,
    embedQuery: embedQueryPort,
    rerank: rerankDocuments,
  };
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
  opts?: SearchOpts,
): Promise<SemanticSearchHit[]> {
  const hits = await searchSimilarChunksCore(buildPorts(), bookId, queryText, topK, opts);
  return hits.map(hitFromCore);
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
  opts?: SearchOpts,
): Promise<SemanticSearchHit[]> {
  const hits = await searchAcrossBooksCore(buildPorts(), bookIds, queryText, kPerBook, opts);
  return hits.map(hitFromCore);
}

/** 按 id 批量取回 paragraph_chunks（BEV-321：JOIN chapter_chunks 补充章节标题；BEV-328：JOIN books 补充语言）。 */
export async function fetchChunksById(
  ids: string[],
): Promise<{
  chunks: Map<string, ParagraphChunk>;
  chapterTitles: Map<string, string>;
  chapterHrefs: Map<string, string>;
  bookLangs: Map<string, string>;
}> {
  const db = await getDb();
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, c.chapter_title, c.chapter_href, b.language
       FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id
       LEFT JOIN books b ON p.book_id = b.id
       WHERE p.id IN (${placeholders})`,
    ids,
  );
  const chunks = new Map<string, ParagraphChunk>();
  const chapterTitles = new Map<string, string>();
  const chapterHrefs = new Map<string, string>();
  const bookLangs = new Map<string, string>();
  for (const r of rows) {
    const row = rowToChunkRow(r);
    chunks.set(row.id, chunkRowToParagraphChunk(row));
    if (row.chapterTitle) {
      chapterTitles.set(row.id, row.chapterTitle);
    }
    if (row.chapterHref) {
      chapterHrefs.set(row.id, row.chapterHref);
    }
    if (row.bookLang) {
      bookLangs.set(row.id, row.bookLang);
    }
  }
  return { chunks, chapterTitles, chapterHrefs, bookLangs };
}

/** 单个锚点在结构组分支下最多取回的兄弟块数——组扩展的目的是拼回被切碎的清单，不是整章外扩。 */
const NEIGHBOR_STRUCT_GROUP_LIMIT = 4;

/**
 * 取检索锚点的结构邻接块（RAG 可引用邻接扩展 P0）：按锚点 chunkId 查回它同章的前后块
 * （无 struct_group_id）或同结构组兄弟块（有 struct_group_id，最多 4 块）。
 *
 * 与 deliveryContext.ts 的 loadAdjacentRows 的关键区别：那边只取 id/text，产物是 non-citable
 * 的邻接上下文；这里走 fetchChunksById 取回完整行（含 cfi_start/cfi_end 与章节标题/href），
 * 调用方（services/search/searchBooks.ts）据此把邻接块登记成拥有独立 alias 的正式候选——
 * 引用资格判据是 chunk.cfiStart，不带 CFI 的邻接块登记进去全是 non-citable，扩展即落空。
 *
 * 不跨 chapter_chunk_id 由 SQL 天然保证。返回 Map：锚点 chunkId → 该锚点的邻接命中（seq 升序）；
 * 邻接块没有检索分数，score 恒为 0（调用方不读它，排序由锚点顺序 + 追加顺序决定）。
 */
export async function fetchNeighborChunks(
  anchorChunkIds: string[],
): Promise<Map<string, SemanticSearchHit[]>> {
  const byAnchor = new Map<string, SemanticSearchHit[]>();
  // 空 ids 不能进 SQL：`IN ()` 是语法错误。
  if (anchorChunkIds.length === 0) return byAnchor;

  const db = await getDb();
  const placeholders = anchorChunkIds.map((_, i) => `$${i + 1}`).join(', ');
  const anchorRows = await db.select<
    Array<{ id: string; chapter_chunk_id: string; seq: number; struct_group_id: string | null }>
  >(
    `SELECT id, chapter_chunk_id, seq, struct_group_id FROM paragraph_chunks WHERE id IN (${placeholders})`,
    anchorChunkIds,
  );

  const neighborIdsByAnchor = new Map<string, string[]>();
  const wanted = new Set<string>();
  for (const anchor of anchorRows) {
    const rows = anchor.struct_group_id
      ? await db.select<Array<{ id: string }>>(
          `SELECT id FROM paragraph_chunks
             WHERE chapter_chunk_id = $1 AND struct_group_id = $2 AND id != $3
             ORDER BY seq ASC LIMIT $4`,
          [anchor.chapter_chunk_id, anchor.struct_group_id, anchor.id, NEIGHBOR_STRUCT_GROUP_LIMIT],
        )
      : await db.select<Array<{ id: string }>>(
          `SELECT id FROM paragraph_chunks
             WHERE chapter_chunk_id = $1 AND seq IN ($2, $3)
             ORDER BY seq ASC`,
          [anchor.chapter_chunk_id, ...adjacentSeqs(anchor.seq)],
        );
    const ids = rows.map(row => row.id);
    neighborIdsByAnchor.set(anchor.id, ids);
    for (const id of ids) wanted.add(id);
  }
  if (wanted.size === 0) return byAnchor;

  const { chunks, chapterTitles, chapterHrefs, bookLangs } = await fetchChunksById([...wanted]);
  for (const [anchorId, ids] of neighborIdsByAnchor) {
    const hits: SemanticSearchHit[] = [];
    for (const id of ids) {
      const chunk = chunks.get(id);
      if (!chunk) continue;
      const chapterTitle = chapterTitles.get(id);
      const chapterHref = chapterHrefs.get(id);
      const bookLang = bookLangs.get(id);
      hits.push({
        chunk,
        score: 0,
        ...(bookLang ? { bookLang } : {}),
        ...(chapterTitle ? { chapterTitle } : {}),
        ...(chapterHref ? { chapterHref } : {}),
      });
    }
    if (hits.length > 0) byAnchor.set(anchorId, hits);
  }
  return byAnchor;
}
