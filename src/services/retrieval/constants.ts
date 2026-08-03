/**
 * retrieval/constants.ts — 检索核心的共享常量（BEV-378 A1）。
 *
 * 从 semanticSearchService.ts 抽出，供产品（Tauri 适配器）与评测（Node 适配器）共用，
 * 避免两边各自硬编码一份、随时间漂移。
 */

/** BEV-328：精排候选数（单书） */
export const RERANK_CANDIDATES = 30;

/** BEV-328：跨书每本候选数 */
export const CROSS_RERANK_K_PER_BOOK = 8;

/** BEV-377 第二步：短文档直读的字数阈值——索引字数低于此值时跳过检索，全文直读 */
export const DIRECT_READ_MAX_CHARS = 6000;

/** BEV-377 第二步：混合召回时向量/BM25 每路候选数（融合前，与 topK/是否精排无关） */
export const HYBRID_CAND_K = 20;

/** BEV-377 第二步：RRF 融合平滑常数（越大，排名靠后的差异越被抹平） */
export const RRF_K = 60;

/**
 * 硅基流动 API 实际接受的 embedding 模型名（请求体用）。
 * 产品与评测各硬编码一份是既有的漂移源（BEV-378 A1），统一收口到此处。
 */
export const EMBEDDING_API_MODEL = 'BAAI/bge-m3';

/**
 * 精排模型名（/v1/rerank 请求体用）。
 */
export const RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';
