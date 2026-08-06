/**
 * retrieval/ports.ts — 检索核心依赖的 IO 端口定义（BEV-378 A1）。
 *
 * 核心只认这套接口，不关心背后是 Tauri invoke/plugin-sql 还是 node:sqlite/fetch。
 * 产品侧（semanticSearchService.ts）与评测侧（scripts/rag-eval-node-ports.mjs）
 * 各自实现一份 RetrievalPorts，把 SQL/网络/凭证细节留在各自适配器里。
 */

/** paragraph_chunks 一行 + 检索侧常用的两个 JOIN 字段（chapter_title / language）。 */
export interface ChunkRow {
  id: string;
  bookId: string;
  chapterChunkId: string;
  text: string;
  contextText: string | null;
  charCount: number;
  seq: number;
  cfiStart: string | null;
  cfiEnd: string | null;
  /** C1 结构感知切块：同一结构组（列表/表格/引用/代码块）的兄弟块共享此 id，无则 null */
  structGroupId: string | null;
  /** JOIN chapter_chunks 得到，缺失時不设置 */
  chapterTitle?: string;
  /** JOIN books 得到，缺失時不设置 */
  bookLang?: string;
}

/** 向量/BM25 单路候选：{chunkId, score}，两路 score 量纲不同（cosine vs -bm25rank），不可直接比较。 */
export interface RetrievalCandidate {
  chunkId: string;
  score: number;
}

/** 检索核心依赖的全部 IO 能力。 */
export interface RetrievalPorts {
  /** 该书向量 top-k cosine（可选按 chapterChunkIds 限定范围）。 */
  vectorSearch(
    bookId: string,
    queryEmbedding: number[],
    topK: number,
    chapterChunkIds?: string[],
  ): Promise<RetrievalCandidate[]>;
  /** 该书 BM25（FTS5）top-k（可选按 chapterChunkIds 限定范围）。 */
  ftsSearch(
    bookId: string,
    query: string,
    topK: number,
    chapterChunkIds?: string[],
  ): Promise<RetrievalCandidate[]>;
  /** 按 id 批量取回 paragraph_chunks（IN 不保序，核心自行按融合序重排）。 */
  loadChunksByIds(ids: string[]): Promise<Map<string, ChunkRow>>;
  /** 取该书全部 paragraph_chunks（按章节+段落顺序），短文档直读用。 */
  loadAllChunksOfBook(bookId: string, chapterChunkIds?: string[]): Promise<ChunkRow[]>;
  /** 该书已索引字数；查询失败（未知）返回 null，核心据此不判定为直读。 */
  getBookIndexedChars(bookId: string): Promise<number | null>;
  /** 该书正文语言（如 'en'/'zh'）；未知/查询失败返回 null，核心据此派生 BM25 lexical query（P1-2）。 */
  getBookLanguage(bookId: string): Promise<string | null>;
  /** query 文本 → embedding；无凭证/网络失败等一律以 reject 表达，核心统一降级捕获。 */
  embedQuery(text: string): Promise<number[]>;
  /** 精排：返回与 documents 等长的分数数组。 */
  rerank(query: string, documents: string[]): Promise<number[]>;
}

/** 一条检索命中：paragraph_chunk + 各阶段打分/名次标记。 */
export interface RetrievalHit {
  chunk: ChunkRow;
  /** cosine 向量相似度；BEV-377：纯 BM25 命中时置 0（不冒充 cosine，量纲差 ~30 倍）。 */
  score: number;
  /** BEV-328：精排分数（0~1），无精排或精排失败/降级时留空。 */
  rerankScore?: number;
  /** BEV-377：短文档直读命中（全书返回，非检索排序）。 */
  directRead?: boolean;
  /** BEV-377：纯 BM25（无向量命中）时的 RRF 融合分，供排查用；向量命中项不设置。 */
  ftsRank?: number;
  /** BEV-377：该 hit 在本书（或跨书场景下本书内）RRF 融合列表中的名次（0 起）。 */
  fusedRank?: number;
  /** P1-2：本书 BM25 实际使用的 lexical query（英文书经停用词过滤）；无 BM25/直读时不设置。 */
  lexicalQuery?: string;
  /** P1-2：派生 lexicalQuery 时套用的规则标识，如 ['nfkc','stopwords_en']；zh/未知语言恒为 []。 */
  lexicalRulesApplied?: string[];
  /** P1-2：lexicalQuery 派生为空（全部 token 被滤空）时跳过 BM25，只走向量召回。 */
  lexicalFallback?: 'vector_only';
}
