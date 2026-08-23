/**
 * retrieval/pipeline.ts — 检索编排核心（BEV-378 A1，从 semanticSearchService.ts 抽出）。
 *
 * 只编排「短文档直读分流 → 向量/BM25 混合召回 → RRF 融合 → 精排」，全部 IO 经
 * RetrievalPorts 注入。零 SQL、零 Tauri、零 DOM——产品（Tauri 适配器）与评测
 * （Node 适配器）各自实现 RetrievalPorts 后共用这份逻辑。
 */

import {
  CROSS_RERANK_K_PER_BOOK,
  DIRECT_READ_MAX_CHARS,
  DIRECT_READ_MAX_FANOUT_BOOKS,
  HYBRID_CAND_K,
  RERANK_CANDIDATES,
} from './constants.js';
import { deriveLexicalQuery } from './lexicalQuery.js';
import { rrfMerge } from './rrf.js';
import type {
  MatchedBySource,
  RetrievalCandidate,
  RetrievalHit,
  RetrievalPipelineTrace,
  RetrievalPoolTraceHit,
  RetrievalPorts,
} from './ports.js';

export interface SearchOpts {
  rerank?: boolean;
  chapterChunkIds?: string[];
  /**
   * P1-3b：每次检索管线执行（成功/降级/异常/空结果均触发一次）后回调，供 trace sink 记录
   * kind='retrieval_pipeline' 事件——紧凑候选谱系 + 降级信号。可选，测试/评测场景可不传。
   */
  onPipelineTrace?: (trace: RetrievalPipelineTrace) => void;
}

/** P1-3b：retrieval_pipeline trace 候选池上限（体积控制），见方案「体积与隐私控制」。 */
const POOL_TRACE_LIMIT = 20;

function matchedByOf(vectorRank: number | undefined, bm25Rank: number | undefined): MatchedBySource[] {
  const matched: MatchedBySource[] = [];
  if (vectorRank !== undefined) matched.push('vector');
  if (bm25Rank !== undefined) matched.push('bm25');
  return matched;
}

/** 单书候选池条目：pool.forEach 组装 hits 时的公共形状（single-book / searchOneBookCandidates 共用）。 */
interface PoolCandidate {
  chunkId: string;
  score: number;
  vectorRank?: number;
  bm25Rank?: number;
  bm25Score?: number;
  rrfScore: number;
  fusedRank: number;
  matchedBy: MatchedBySource[];
  lexicalQuery?: string;
  lexicalRulesApplied?: string[];
  lexicalFallback?: 'vector_only';
}

/** RetrievalHit → 紧凑候选谱系条目，供 retrieval_pipeline trace 用；rerankRank 由调用方另算。 */
function toPoolTraceHit(hit: RetrievalHit, rerankRank?: number): RetrievalPoolTraceHit {
  const matchedBy = hit.matchedBy ?? [];
  return {
    chunkId: hit.chunk.id,
    bookId: hit.chunk.bookId,
    vectorRank: hit.vectorRank,
    bm25Rank: hit.bm25Rank,
    bm25Score: hit.bm25Score,
    vectorScore: matchedBy.includes('vector') ? hit.score : undefined,
    rrfScore: hit.rrfScore,
    fusedRank: hit.fusedRank,
    rerankScore: hit.rerankScore,
    rerankRank,
    matchedBy,
  };
}

/**
 * P1-3b：从（已在 fusedRank 序上的）hits 数组 + 可选 rerank 原始分数数组构造 pool trace。
 * 不依赖/不触碰调用方后续的 sort/slice——rerankScores 与 hits 逐一对应时才计算 rerankRank，
 * 借一份按分排序的副本算名次，不改动传入的 hits 顺序。
 */
function buildPoolTrace(hits: RetrievalHit[], rerankScores?: number[]): RetrievalPoolTraceHit[] {
  let rerankRankByHit: Map<RetrievalHit, number> | null = null;
  if (rerankScores && rerankScores.length === hits.length) {
    rerankRankByHit = new Map();
    hits
      .map((h, i) => ({ h, score: rerankScores[i] }))
      .sort((a, b) => b.score - a.score)
      .forEach(({ h }, rank) => rerankRankByHit!.set(h, rank));
  }
  return hits.slice(0, POOL_TRACE_LIMIT).map((h) => toPoolTraceHit(h, rerankRankByHit?.get(h)));
}

function emitPipelineTrace(opts: SearchOpts | undefined, trace: RetrievalPipelineTrace): void {
  opts?.onPipelineTrace?.(trace);
}

/** 降级兜底里留给 BM25 最优命中的末位席位数。 */
const BM25_SEATS = 1;

type DegradedFallbackMode = 'single' | 'cross';

/**
 * 精排不可用时的兜底排序。
 *
 * 改动前这里直接返回 RRF 融合序（`hits.slice(0, topK)`），与日志里那句「降级回纯 cosine」
 * 名实不符：`hits` 自始至终是按 fusedRank 组装的，从没按 cosine 排过。这不只是措辞问题——
 * 双路结构下 RRF 对单路高置信候选有系统性压制（`1/(k+rank+1)` 累加，k=60、每路取 20 时，
 * 任何双路命中恒排在任何单路命中之前，见 rrf.ts），所以精排一旦降级，向量第一名可能根本
 * 进不了前 topK。真实 trace 里出现过：标准答案所在 chunk 是向量第 1，融合序第 13，topK=6
 * 时整条丢失，而返回的 6 条恰好是精排判定第 14~23 名的那批。
 *
 * 兜底规则：向量优先，topK > 1 时给 BM25 最优命中留一席。BM25 最优项即使同时
 * 是 vector hit 也必须参与；去重后从向量序、BM25 序和融合序依次补齐。跨书模式
 * 不比较每本书内部的 vectorRank，而用全局可比的 cosine score。
 */
export function orderForDegradedFallback(
  hits: RetrievalHit[],
  topK: number,
  mode: DegradedFallbackMode = 'single',
): RetrievalHit[] {
  if (hits.length <= 1 || topK <= 0) return hits;
  const vectorSeats = topK > BM25_SEATS ? topK - BM25_SEATS : topK;
  const byVector = hits
    .filter((h) => h.vectorRank !== undefined)
    .sort((a, b) => mode === 'cross'
      ? b.score - a.score || (a.vectorRank as number) - (b.vectorRank as number)
      : (a.vectorRank as number) - (b.vectorRank as number));
  const byBm25 = hits
    .filter((h) => h.bm25Rank !== undefined)
    .sort((a, b) => mode === 'cross'
      ? (b.bm25Score ?? -Infinity) - (a.bm25Score ?? -Infinity)
        || (a.bm25Rank as number) - (b.bm25Rank as number)
      : (a.bm25Rank as number) - (b.bm25Rank as number));

  const picked: RetrievalHit[] = [];
  const taken = new Set<RetrievalHit>();
  const take = (h: RetrievalHit): void => {
    if (taken.has(h)) return;
    taken.add(h);
    picked.push(h);
  };
  byVector.slice(0, vectorSeats).forEach(take);
  if (topK > 1) byBm25.slice(0, BM25_SEATS).forEach(take);
  byVector.forEach(take);
  byBm25.forEach(take);
  // 两路候选都不足时再按融合序补齐；同一个循环顺带把剩余候选接在后面。
  hits.forEach(take);
  return picked;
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
    const hits: RetrievalHit[] = rows.map((chunk) => ({ chunk, score: 1, directRead: true, matchedBy: ['direct_read' as const] }));
    emitPipelineTrace(opts, {
      naturalQuery: text,
      lexicalQueries: [],
      directReadOnly: true,
      rerankRequested: false,
      rerankApplied: false,
      degraded: false,
      pool: hits.slice(0, POOL_TRACE_LIMIT).map((h) => toPoolTraceHit(h)),
      poolTotal: hits.length,
    });
    return hits;
  }

  let bm25Failed = false;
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
            bm25Failed = true;
            return [] as RetrievalCandidate[];
          })
        : Promise.resolve([] as RetrievalCandidate[]),
    ]);

    const vectorScoreByChunk = new Map(vectorRaw.map((r) => [r.chunkId, r.score]));
    const bm25ScoreByChunk = new Map(ftsRaw.map((r) => [r.chunkId, r.score]));
    const fused = rrfMerge([vectorRaw, ftsRaw]);
    const lexicalQueries: RetrievalPipelineTrace['lexicalQueries'] = [
      { bookId, lexicalQuery: lexicalQuery ?? undefined, rulesApplied, lexicalFallback: lexicalQuery === null ? 'vector_only' : undefined },
    ];
    if (fused.length === 0) {
      emitPipelineTrace(opts, {
        naturalQuery: text,
        lexicalQueries,
        directReadOnly: false,
        rerankRequested: !!opts?.rerank,
        rerankApplied: false,
        degraded: bm25Failed,
        degradedReason: bm25Failed ? 'bm25_failed' : undefined,
        pool: [],
        poolTotal: 0,
      });
      return [];
    }

    // 融合后候选池上限：精排时多取候选，否则按融合序先取 2 倍 topK 兜底
    const poolLimit = opts?.rerank ? RERANK_CANDIDATES : topK * 2;
    const pool = fused.slice(0, poolLimit);

    const chunkById = await ports.loadChunksByIds(pool.map((r) => r.chunkId));
    const hits: RetrievalHit[] = [];
    pool.forEach(({ chunkId, rrfScore, ranks }, fusedRank) => {
      const chunk = chunkById.get(chunkId);
      if (!chunk) return;
      const [vectorRank, bm25Rank] = ranks;
      const vectorScore = vectorScoreByChunk.get(chunkId);
      const isBm25Only = vectorScore === undefined;
      hits.push({
        chunk,
        // BM25-only 命中不冒充 cosine（量纲差 ~30 倍），统一置 0。
        score: isBm25Only ? 0 : (vectorScore as number),
        vectorRank,
        bm25Rank,
        bm25Score: bm25ScoreByChunk.get(chunkId),
        rrfScore,
        fusedRank,
        matchedBy: matchedByOf(vectorRank, bm25Rank),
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
          emitPipelineTrace(opts, {
            naturalQuery: text,
            lexicalQueries,
            directReadOnly: false,
            rerankRequested: true,
            rerankApplied: true,
            degraded: bm25Failed,
            degradedReason: bm25Failed ? 'bm25_failed' : undefined,
            pool: buildPoolTrace(hits, rerankScores),
            poolTotal: fused.length,
          });
          for (let i = 0; i < hits.length; i++) {
            hits[i].rerankScore = rerankScores[i];
          }
          hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
          return hits.slice(0, topK);
        }
        // 精排返回但长度不匹配/全零分：视为降级，走下方统一的降级 trace + 向量优先兜底。
        emitPipelineTrace(opts, {
          naturalQuery: text,
          lexicalQueries,
          directReadOnly: false,
          rerankRequested: true,
          rerankApplied: false,
          degraded: true,
          degradedReason: 'rerank_degraded',
          pool: buildPoolTrace(hits),
          poolTotal: fused.length,
        });
        return orderForDegradedFallback(hits, topK).slice(0, topK);
      } catch (e) {
        console.warn('[retrieval] 精排失败，降级回向量名次优先:', e);
        emitPipelineTrace(opts, {
          naturalQuery: text,
          lexicalQueries,
          directReadOnly: false,
          rerankRequested: true,
          rerankApplied: false,
          degraded: true,
          degradedReason: 'rerank_exception',
          pool: buildPoolTrace(hits),
          poolTotal: fused.length,
        });
        return orderForDegradedFallback(hits, topK).slice(0, topK);
      }
    }

    emitPipelineTrace(opts, {
      naturalQuery: text,
      lexicalQueries,
      directReadOnly: false,
      rerankRequested: !!opts?.rerank,
      rerankApplied: false,
      degraded: bm25Failed,
      degradedReason: bm25Failed ? 'bm25_failed' : undefined,
      pool: buildPoolTrace(hits),
      poolTotal: fused.length,
    });
    return hits.slice(0, topK);
  } catch (e) {
    console.warn('[retrieval] 检索失败，降级为无检索（embedding 是否配置？）:', e);
    emitPipelineTrace(opts, {
      naturalQuery: text,
      lexicalQueries: [],
      directReadOnly: false,
      rerankRequested: !!opts?.rerank,
      rerankApplied: false,
      degraded: true,
      degradedReason: `pipeline_exception: ${e instanceof Error ? e.message : String(e)}`,
      pool: [],
      poolTotal: 0,
    });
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
): Promise<{
  bookId: string;
  candidates: PoolCandidate[];
  lexicalQuery?: string;
  lexicalRulesApplied: string[];
  lexicalFallback?: 'vector_only';
  bm25Failed: boolean;
}> {
  // P1-2：按本书语言派生 lexical query——不同书不同语言各自处理，不能用一本书的规则覆盖整批。
  const { lexicalQuery, rulesApplied } = deriveLexicalQuery(queryText, bookLanguage);
  let bm25Failed = false;
  try {
    const [vectorRaw, ftsRaw] = await Promise.all([
      ports.vectorSearch(bookId, queryEmbedding, perBookPoolK),
      lexicalQuery
        ? ports.ftsSearch(bookId, lexicalQuery, ftsCandKPerBook).catch((e) => {
            console.warn(`[retrieval] 跨书 BM25 检索失败（book=${bookId}）：`, e);
            bm25Failed = true;
            return [] as RetrievalCandidate[];
          })
        : Promise.resolve([] as RetrievalCandidate[]),
    ]);
    const vectorScoreByChunk = new Map(vectorRaw.map((r) => [r.chunkId, r.score]));
    const bm25ScoreByChunk = new Map(ftsRaw.map((r) => [r.chunkId, r.score]));
    const fused = rrfMerge([vectorRaw, ftsRaw]);
    // 融合结果按「每本书分配的候选池大小」截断；fusedRank = 本书 RRF 融合列表内名次。
    const candidates = fused.slice(0, perBookPoolK).map(({ chunkId, rrfScore, ranks }, fusedRank) => {
      const [vectorRank, bm25Rank] = ranks;
      const vectorScore = vectorScoreByChunk.get(chunkId);
      const isBm25Only = vectorScore === undefined;
      return {
        chunkId,
        score: isBm25Only ? 0 : (vectorScore as number),
        vectorRank,
        bm25Rank,
        bm25Score: bm25ScoreByChunk.get(chunkId),
        rrfScore,
        fusedRank,
        matchedBy: matchedByOf(vectorRank, bm25Rank),
        lexicalQuery: lexicalQuery ?? undefined,
        lexicalRulesApplied: rulesApplied,
        ...(lexicalQuery === null ? { lexicalFallback: 'vector_only' as const } : {}),
      };
    });
    return {
      bookId,
      candidates,
      lexicalQuery: lexicalQuery ?? undefined,
      lexicalRulesApplied: rulesApplied,
      lexicalFallback: lexicalQuery === null ? 'vector_only' : undefined,
      bm25Failed,
    };
  } catch (e) {
    console.warn(`[retrieval] 跨书检索单本失败（book=${bookId}）：`, e);
    return { bookId, candidates: [], lexicalRulesApplied: [], bm25Failed };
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
  opts?: SearchOpts,
): Promise<RetrievalHit[]> {
  const text = queryText.trim();
  if (!text || bookIds.length === 0) return [];

  // 先分流出短书（全量直读，跳过检索），其余书照常混合召回。
  //
  // 但直读只在**扇出窄**时成立：它的前提是「这篇小到可以整篇看」，一次看十来篇的时候这个
  // 前提就没了——directHits 既不参与精排也不受候选池上限约束（见下方 `[...hits, ...directHits]`），
  // 而调用方对每一条结果都会登记一份证据。书架上攒了几篇导入的网页文章之后，一次不带
  // bookId 的检索会把那几篇的全文一次性灌进上下文，且每轮都灌一遍。
  // 扇出宽时把短书退回正常召回：它们本来就有索引，让它们和别的书一样按相关度竞争。
  const directReadAllowed = bookIds.length <= DIRECT_READ_MAX_FANOUT_BOOKS;
  const charsByBook = directReadAllowed
    ? await Promise.all(bookIds.map(async (id) => [id, await ports.getBookIndexedChars(id)] as const))
    : [];
  const shortBookIds = new Set(
    charsByBook.filter(([, chars]) => chars !== null && chars > 0 && chars < DIRECT_READ_MAX_CHARS).map(([id]) => id),
  );
  const longBookIds = bookIds.filter((id) => !shortBookIds.has(id));

  const directHits: RetrievalHit[] = (
    await Promise.all(
      Array.from(shortBookIds).map(async (id) => {
        const rows = await ports.loadAllChunksOfBook(id);
        return rows.map((chunk) => ({ chunk, score: 1, directRead: true, matchedBy: ['direct_read' as const] }));
      }),
    )
  ).flat();

  if (longBookIds.length === 0) {
    emitPipelineTrace(opts, {
      naturalQuery: text,
      lexicalQueries: [],
      directReadOnly: true,
      rerankRequested: false,
      rerankApplied: false,
      degraded: false,
      pool: directHits.slice(0, POOL_TRACE_LIMIT).map((h) => toPoolTraceHit(h)),
      poolTotal: directHits.length,
    });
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

    const lexicalQueries: RetrievalPipelineTrace['lexicalQueries'] = perBook.map((b) => ({
      bookId: b.bookId,
      lexicalQuery: b.lexicalQuery,
      rulesApplied: b.lexicalRulesApplied,
      lexicalFallback: b.lexicalFallback,
    }));
    const bm25Failed = perBook.some((b) => b.bm25Failed);

    const flat = perBook.flatMap((b) => b.candidates);
    if (flat.length === 0) {
      emitPipelineTrace(opts, {
        naturalQuery: text,
        lexicalQueries,
        directReadOnly: false,
        rerankRequested: !!opts?.rerank,
        rerankApplied: false,
        degraded: bm25Failed,
        degradedReason: bm25Failed ? 'bm25_failed' : undefined,
        pool: directHits.slice(0, POOL_TRACE_LIMIT).map((h) => toPoolTraceHit(h)),
        poolTotal: directHits.length,
      });
      return directHits;
    }

    // 向量 cosine 与 BM25 RRF 分量纲不同，不能混用 score 真实排序/截断——
    // 改用 fusedRank（本书内 RRF 名次）升序，同名次按 score 降序兜底。
    flat.sort((a, b) => a.fusedRank - b.fusedRank || b.score - a.score);

    // 精排时合并候选池截到 ≤50；非精排按 kPerBook×书数截断。
    const poolLimit = opts?.rerank ? 50 : kPerBook * longBookIds.length;
    const pool = flat.slice(0, poolLimit);

    const chunkById = await ports.loadChunksByIds(pool.map((r) => r.chunkId));
    const hits: RetrievalHit[] = [];
    for (const { chunkId, score, vectorRank, bm25Rank, bm25Score, rrfScore, fusedRank, matchedBy, lexicalQuery, lexicalRulesApplied, lexicalFallback } of pool) {
      const chunk = chunkById.get(chunkId);
      if (chunk) {
        hits.push({ chunk, score, vectorRank, bm25Rank, bm25Score, rrfScore, fusedRank, matchedBy, lexicalQuery, lexicalRulesApplied, lexicalFallback });
      }
    }

    if (opts?.rerank && hits.length > 0) {
      try {
        const texts = hits.map((h) => (h.chunk.contextText ? `${h.chunk.contextText}\n${h.chunk.text}` : h.chunk.text));
        const rerankScores = await ports.rerank(text, texts);

        if (rerankScores.length === hits.length && rerankScores.some((s) => s > 0)) {
          emitPipelineTrace(opts, {
            naturalQuery: text,
            lexicalQueries,
            directReadOnly: false,
            rerankRequested: true,
            rerankApplied: true,
            degraded: bm25Failed,
            degradedReason: bm25Failed ? 'bm25_failed' : undefined,
            pool: [...buildPoolTrace(hits, rerankScores), ...directHits.map((h) => toPoolTraceHit(h))].slice(0, POOL_TRACE_LIMIT),
            poolTotal: flat.length + directHits.length,
          });
          for (let i = 0; i < hits.length; i++) {
            hits[i].rerankScore = rerankScores[i];
          }
          hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
          return [...hits, ...directHits];
        }
        emitPipelineTrace(opts, {
          naturalQuery: text,
          lexicalQueries,
          directReadOnly: false,
          rerankRequested: true,
          rerankApplied: false,
          degraded: true,
          degradedReason: 'rerank_degraded',
          pool: [...buildPoolTrace(hits), ...directHits.map((h) => toPoolTraceHit(h))].slice(0, POOL_TRACE_LIMIT),
          poolTotal: flat.length + directHits.length,
        });
        return [...orderForDegradedFallback(hits, kPerBook, 'cross'), ...directHits];
      } catch (e) {
        console.warn('[retrieval] 跨书精排失败，降级回向量名次优先:', e);
        emitPipelineTrace(opts, {
          naturalQuery: text,
          lexicalQueries,
          directReadOnly: false,
          rerankRequested: true,
          rerankApplied: false,
          degraded: true,
          degradedReason: 'rerank_exception',
          pool: [...buildPoolTrace(hits), ...directHits.map((h) => toPoolTraceHit(h))].slice(0, POOL_TRACE_LIMIT),
          poolTotal: flat.length + directHits.length,
        });
        return [...orderForDegradedFallback(hits, kPerBook, 'cross'), ...directHits];
      }
    }

    emitPipelineTrace(opts, {
      naturalQuery: text,
      lexicalQueries,
      directReadOnly: false,
      rerankRequested: !!opts?.rerank,
      rerankApplied: false,
      degraded: bm25Failed,
      degradedReason: bm25Failed ? 'bm25_failed' : undefined,
      pool: [...buildPoolTrace(hits), ...directHits.map((h) => toPoolTraceHit(h))].slice(0, POOL_TRACE_LIMIT),
      poolTotal: flat.length + directHits.length,
    });
    return [...hits, ...directHits];
  } catch (e) {
    console.warn('[retrieval] 跨书检索失败，降级为无检索：', e);
    emitPipelineTrace(opts, {
      naturalQuery: text,
      lexicalQueries: [],
      directReadOnly: false,
      rerankRequested: !!opts?.rerank,
      rerankApplied: false,
      degraded: true,
      degradedReason: `pipeline_exception: ${e instanceof Error ? e.message : String(e)}`,
      pool: directHits.slice(0, POOL_TRACE_LIMIT).map((h) => toPoolTraceHit(h)),
      poolTotal: directHits.length,
    });
    return directHits;
  }
}
