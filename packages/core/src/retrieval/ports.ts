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
  /**
   * JOIN chapter_chunks 得到的 spine href，缺失時不设置。与 chapterTitle 同一次 JOIN 带出，
   * 但用途不同：标题是给人看的，href 是章节的稳定身份（chapterRef 的组成部分），
   * Agent V2 的 coverage 遍历单元归属只能用它（见 protocol/researchProcess.ts coverageUnitRef）。
   */
  chapterHref?: string;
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

/**
 * 命中来源标记：vector=向量路命中，bm25=BM25 路命中，direct_read=短文档直读（不经检索）。
 * 双路命中会同时含 'vector' 与 'bm25'；direct_read 恒为单元素数组，不与另两者并存。
 */
export type MatchedBySource = 'vector' | 'bm25' | 'direct_read';

/** 一条检索命中：paragraph_chunk + 各阶段打分/名次标记。 */
export interface RetrievalHit {
  chunk: ChunkRow;
  /** cosine 向量相似度；BEV-377：纯 BM25 命中时置 0（不冒充 cosine，量纲差 ~30 倍）。 */
  score: number;
  /** BEV-328：精排分数（0~1），无精排或精排失败/降级时留空。 */
  rerankScore?: number;
  /** BEV-377：短文档直读命中（全书返回，非检索排序）。 */
  directRead?: boolean;
  /**
   * P1-3b：该 hit 在向量路候选列表中的名次（0 起）；未命中向量路（BM25-only）时不设置。
   * 废弃说明：此前 `ftsRank` 字段名不实——BM25-only 命中时实际承载的是 RRF 融合分（分数），
   * 不是名次；已删除该字段，名次语义由 vectorRank/bm25Rank 承接，分数语义由 rrfScore 承接。
   */
  vectorRank?: number;
  /** P1-3b：该 hit 在本书 BM25 候选列表中的名次（0 起）；未命中 BM25 路（vector-only/直读）时不设置。 */
  bm25Rank?: number;
  /** P1-3b：BM25 原始分（Rust search_chunks_fts 已取负，越大越相关，与 cosine 口径对齐）；未命中 BM25 路时不设置。 */
  bm25Score?: number;
  /** P1-3b：该 hit 的 RRF 融合分数（双路/单路命中都会有，direct-read 不设置）。 */
  rrfScore?: number;
  /** BEV-377：该 hit 在本书（或跨书场景下本书内）RRF 融合列表中的名次（0 起）。 */
  fusedRank?: number;
  /** P1-3b：命中来源（可多路并存），供归因「向量没中，是靠 BM25 进来的」。 */
  matchedBy?: MatchedBySource[];
  /** P1-2：本书 BM25 实际使用的 lexical query（英文书经停用词过滤）；无 BM25/直读时不设置。 */
  lexicalQuery?: string;
  /** P1-2：派生 lexicalQuery 时套用的规则标识，如 ['nfkc','stopwords_en']；zh/未知语言恒为 []。 */
  lexicalRulesApplied?: string[];
  /** P1-2：lexicalQuery 派生为空（全部 token 被滤空）时跳过 BM25，只走向量召回。 */
  lexicalFallback?: 'vector_only';
}

/**
 * P1-3b：retrieval_pipeline trace 用的紧凑候选谱系——每个进入融合池的 chunk 一条。
 * 只记数字/标记，不带正文（正文预览已在既有 kind='retrieval' 事件里，不重复）。
 */
export interface RetrievalPoolTraceHit {
  chunkId: string;
  bookId: string;
  vectorRank?: number;
  bm25Rank?: number;
  bm25Score?: number;
  vectorScore?: number;
  rrfScore?: number;
  fusedRank?: number;
  rerankScore?: number;
  /** 精排后（截断到最终 topK 之前）的名次（0 起）；无精排或精排降级时不设置。 */
  rerankRank?: number;
  matchedBy: MatchedBySource[];
}

/**
 * P1-3b：一次检索管线执行（单书或跨书，一次 searchSimilarChunksCore/searchAcrossBooksCore
 * 调用）的紧凑归因信息，供 trace sink 落 kind='retrieval_pipeline' 事件。降级/异常/空结果
 * 也要产出（degraded 标志 + degradedReason），否则只能看到结果消失，看不出哪一路失败。
 */
export interface RetrievalPipelineTrace {
  naturalQuery: string;
  /** 逐本书的 lexical query 派生结果；单书场景数组长度为 1。 */
  lexicalQueries: Array<{
    bookId?: string;
    lexicalQuery?: string;
    rulesApplied?: string[];
    lexicalFallback?: 'vector_only';
  }>;
  /** 全部命中都来自短文档直读（未触发 embed/RRF/精排）。 */
  directReadOnly: boolean;
  rerankRequested: boolean;
  /** 精排是否实际生效（成功写回 rerankScore 并重排序）；rerankRequested 为 false 时恒为 false。 */
  rerankApplied: boolean;
  degraded: boolean;
  degradedReason?: string;
  /** 候选池纪要（体积控制：默认只保留 Top 20，见 pipeline.ts POOL_TRACE_LIMIT）。 */
  pool: RetrievalPoolTraceHit[];
  /** 截断前的候选池总大小（含未进 pool 的部分，只记数量，不记内容）。 */
  poolTotal: number;
}
