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
 */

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
 * 锚点级切片汇总。key：'dimension' | 'type' | 'operation' | 'trap' | 'all'。
 * 每个切片：n（锚点数）、hit5/hit20（rerank 后 recall@5/@20）、cos5/cos20（纯 cosine）。
 * baselineOnly=true 时仅统计计入基线的题。
 */
export function computeSlices(results, key, { baselineOnly = false } = {}) {
  const slices = {};
  for (const r of results) {
    if (baselineOnly && !r.baseline) continue;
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
export function createProxyClient({ proxyUrl, token, embedModel = 'BAAI/bge-m3', rerankModel = 'BAAI/bge-reranker-v2-m3', embedBatch = 32 }) {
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
