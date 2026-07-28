/**
 * rerank-calibration.mjs —— BEV-328 弱命中阈值标定实验
 *
 * 完整复现检索链路：query 向量化（bge-m3，经代理）→ 对目标主题全部 chunk 暴力
 * cosine → 取 top N 送 bge-reranker-v2-m3（经代理 /v1/rerank）→ 记录 rerank
 * top1 / top3 均值（以及对照用的 cosine top1）。
 *
 * 用法：
 *   node scripts/rerank-calibration.mjs \
 *     --db <sqlite路径> [--topic 投资与产业链分析] \
 *     [--questions scripts/rerank-calibration-questions.json] \
 *     [--out /tmp/calibration-results.json] [--topn 30]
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

// ── 参数解析 ────────────────────────────────────────────────────────────────
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
}
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..');
const dbPath = args.db;
const topicName = args.topic ?? '投资与产业链分析';
const questionsPath = args.questions ?? join(scriptDir, 'rerank-calibration-questions.json');
const outPath = args.out ?? join(scriptDir, 'rerank-calibration-results.json');
const topN = Number(args.topn ?? 30);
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
const db = new DatabaseSync(dbPath, { readOnly: true });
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
    book: row.book,
    vec: new Float32Array(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength / 4),
  }));
console.log(`主题「${topic.name}」：${chunks.length} 个 chunk（候选池）`);

const { questions } = JSON.parse(readFileSync(questionsPath, 'utf8'));
console.log(`题库：${questions.length} 题（pos ${questions.filter((q) => q.group === 'pos').length} / neg ${questions.filter((q) => q.group === 'neg').length}）`);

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
  console.log(`向量化 ${Math.min(i + EMBED_BATCH, questions.length)}/${questions.length}`);
}

// ── 逐题：cosine 排序 → rerank → 记录分数 ──────────────────────────────────
const results = [];
for (let i = 0; i < questions.length; i++) {
  const q = questions[i];
  const qv = queryVecs[i];
  const scored = chunks
    .map((c) => ({ ...c, cos: cosine(qv, c.vec) }))
    .sort((a, b) => b.cos - a.cos);
  const candidates = scored.slice(0, topN);

  const rr = await proxyPost('/v1/rerank', {
    model: RERANK_MODEL,
    query: q.q,
    documents: candidates.map((c) => c.text),
  });
  const ranked = rr.results
    .slice()
    .sort((a, b) => b.relevance_score - a.relevance_score)
    .map((r) => ({ score: r.relevance_score, chunk: candidates[r.index] }));

  const top3 = ranked.slice(0, 3);
  // BEV-377 判据相对化实验：记录候选池分数分布（中位数），
  // 用于区分「整池低但 top1 突出」（比喻/别名正例）与「整池均匀地低」（真负例）
  const allScores = ranked.map((r) => r.score).sort((a, b) => a - b);
  const median = allScores[Math.floor(allScores.length / 2)];
  const rec = {
    id: q.id,
    group: q.group,
    q: q.q,
    rerankTop1: ranked[0].score,
    rerankTop3Mean: top3.reduce((s, r) => s + r.score, 0) / top3.length,
    rerankTop3: top3.map((r) => Number(r.score.toFixed(4))),
    rerankMedian: Number(median.toFixed(6)),
    top1OverMedian: median > 0 ? Number((ranked[0].score / median).toFixed(1)) : null,
    cosineTop1: candidates[0].cos,
    top1Book: ranked[0].chunk.book,
    top1Preview: ranked[0].chunk.text.slice(0, 60).replace(/\n/g, ' '),
  };
  results.push(rec);
  console.log(
    `${q.id} [${q.group}] rerank_top1=${rec.rerankTop1.toFixed(3)} top3均值=${rec.rerankTop3Mean.toFixed(3)} 中位=${rec.rerankMedian.toFixed(4)} top1/中位=${rec.top1OverMedian ?? '∞'}  ${q.q.slice(0, 22)}`,
  );
}

writeFileSync(outPath, JSON.stringify({ topic: topic.name, topN, ranAt: new Date().toISOString(), results }, null, 2));
console.log(`\n结果已写入 ${outPath}`);

// ── 终端速览直方图 ──────────────────────────────────────────────────────────
function histo(label, values) {
  const bins = new Array(20).fill(0);
  for (const v of values) bins[Math.min(19, Math.floor(v * 20))]++;
  console.log(`\n${label}（n=${values.length}）`);
  bins.forEach((n, i) => {
    if (n > 0) console.log(`${(i / 20).toFixed(2)}–${((i + 1) / 20).toFixed(2)}  ${'█'.repeat(n)} ${n}`);
  });
}
for (const metric of ['rerankTop1', 'rerankTop3Mean', 'cosineTop1']) {
  for (const g of ['pos', 'neg']) {
    histo(`${metric} · ${g}`, results.filter((r) => r.group === g).map((r) => r[metric]));
  }
}
