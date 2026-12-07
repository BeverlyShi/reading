/**
 * retrieval/constants.ts — 检索核心的共享常量（BEV-378 A1）。
 *
 * 从 semanticSearchService.ts 抽出，供产品（桌面 app 适配器）与评测（Node 适配器）共用，
 * 避免两边各自硬编码一份、随时间漂移。
 */

/** BEV-328：精排候选数（单书） */
export const RERANK_CANDIDATES = 30;

/** BEV-328：跨书每本候选数 */
export const CROSS_RERANK_K_PER_BOOK = 8;

/** BEV-377 第二步：短文档直读的字数阈值——索引字数低于此值时跳过检索，全文直读 */
export const DIRECT_READ_MAX_CHARS = 6000;

/**
 * 跨书检索时，最多几本书之内还允许短文档直读。
 *
 * 直读的前提是「这篇小到可以整篇看」，一次搜十来本时这个前提不成立：直读结果不参与精排、
 * 不受候选池上限约束，而上层对每条结果都登记一份证据——书架上攒了几篇导入的网页文章之后，
 * 一次不带 bookId 的检索会把它们的全文一起灌进上下文，每轮都灌一遍。
 * 超过这个扇出宽度就让短书退回正常召回，按相关度和别的书一起竞争。
 *
 * 取 3 是拍的：够覆盖「读某篇文章时追问」「比较两三篇」这类真正需要看全文的场景，
 * 又挡得住全书架扫。待评测校准。
 */
export const DIRECT_READ_MAX_FANOUT_BOOKS = 3;

/** BEV-377 第二步：混合召回时向量/BM25 每路候选数（融合前，与 topK/是否精排无关） */
export const HYBRID_CAND_K = 20;

/** BEV-377 第二步：RRF 融合平滑常数（越大，排名靠后的差异越被抹平） */
export const RRF_K = 60;

/**
 * 硅基流动官方 API 根地址。前端（embeddingService / rerankService）与无头侧
 * （node/http.ts）共用这一份——历史上它是构建期环境变量 VITE_EMBEDDING_PROXY_URL
 * 注入的「自建代理地址」，代理早已下线、值一直是官方直连，BYOK 后干脆收成常量。
 */
export const SILICONFLOW_BASE_URL = 'https://api.siliconflow.cn';

/**
 * 硅基流动 API 实际接受的 embedding 模型名（请求体用）。
 * 产品与评测各硬编码一份是既有的漂移源（BEV-378 A1），统一收口到此处。
 */
export const EMBEDDING_API_MODEL = 'BAAI/bge-m3';

/**
 * 精排模型名（/v1/rerank 请求体用）。
 */
export const RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';
