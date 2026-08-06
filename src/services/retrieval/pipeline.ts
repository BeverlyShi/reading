/**
 * retrieval/pipeline.ts — 检索编排核心（BEV-378 A1，从 semanticSearchService.ts 抽出）。
 *
 * 只编排「短文档直读分流 → 向量/BM25 混合召回 → RRF 融合 → 精排」，全部 IO 经
 * RetrievalPorts 注入。零 SQL、零 Tauri、零 DOM——产品（Tauri 适配器）与评测
 * （Node 适配器）各自实现 RetrievalPorts 后共用这份逻辑。
 */

import { CROSS_RERANK_K_PER_BOOK, DIRECT_READ_MAX_CHARS, HYBRID_CAND_K, RERANK_CANDIDATES } from './constants';
import { deriveLexicalQuery } from './lexicalQuery';
import { rrfMerge } from './rrf';
import type { RetrievalCandidate, RetrievalHit, RetrievalPorts } from './ports';

export interface SearchOpts {
  rerank?: boolean;
  chapterChunkIds?: string[];
}

/**
 * 单书检索：短文档直读分流 + 向量/BM25 混合召回（RRF）+ 可选精排。
 * 无 query / 检索链路任一环节失败（无凭证、网络错、书未向量化）时返回空数组，
 * 由核心内部 try/catch 兜底——与产品侧「优雅降级」的既有语义一致。
 */
export async function searchSimilarChunksCore(
  ports: RetrievalPorts,
  bookId: string,
  queryText: string,
  topK: number,
  opts?: SearchOpts,
): Promise<RetrievalHit[]> {
  const text = queryText.trim();
  if (!text) return [];

  // 短文档直读分流：先于 embedQuery——是确定性通路，无需向量化/检索。
  const indexedChars = await ports.getBookIndexedChars(bookId);
  if (indexedChars !== null && indexedChars > 0 && indexedChars < DIRECT_READ_MAX_CHARS) {
    const rows = await ports.loadAllChunksOfBook(bookId, opts?.chapterChunkIds);
    return rows.map((chunk) => ({ chunk, score: 1, directRead: true }));
  }

  try {
    const [queryEmbedding, bookLanguage] = await Promise.all([
      ports.embedQuery(text),
      ports.getBookLanguage(bookId),
    ]);

    // P1-2：BM25 只吃派生后的 lexical query（英文书过滤功能词），不是自然 query 原文；
    // embedding 继续用 text（自然语义 query），不受影响。派生为 null 时跳过 BM25，只走向量。
    const { lexicalQuery, rulesApplied } = deriveLexicalQuery(text, bookLanguage);

    // 向量路候选数不与 BM25 共用同一常数——精排时保持 RERANK_CANDIDATES（30），
    // 非精排时至少覆盖 topK，避免 topK 较大时候选反而不够用。
    const vectorCandK = opts?.rerank ? RERANK_CANDIDATES : Math.max(HYBRID_CAND_K, topK);
    const [vectorRaw, ftsRaw] = await Promise.all([
      ports.vectorSearch(bookId, queryEmbedding, vectorCandK, opts?.chapterChunkIds),
      lexicalQuery
        ? ports.ftsSearch(bookId, lexicalQuery, HYBRID_CAND_K, opts?.chapterChunkIds).catch((e) => {
            console.warn('[retrieval] BM25 检索失败，降级为纯向量结果:', e);
            return [] as RetrievalCandidate[];
          })
        : Promise.resolve([] as RetrievalCandidate[]),
    ]);

    const vectorScoreByChunk = new Map(vectorRaw.map((r) => [r.chunkId, r.score]));
    const fused = rrfMerge([vectorRaw, ftsRaw]);
    if (fused.length === 0) return [];

    // 融合后候选池上限：精排时多取候选，否则按融合序先取 2 倍 topK 兜底
    const poolLimit = opts?.rerank ? RERANK_CANDIDATES : topK * 2;
    const pool = fused.slice(0, poolLimit);

    const chunkById = await ports.loadChunksByIds(pool.map((r) => r.chunkId));
    const hits: RetrievalHit[] = [];
    pool.forEach(({ chunkId, rrfScore }, fusedRank) => {
      const chunk = chunkById.get(chunkId);
      if (!chunk) return;
      const vectorScore = vectorScoreByChunk.get(chunkId);
      const isBm25Only = vectorScore === undefined;
      hits.push({
        chunk,
        // BM25-only 命中不冒充 cosine（量纲差 ~30 倍），统一置 0；ftsRank 单独保留 RRF 分。
        score: isBm25Only ? 0 : (vectorScore as number),
        ftsRank: isBm25Only ? rrfScore : undefined,
        fusedRank,
        lexicalQuery: lexicalQuery ?? undefined,
        lexicalRulesApplied: rulesApplied,
        ...(lexicalQuery === null ? { lexicalFallback: 'vector_only' as const } : {}),
      });
    });

    if (opts?.rerank && hits.length > 0) {
      try {
        // 精排输入必须是 contextText + '\n' + text——评测此前漂掉的一处，务必固化在此。
        const texts = hits.map((h) => (h.chunk.contextText ? `${h.chunk.contextText}\n${h.chunk.text}` : h.chunk.text));
        const rerankScores = await ports.rerank(text, texts);

        if (rerankScores.length === hits.length && rerankScores.some((s) => s > 0)) {
          for (let i = 0; i < hits.length; i++) {
            hits[i].rerankScore = rerankScores[i];
          }
          hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
          return hits.slice(0, topK);
        }
      } catch (e) {
        console.warn('[retrieval] 精排失败，降级回纯 cosine:', e);
      }
      // 精排失败/返回长度不匹配：退回融合序
    }

    return hits.slice(0, topK);
  } catch (e) {
    console.warn('[retrieval] 检索失败，降级为无检索（embedding 是否配置？）:', e);
    return [];
  }
}

/** 单本长书的向量+BM25 候选（跨书场景内部使用），book 级失败隔离——不拖累其他书。 */
async function searchOneBookCandidates(
  ports: RetrievalPorts,
  bookId: string,
  queryEmbedding: number[],
  queryText: string,
  bookLanguage: string | null,
  perBookPoolK: number,
  ftsCandKPerBook: number,
): Promise<
  {
    chunkId: string;
    score: number;
    ftsRank?: number;
    fusedRank: number;
    lexicalQuery?: string;
    lexicalRulesApplied?: string[];
    lexicalFallback?: 'vector_only';
  }[]
> {
  // P1-2：按本书语言派生 lexical query——不同书不同语言各自处理，不能用一本书的规则覆盖整批。
  const { lexicalQuery, rulesApplied } = deriveLexicalQuery(queryText, bookLanguage);
  try {
    const [vectorRaw, ftsRaw] = await Promise.all([
      ports.vectorSearch(bookId, queryEmbedding, perBookPoolK),
      lexicalQuery
        ? ports.ftsSearch(bookId, lexicalQuery, ftsCandKPerBook).catch((e) => {
            console.warn(`[retrieval] 跨书 BM25 检索失败（book=${bookId}）：`, e);
            return [] as RetrievalCandidate[];
          })
        : Promise.resolve([] as RetrievalCandidate[]),
    ]);
    const vectorScoreByChunk = new Map(vectorRaw.map((r) => [r.chunkId, r.score]));
    const fused = rrfMerge([vectorRaw, ftsRaw]);
    // 融合结果按「每本书分配的候选池大小」截断；fusedRank = 本书 RRF 融合列表内名次。
    return fused.slice(0, perBookPoolK).map(({ chunkId, rrfScore }, fusedRank) => {
      const vectorScore = vectorScoreByChunk.get(chunkId);
      const isBm25Only = vectorScore === undefined;
      return {
        chunkId,
        score: isBm25Only ? 0 : (vectorScore as number),
        ftsRank: isBm25Only ? rrfScore : undefined,
        fusedRank,
        lexicalQuery: lexicalQuery ?? undefined,
        lexicalRulesApplied: rulesApplied,
        ...(lexicalQuery === null ? { lexicalFallback: 'vector_only' as const } : {}),
      };
    });
  } catch (e) {
    console.warn(`[retrieval] 跨书检索单本失败（book=${bookId}）：`, e);
    return [];
  }
}

/**
 * 跨书检索：query 只向量化【一次】，对多本长书并行召回，短书全量直读。
 * 无独立跨书 Rust/SQL 命令——对每本书逐一调用 vectorSearch/ftsSearch，共享同一个
 * queryEmbedding；任一失败静默降级（不抛错），单本失败不拖累其他书。
 */
export async function searchAcrossBooksCore(
  ports: RetrievalPorts,
  bookIds: string[],
  queryText: string,
  kPerBook: number,
  opts?: { rerank?: boolean },
): Promise<RetrievalHit[]> {
  const text = queryText.trim();
  if (!text || bookIds.length === 0) return [];

  // 先分流出短书（全量直读，跳过检索），其余书照常混合召回。
  const charsByBook = await Promise.all(
    bookIds.map(async (id) => [id, await ports.getBookIndexedChars(id)] as const),
  );
  const shortBookIds = new Set(
    charsByBook.filter(([, chars]) => chars !== null && chars > 0 && chars < DIRECT_READ_MAX_CHARS).map(([id]) => id),
  );
  const longBookIds = bookIds.filter((id) => !shortBookIds.has(id));

  const directHits: RetrievalHit[] = (
    await Promise.all(
      Array.from(shortBookIds).map(async (id) => {
        const rows = await ports.loadAllChunksOfBook(id);
        return rows.map((chunk) => ({ chunk, score: 1, directRead: true }));
      }),
    )
  ).flat();

  if (longBookIds.length === 0) {
    return directHits; // 全部是短书，无需 embedQuery
  }

  try {
    const queryEmbedding = await ports.embedQuery(text); // 只向量化一次

    // 精排时每本书取更多候选（也是"每本书分配的候选池大小"，融合后按此截断）；
    // BM25 候选数与向量路解耦，不必共用同一常数（同单书路径 HYBRID_CAND_K 口径）。
    const perBookPoolK = opts?.rerank ? CROSS_RERANK_K_PER_BOOK : kPerBook;
    const ftsCandKPerBook = HYBRID_CAND_K;

    // P1-2：逐书取语言（同次检索内每本书只查一次——去重后再查，longBookIds 若含重复
    // bookId 不重复打 SQL），供 searchOneBookCandidates 按书派生 lexical query——不同书
    // 不同语言各自处理，不能用一本书的规则覆盖整批。
    const languageByBook = new Map(
      await Promise.all(
        Array.from(new Set(longBookIds)).map(async (id) => [id, await ports.getBookLanguage(id)] as const),
      ),
    );

    const perBook = await Promise.all(
      longBookIds.map((bookId) =>
        searchOneBookCandidates(
          ports,
          bookId,
          queryEmbedding,
          text,
          languageByBook.get(bookId) ?? null,
          perBookPoolK,
          ftsCandKPerBook,
        ),
      ),
    );

    const flat = perBook.flat();
    if (flat.length === 0) return directHits;

    // 向量 cosine 与 BM25 RRF 分量纲不同，不能混用 score 真实排序/截断——
    // 改用 fusedRank（本书内 RRF 名次）升序，同名次按 score 降序兜底。
    flat.sort((a, b) => a.fusedRank - b.fusedRank || b.score - a.score);

    // 精排时合并候选池截到 ≤50；非精排按 kPerBook×书数截断。
    const poolLimit = opts?.rerank ? 50 : kPerBook * longBookIds.length;
    const pool = flat.slice(0, poolLimit);

    const chunkById = await ports.loadChunksByIds(pool.map((r) => r.chunkId));
    const hits: RetrievalHit[] = [];
    for (const { chunkId, score, ftsRank, fusedRank, lexicalQuery, lexicalRulesApplied, lexicalFallback } of pool) {
      const chunk = chunkById.get(chunkId);
      if (chunk) {
        hits.push({ chunk, score, ftsRank, fusedRank, lexicalQuery, lexicalRulesApplied, lexicalFallback });
      }
    }

    if (opts?.rerank && hits.length > 0) {
      try {
        const texts = hits.map((h) => (h.chunk.contextText ? `${h.chunk.contextText}\n${h.chunk.text}` : h.chunk.text));
        const rerankScores = await ports.rerank(text, texts);

        if (rerankScores.length === hits.length && rerankScores.some((s) => s > 0)) {
          for (let i = 0; i < hits.length; i++) {
            hits[i].rerankScore = rerankScores[i];
          }
          hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
          return [...hits, ...directHits];
        }
      } catch (e) {
        console.warn('[retrieval] 跨书精排失败，降级回纯 cosine:', e);
      }
      // 精排失败/降级：直接返回 cosine 排序的结果（已在上面排序）
    }

    return [...hits, ...directHits];
  } catch (e) {
    console.warn('[retrieval] 跨书检索失败，降级为无检索：', e);
    return directHits;
  }
}
