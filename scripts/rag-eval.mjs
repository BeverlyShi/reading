/**
 * rag-eval.mjs —— BEV-377 检索层评测（第零步基线 + 后续每步复跑）
 *
 * 完整复现 App 检索链路：query 向量化（bge-m3，经代理）→ 对目标主题全部 chunk
 * 暴力 cosine 排序 → top-20 送 bge-reranker-v2-m3 精排 → 用 golden set 锚点判定。
 *
 * 判定原则（与 BEV-377 第零步一致）：
 * - ground truth 锚在原文独特短语上（空白归一化后子串匹配），不锚 chunk ID，
 *   golden set 可跨分块配置复用。
 * - 指标：锚点级 recall@5 / recall@20，按题型切片（精确词 / 概念换述 / 综合）。
 * - 脚本启动先做锚点自检：任一锚点在语料中找不到即报错退出（锚点写错或语料变了）。
 *
 * 用法：
 *   node scripts/rag-eval.mjs \
 *     --db "$HOME/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db" \
 *     [--golden scripts/rag-eval-golden.json] [--out /tmp/rag-eval-results.json]
 *
 * 代理 URL 读仓库根 .env 的 VITE_EMBEDDING_PROXY_URL；token 读 Keychain
 * （service=reading-sby, account=siliconflow-proxy），与 App 同源。
 */

import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';
const EMBED_MODEL = 'BAAI/bge-m3';
const EMBED_BATCH = 32;
const RERANK_TOP_N = 20;

// ── 参数解析 ────────────────────────────────────────────────────────────────
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
}
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..');
const dbPath = args.db;
const goldenPath = args.golden ?? join(scriptDir, 'rag-eval-golden.json');
const outPath = args.out;
if (!dbPath) {
  console.error('缺少 --db <sqlite路径>');
  process.exit(1);
}

// ── 凭证 ────────────────────────────────────────────────────────────────────
function loadProxyUrl() {
  const env = readFileSync(join(repoRoot, '.env'), 'utf8');
  const m = env.match(/VITE_EMBEDDING_PROXY_URL\s*=\s*"?([^"\s]+)"?/);
  if (!m) throw new Error('.env 中找不到 VITE_EMBEDDING_PROXY_URL');
  return m[1].replace(/\/$/, '');
}
function loadToken() {
  return execFileSync(
    'security',
    ['find-generic-password', '-s', 'reading-sby', '-a', 'siliconflow-proxy', '-w'],
    { encoding: 'utf8' },
  ).trim();
}
const PROXY = loadProxyUrl();
const TOKEN = loadToken();

async function proxyPost(path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${PROXY}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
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

// ── 数据加载 ────────────────────────────────────────────────────────────────
const golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
const db = new DatabaseSync(dbPath, { readOnly: true });
const topic = db.prepare('SELECT id, name FROM topics WHERE name = ?').get(golden.topic);
if (!topic) throw new Error(`找不到主题：${golden.topic}`);

const norm = (s) => s.replace(/\s+/g, '');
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
console.log(`主题「${topic.name}」：${chunks.length} 个 chunk（候选池）`);

const questions = golden.questions;
console.log(`题库：${questions.length} 题，${questions.reduce((n, q) => n + q.anchors.length, 0)} 个锚点`);

// 锚点自检：找不到说明锚点写错或语料已变
for (const q of questions) {
  for (const a of q.anchors) {
    if (!chunks.some((c) => c.normText.includes(norm(a)))) {
      console.error(`[锚点自检失败] ${q.id} 锚点在语料中不存在：${a}`);
      process.exit(1);
    }
  }
}

// ── 向量化 + cosine ─────────────────────────────────────────────────────────
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const queryVecs = [];
for (let i = 0; i < questions.length; i += EMBED_BATCH) {
  const batch = questions.slice(i, i + EMBED_BATCH);
  const data = await proxyPost('/v1/embeddings', {
    model: EMBED_MODEL,
    input: batch.map((q) => q.q),
    encoding_format: 'float',
  });
  const items = data.data.slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  queryVecs.push(...items.map((it) => it.embedding));
}

// ── 逐题：cosine 排序 → rerank top-20 → 锚点判定 ───────────────────────────
const results = [];
for (let i = 0; i < questions.length; i++) {
  const q = questions[i];
  const ranked = chunks
    .map((c) => ({ ...c, cos: cosine(queryVecs[i], c.vec) }))
    .sort((a, b) => b.cos - a.cos);
  const candidates = ranked.slice(0, RERANK_TOP_N);

  let reranked = candidates;
  try {
    const rr = await proxyPost('/v1/rerank', {
      model: RERANK_MODEL,
      query: q.q,
      documents: candidates.map((c) => c.text),
    });
    reranked = rr.results
      .slice()
      .sort((a, b) => b.relevance_score - a.relevance_score)
      .map((r) => ({ ...candidates[r.index], rerankScore: r.relevance_score }));
  } catch (e) {
    console.warn(`[rerank失败，退回 cosine 排序] ${q.id}: ${e.message}`);
  }

  const rankOf = (list, anchor) => {
    const idx = list.findIndex((c) => c.normText.includes(norm(anchor)));
    return idx === -1 ? null : idx + 1;
  };
  results.push({
    id: q.id,
    type: q.type,
    q: q.q,
    top1: { book: reranked[0].book, chunkId: reranked[0].id, rerankScore: reranked[0].rerankScore ?? null },
    perAnchor: q.anchors.map((a) => ({
      anchor: a,
      cosRank: rankOf(ranked, a),
      rerankRank: rankOf(reranked, a),
    })),
  });
}

// ── 汇总输出 ────────────────────────────────────────────────────────────────
console.log('\n题目 | 类型 | 锚点 | cosine排名 | rerank后 | @5 | @20');
console.log('---- | ---- | ---- | ---- | ---- | ---- | ----');
const slices = {};
for (const r of results) {
  for (const a of r.perAnchor) {
    const hit5 = a.rerankRank !== null && a.rerankRank <= 5;
    const hit20 = a.rerankRank !== null;
    console.log(
      `${r.id} | ${r.type} | ${a.anchor.slice(0, 18)} | ${a.cosRank ?? `>${RERANK_TOP_N}`} | ${a.rerankRank ?? `miss@${RERANK_TOP_N}`} | ${hit5 ? '✅' : '❌'} | ${hit20 ? '✅' : '❌'}`,
    );
    const s = (slices[r.type] ??= { n: 0, hit5: 0, hit20: 0 });
    s.n++;
    s.hit5 += hit5 ? 1 : 0;
    s.hit20 += hit20 ? 1 : 0;
  }
}
console.log('\n切片汇总（锚点级，rerank 后）：');
let total = { n: 0, hit5: 0, hit20: 0 };
for (const [t, s] of Object.entries(slices)) {
  console.log(`  ${t}: recall@5 = ${s.hit5}/${s.n}, recall@20 = ${s.hit20}/${s.n}`);
  total = { n: total.n + s.n, hit5: total.hit5 + s.hit5, hit20: total.hit20 + s.hit20 };
}
console.log(`  总计: recall@5 = ${total.hit5}/${total.n}, recall@20 = ${total.hit20}/${total.n}`);

if (outPath) {
  writeFileSync(outPath, JSON.stringify({ ranAt: new Date().toISOString(), topic: topic.name, poolSize: chunks.length, slices, results }, null, 2));
  console.log(`\n结果已写入 ${outPath}`);
}
