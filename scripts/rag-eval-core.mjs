/**
 * rag-eval-core.mjs —— RAG 检索层评测核心（BEV-378 P2 前置基线工具）。
 *
 * 从 rag-eval.mjs 抽出的可复用核心：题集归一化（旧/新两版 schema）、schema 校验、
 * anchor 存在性判定（空白归一化子串匹配，与 App 检索判定一致）、检索链评测
 * （embed/rerank 以函数注入，纯逻辑部分可离线单测）、切片汇总。
 *
 * 两版题集 schema：
 * - legacy（rag-eval-golden.json）：questions[{id,type,q,answer,anchors:[string]}]，
 *   锚点默认视为 verified（该文件的锚点由 rag-eval.mjs 启动 assert 保证过存在性）。
 * - v2（rag-eval-busybrain.json）：含 dimensions/anchorPolicy/globalGrading，
 *   questions[{id,dimension,operation,trap?,q,expectedAnswer,anchors:[{text,status}],gradingFocus}]。
 *
 * anchor status 语义：
 * - verified    已在语料中确认存在（仅校验通过后可设）。
 * - tentative   推测短语，尚未确认。
 * - unvalidated 保存时语料不可达，未能校验。
 * 含任何非 verified 锚点（或无锚点）的题不计入基线（baselineEligible=false）。
 *
 * BEV-378 A1 P4：新增 runProductRetrievalEval——调用产品真实检索链路（RetrievalPorts +
 * src/services/retrieval/pipeline.ts）跑评测，与本文件的 runRetrievalEval（legacy 对照臂，
 * 暴力 cosine + 独立精排的平行重实现）并存、互不影响。本文件需经 `node --import tsx/esm`
 * 启动才能 import 下面这行 .ts（P0 已加 tsx 依赖）。
 */
import { searchAcrossBooksCore, searchSimilarChunksCore } from '../src/services/retrieval/pipeline.ts';
import { EMBEDDING_API_MODEL, RERANK_MODEL } from '../src/services/retrieval/constants.ts';

export const ANCHOR_STATUSES = ['verified', 'tentative', 'unvalidated'];

/** 与 App 检索判定同源：空白归一化后做子串匹配。 */
export const norm = (s) => String(s ?? '').replace(/\s+/g, '');

export function detectSchema(raw) {
  return Array.isArray(raw?.dimensions) ? 'v2' : 'legacy';
}

function normalizeAnchor(a) {
  if (typeof a === 'string') return { text: a, status: 'verified' };
  return { text: String(a?.text ?? ''), status: ANCHOR_STATUSES.includes(a?.status) ? a.status : 'unvalidated' };
}

/** 把任一 schema 归一化成统一视图（不落盘，仅供展示/运行）。 */
export function normalizeSet(raw) {
  const schema = detectSchema(raw);
  const questions = (raw.questions ?? []).map((q) => ({
    id: q.id,
    dimension: q.dimension ?? null,
    type: q.type ?? null,
    operation: q.operation ?? null,
    trap: q.trap ?? null,
    q: q.q,
    expectedAnswer: q.expectedAnswer ?? q.answer ?? '',
    gradingFocus: q.gradingFocus ?? '',
    anchors: (q.anchors ?? []).map(normalizeAnchor),
  }));
  return {
    schema,
    topic: raw.topic ?? '',
    book: raw.book ?? null,
    note: raw.note ?? '',
    dimensions: raw.dimensions ?? null,
    anchorPolicy: raw.anchorPolicy ?? null,
    globalGrading: raw.globalGrading ?? null,
    questions,
  };
}

/** 题目是否计入基线：至少一个锚点且全部 verified。 */
export function baselineEligible(q) {
  const anchors = (q.anchors ?? []).map(normalizeAnchor);
  return anchors.length > 0 && anchors.every((a) => a.status === 'verified');
}

/** v2 schema 校验（保存写回前双端把关）；不合法抛出带定位信息的 Error。 */
export function validateRagSetV2(raw) {
  if (typeof raw !== 'object' || raw === null) throw new Error('题集须为对象');
  if (typeof raw.topic !== 'string' || !raw.topic.trim()) throw new Error('缺少非空字符串字段 topic');
  if (!Array.isArray(raw.dimensions) || raw.dimensions.length === 0) throw new Error('dimensions 须为非空数组');
  const dimKeys = new Set();
  raw.dimensions.forEach((d, i) => {
    const at = `dimensions 第 ${i + 1} 项`;
    if (typeof d !== 'object' || d === null) throw new Error(`${at}不是对象`);
    for (const key of ['key', 'name', 'grading']) {
      if (typeof d[key] !== 'string' || !d[key].trim()) throw new Error(`${at}缺少字符串字段 ${key}`);
    }
    if (dimKeys.has(d.key)) throw new Error(`维度 key 重复：${d.key}`);
    dimKeys.add(d.key);
    // BEV-378 B1/B2：可选字段，声明该维度归属检索层（recall）/端到端层（e2e），
    // 缺省视为仅 recall（向后兼容旧题集）。数组而非单值——一个维度可以同时归属两层
    // （如 D3/D4/D5：既算 recall 也留作 e2e 覆盖度参考）。
    if (d.metricLayer !== undefined) {
      const allowed = ['recall', 'e2e'];
      if (!Array.isArray(d.metricLayer) || d.metricLayer.length === 0 || d.metricLayer.some((l) => !allowed.includes(l))) {
        throw new Error(`${at} metricLayer 须为非空数组，元素限 ${allowed.join('/')}`);
      }
    }
  });
  if (!Array.isArray(raw.questions) || raw.questions.length === 0) throw new Error('questions 须为非空数组');
  const ids = new Set();
  raw.questions.forEach((q, i) => {
    const at = `第 ${i + 1} 题`;
    if (typeof q !== 'object' || q === null) throw new Error(`${at}不是对象`);
    for (const key of ['id', 'q']) {
      if (typeof q[key] !== 'string' || !q[key].trim()) throw new Error(`${at}缺少非空字符串字段 ${key}`);
    }
    if (ids.has(q.id)) throw new Error(`存在重复题号 id：${q.id}`);
    ids.add(q.id);
    if (!dimKeys.has(q.dimension)) throw new Error(`${at} dimension「${q.dimension}」不在 dimensions 定义中`);
    if (typeof q.operation !== 'string' || !q.operation.trim()) throw new Error(`${at}缺少非空字符串字段 operation`);
    if (q.trap !== undefined && (typeof q.trap !== 'string' || !q.trap.trim())) throw new Error(`${at} trap 须为非空字符串或省略`);
    for (const key of ['expectedAnswer', 'gradingFocus']) {
      if (typeof q[key] !== 'string') throw new Error(`${at}缺少字符串字段 ${key}`);
    }
    if (!Array.isArray(q.anchors)) throw new Error(`${at} anchors 须为数组`);
    q.anchors.forEach((a, j) => {
      const aat = `${at}第 ${j + 1} 个 anchor`;
      if (typeof a !== 'object' || a === null) throw new Error(`${aat}须为对象 { text, status }`);
      if (typeof a.text !== 'string' || !a.text.trim()) throw new Error(`${aat}缺少非空字符串 text`);
      if (!ANCHOR_STATUSES.includes(a.status)) throw new Error(`${aat} status 非法（须为 ${ANCHOR_STATUSES.join('/')}）`);
    });
  });
}

/** anchor 是否存在于语料（normTexts 为已空白归一化的 chunk 文本数组）。 */
export function anchorInCorpus(normTexts, anchorText) {
  const n = norm(anchorText);
  return n.length > 0 && normTexts.some((t) => t.includes(n));
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * 加载语料：与 App 检索候选池同源（topic 下全部 chunk + embedding）。
 * node:sqlite 动态引入——不可用/库文件缺失时抛错，由调用方降级。
 */
export async function loadCorpus(dbPath, topicName) {
  // 模块名走变量 + @vite-ignore：让 vitest（vite transform）不去静态打包该内置模块
  //（jsdom 环境下 "Cannot bundle built-in module"），仅运行时按需加载。
  const sqliteSpecifier = 'node:sqlite';
  const { DatabaseSync } = await import(/* @vite-ignore */ sqliteSpecifier);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const topic = db.prepare('SELECT id, name FROM topics WHERE name = ?').get(topicName);
    if (!topic) throw new Error(`找不到主题：${topicName}`);
    const chunks = db
      .prepare(
        `SELECT pc.id, pc.text, b.title AS book, ce.embedding
         FROM paragraph_chunks pc
         JOIN books b ON b.id = pc.book_id
         JOIN chunk_embeddings ce ON ce.chunk_id = pc.id
         WHERE b.topic_id = ?`,
      )
      .all(topic.id)
      .map((row) => ({
        id: row.id,
        text: row.text,
        normText: norm(row.text),
        book: row.book,
        vec: new Float32Array(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength / 4),
      }));
    return { topic: topic.name, chunks };
  } finally {
    db.close();
  }
}

/**
 * 语料指纹（BEV-378 A3 方案 4）：跑批结果落盘时记录被测主题语料的 embedding 模型标记、
 * embedding/chunk 条数、最大写入时间。语料被重写（如 2026-07-31 全量重写 339 条 embedding）
 * 时指纹随之变化，让「跨语料版本比较基线」这类错误显式暴露，而不是被误读为噪声。
 * chunk_embeddings 只有 created_at（无 updated_at），全量重写走删旧插新，created_at 即写入时间。
 */
export async function loadCorpusFingerprint(dbPath, topicName) {
  const sqliteSpecifier = 'node:sqlite';
  const { DatabaseSync } = await import(/* @vite-ignore */ sqliteSpecifier);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const topic = db.prepare('SELECT id FROM topics WHERE name = ?').get(topicName);
    if (!topic) throw new Error(`找不到主题：${topicName}`);
    const models = db
      .prepare(
        `SELECT DISTINCT ce.model AS model FROM chunk_embeddings ce
         JOIN books b ON b.id = ce.book_id WHERE b.topic_id = ? ORDER BY ce.model`,
      )
      .all(topic.id)
      .map((r) => r.model);
    const emb = db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(ce.created_at) AS maxCreatedAt FROM chunk_embeddings ce
         JOIN books b ON b.id = ce.book_id WHERE b.topic_id = ?`,
      )
      .get(topic.id);
    const chunk = db
      .prepare(
        `SELECT COUNT(*) AS n FROM paragraph_chunks pc
         JOIN books b ON b.id = pc.book_id WHERE b.topic_id = ?`,
      )
      .get(topic.id);
    return {
      embeddingModels: models,
      embeddingCount: Number(emb.n),
      chunkCount: Number(chunk.n),
      maxWriteTime: emb.maxCreatedAt == null ? null : new Date(Number(emb.maxCreatedAt)).toISOString(),
    };
  } finally {
    db.close();
  }
}

/** 逐题逐锚点的存在性校验报告（纯逻辑，语料由调用方提供）。 */
export function checkAnchors(questions, normTexts) {
  return questions.map((q) => ({
    id: q.id,
    anchors: (q.anchors ?? []).map(normalizeAnchor).map((a) => ({
      text: a.text,
      status: a.status,
      exists: anchorInCorpus(normTexts, a.text),
    })),
  }));
}

/**
 * 运行检索链评测。embedQueries(texts)=>vec[]、rerank(query,docs)=>[{index,score}]
 * 由调用方注入（真实实现走 embedding 代理；测试注入假实现）。
 * config：candidateN（cosine 初排候选数，默认 20）、rerank（默认 true）。
 * 只跑带锚点的题（无锚点题对 recall 无意义，如无答案陷阱题）。
 */
export async function runRetrievalEval({ set, chunks, embedQueries, rerank, config = {}, onProgress }) {
  const candidateN = Number(config.candidateN) > 0 ? Number(config.candidateN) : 20;
  const useRerank = config.rerank !== false;
  const questions = set.questions.filter((q) => (q.anchors ?? []).length > 0);
  const vecs = await embedQueries(questions.map((q) => q.q));
  const results = [];
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const ranked = chunks
      .map((c) => ({ ...c, cos: cosine(vecs[i], c.vec) }))
      .sort((a, b) => b.cos - a.cos);
    const candidates = ranked.slice(0, candidateN);
    let reranked = candidates;
    let rerankUsed = false;
    let rerankError = null;
    if (useRerank && rerank) {
      try {
        const rr = await rerank(q.q, candidates.map((c) => c.text));
        reranked = rr
          .slice()
          .sort((a, b) => b.score - a.score)
          .map((r) => ({ ...candidates[r.index], rerankScore: r.score }));
        rerankUsed = true;
      } catch (e) {
        rerankError = e instanceof Error ? e.message : String(e);
      }
    }
    const rankOf = (list, anchor) => {
      const n = norm(anchor);
      const idx = list.findIndex((c) => c.normText.includes(n));
      return idx === -1 ? null : idx + 1;
    };
    results.push({
      id: q.id,
      dimension: q.dimension ?? null,
      type: q.type ?? null,
      operation: q.operation ?? null,
      trap: q.trap ?? null,
      q: q.q,
      baseline: baselineEligible(q),
      rerankUsed,
      ...(rerankError ? { rerankError } : {}),
      top1: reranked[0]
        ? { book: reranked[0].book, chunkId: reranked[0].id, rerankScore: reranked[0].rerankScore ?? null }
        : null,
      perAnchor: (q.anchors ?? []).map(normalizeAnchor).map((a) => ({
        anchor: a.text,
        status: a.status,
        cosRank: rankOf(ranked, a.text),
        finalRank: rankOf(reranked, a.text),
      })),
    });
    onProgress?.(i + 1, questions.length);
  }
  return results;
}

/**
 * BEV-378 A1 P4：调用产品真实检索链路跑评测（短文档直读分流 → 向量/BM25 混合召回 →
 * RRF 融合 → 精排，见 src/services/retrieval/pipeline.ts）——与 runRetrievalEval（legacy
 * 对照臂）平行存在，输出沿用同一套 result 形状（computeSlices 不用改），额外带：
 *
 * - perAnchor.vecRank / perAnchor.ftsRank：该锚点所在 chunk 在「纯向量」/「纯 BM25」
 *   原始候选列表里的名次（1 起），供归因是哪一路带来的变化（仅单书路径提供，跨书路径
 *   诊断从简，见下）。
 * - perAnchor.cosRank：语义调整为「精排前的 RRF 融合序」（产品链路没有独立的纯 cosine
 *   排序阶段，legacy 臂的 cosRank 是纯 cosine；两者不能直接对比数值，只能看排名变化）。
 * - directRead / ftsZeroRecall：诊断字段，短文档直读分流或 FTS 零召回时必须显式可见，
 *   否则召回数字失去意义（BEV-378 A1 纪律）。
 *
 * 书粒度：bookIds 长度为 1 走单书路径（searchSimilarChunksCore），否则走跨书路径
 * （searchAcrossBooksCore）；跨书路径本阶段不逐本书探测 vecRank/ftsRank/FTS 零召回
 * （诊断从简，recall 指标本身不受影响）。
 *
 * @param set        normalizeSet 归一化后的题集
 * @param bookIds    本主题下的书 id 列表（由调用方枚举，本函数不做主题→书查询）
 * @param ports      RetrievalPorts 实现（见 scripts/rag-eval-node-ports.mjs）
 * @param config     candidateN（默认 30，对齐 RERANK_CANDIDATES）、rerank（默认 true）
 * @param bookTitles 可选 bookId→书名 映射，只用于展示 top1.book，不参与任何指标计算
 */
export async function runProductRetrievalEval({ set, bookIds, ports, config = {}, bookTitles, onProgress }) {
  const candidateN = Number(config.candidateN) > 0 ? Number(config.candidateN) : 30;
  const useRerank = config.rerank !== false;
  const questions = set.questions.filter((q) => (q.anchors ?? []).length > 0);
  const isSingleBook = bookIds.length === 1;
  const results = [];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];

    // TODO(P1-3b)：RetrievalHit 现已直带 vectorRank/bm25Rank/bm25Score/rrfScore/matchedBy
    // （见 src/services/retrieval/ports.ts），下面这段「重跑 vectorSearch/ftsSearch 反推
    // vecRank/ftsRank」的探针理论上可以直接读 hits[i].vectorRank/bm25Rank 省掉，但涉及本文件
    // 输出形状（perAnchor.vecRank/ftsRank 语义是不是=候选池按 anchor 命中原地重推）改动面较大，
    // 这里先不动，只留 TODO——功能未受影响（ftsRank 迁移不影响本文件字段命名/计算方式）。
    //
    // 直读分流先于向量化（与 pipeline 内部判据一致，不能在这里抢先 embedQuery——短文档
    // 走直读时产品链路本就不打 embedding 代理，评测提前调用会打破这条不变式）。
    // 用一个懒缓存包一层 embedQuery：pipeline 内部第一次真调后缓存下来，下面的诊断
    // 探针复用同一个结果，全程只打一次代理。
    let cachedEmbedding = null;
    const cachingPorts = {
      ...ports,
      async embedQuery(text) {
        if (cachedEmbedding) return cachedEmbedding;
        cachedEmbedding = await ports.embedQuery(text);
        return cachedEmbedding;
      },
    };

    let hits;
    let directRead = false;
    let ftsZeroRecall = null;
    let vectorRaw = null;
    let ftsRaw = null;

    if (isSingleBook) {
      const [bookId] = bookIds;
      hits = await searchSimilarChunksCore(cachingPorts, bookId, q.q, candidateN, { rerank: useRerank });
      directRead = hits.some((h) => h.directRead);
      // 只在「非直读且拿到了真实 embedding」时才探测原始候选列表——pipeline 内部
      // embedQuery/检索失败已降级为 []，此时重打一次大概率还是失败，不重复浪费/报错。
      if (!directRead && cachedEmbedding) {
        [vectorRaw, ftsRaw] = await Promise.all([
          ports.vectorSearch(bookId, cachedEmbedding, candidateN),
          ports.ftsSearch(bookId, q.q, candidateN),
        ]);
        ftsZeroRecall = ftsRaw.length === 0;
      }
    } else {
      hits = await searchAcrossBooksCore(cachingPorts, bookIds, q.q, candidateN, { rerank: useRerank });
      directRead = hits.some((h) => h.directRead);
    }

    const rerankUsed = useRerank && hits.some((h) => h.rerankScore !== undefined);

    // 精排前的 RRF 融合序：按 fusedRank 升序（direct-read 命中无 fusedRank，落在末尾）。
    const byFusedOrder = hits.slice().sort((a, b) => {
      if (a.fusedRank === undefined && b.fusedRank === undefined) return 0;
      if (a.fusedRank === undefined) return 1;
      if (b.fusedRank === undefined) return -1;
      return a.fusedRank - b.fusedRank;
    });

    let rawChunkById = null;
    if (vectorRaw || ftsRaw) {
      const idsNeeded = [...new Set([...(vectorRaw ?? []), ...(ftsRaw ?? [])].map((r) => r.chunkId))];
      rawChunkById = await ports.loadChunksByIds(idsNeeded);
    }

    const rankOf = (list, anchor) => {
      const n = norm(anchor);
      if (!n) return null;
      const idx = list.findIndex((h) => norm(h.chunk.text).includes(n));
      return idx === -1 ? null : idx + 1;
    };
    const rankOfRaw = (rawList, anchor) => {
      if (!rawList) return null;
      const n = norm(anchor);
      if (!n) return null;
      const idx = rawList.findIndex((r) => {
        const chunk = rawChunkById?.get(r.chunkId);
        return chunk ? norm(chunk.text).includes(n) : false;
      });
      return idx === -1 ? null : idx + 1;
    };

    const top1 = hits[0]
      ? {
          book: bookTitles?.get(hits[0].chunk.bookId) ?? hits[0].chunk.bookId,
          chunkId: hits[0].chunk.id,
          rerankScore: hits[0].rerankScore ?? null,
        }
      : null;

    results.push({
      id: q.id,
      dimension: q.dimension ?? null,
      type: q.type ?? null,
      operation: q.operation ?? null,
      trap: q.trap ?? null,
      q: q.q,
      baseline: baselineEligible(q),
      rerankUsed,
      directRead,
      ftsZeroRecall,
      top1,
      perAnchor: (q.anchors ?? []).map(normalizeAnchor).map((a) => ({
        anchor: a.text,
        status: a.status,
        cosRank: rankOf(byFusedOrder, a.text),
        finalRank: rankOf(hits, a.text),
        vecRank: rankOfRaw(vectorRaw, a.text),
        ftsRank: rankOfRaw(ftsRaw, a.text),
      })),
    });
    onProgress?.(i + 1, questions.length);
  }
  return results;
}

/**
 * BEV-378 B1/B2：从 v2 题集的 dimensions 定义算出「非检索层」维度 key 集合——
 * metricLayer 数组存在且不包含 'recall' 时，该维度整体退出检索层召回汇总
 * （如 D6「全书综合」、D7「陷阱题」：考点在生成层，锚点召回数字不表达任何东西）。
 * 未声明 metricLayer（缺省，或 legacy 题集无 dimensions 定义）一律视为 recall，
 * 保证旧题集/无声明题集在总计口径上与改动前完全一致。
 */
export function nonRecallDimensionKeys(dimensions) {
  const keys = new Set();
  for (const d of dimensions ?? []) {
    if (Array.isArray(d?.metricLayer) && !d.metricLayer.includes('recall')) keys.add(d.key);
  }
  return keys;
}

/**
 * 锚点级切片汇总。key：'dimension' | 'type' | 'operation' | 'trap' | 'all'。
 * 每个切片：n（锚点数）、hit5/hit20（rerank 后 recall@5/@20）、cos5/cos20（纯 cosine）。
 * baselineOnly=true 时仅统计计入基线的题。
 * excludeDimensions（Set<string>，可选）：仅在 key === 'all' 时生效——把
 * nonRecallDimensionKeys() 算出的维度从「总计」摘除，不影响按 dimension 切片的分维度行
 * （分维度表仍需展示这些维度的行，供参考）。省略该参数时行为与改动前完全一致。
 */
export function computeSlices(results, key, { baselineOnly = false, excludeDimensions } = {}) {
  const exclude = excludeDimensions instanceof Set ? excludeDimensions : null;
  const slices = {};
  for (const r of results) {
    if (baselineOnly && !r.baseline) continue;
    if (key === 'all' && exclude && exclude.has(r.dimension)) continue;
    const k = key === 'all' ? '总计' : (r[key] ?? '（未标注）');
    const s = (slices[k] ??= { n: 0, hit5: 0, hit20: 0, cos5: 0, cos20: 0 });
    for (const a of r.perAnchor) {
      s.n++;
      if (a.finalRank !== null && a.finalRank <= 5) s.hit5++;
      if (a.finalRank !== null && a.finalRank <= 20) s.hit20++;
      if (a.cosRank !== null && a.cosRank <= 5) s.cos5++;
      if (a.cosRank !== null && a.cosRank <= 20) s.cos20++;
    }
  }
  return slices;
}

/** embedding 代理客户端（与 App 同链路：bge-m3 embed + bge-reranker-v2-m3 精排）。 */
export function createProxyClient({ proxyUrl, token, embedModel = EMBEDDING_API_MODEL, rerankModel = RERANK_MODEL, embedBatch = 32 }) {
  async function proxyPost(path, body) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${proxyUrl}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) return res.json();
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < 3) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      throw new Error(`${path} ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
  }
  return {
    async embedQueries(texts) {
      const vecs = [];
      for (let i = 0; i < texts.length; i += embedBatch) {
        const data = await proxyPost('/v1/embeddings', {
          model: embedModel,
          input: texts.slice(i, i + embedBatch),
          encoding_format: 'float',
        });
        const items = data.data.slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        vecs.push(...items.map((it) => it.embedding));
      }
      return vecs;
    },
    async rerank(query, documents) {
      const rr = await proxyPost('/v1/rerank', { model: rerankModel, query, documents });
      return rr.results.map((r) => ({ index: r.index, score: r.relevance_score }));
    },
  };
}
