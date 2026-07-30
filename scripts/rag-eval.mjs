/**
 * rag-eval.mjs —— BEV-377 检索层评测 CLI（第零步基线 + 后续每步复跑）
 *
 * 完整复现 App 检索链路：query 向量化（bge-m3，经代理）→ 对目标主题全部 chunk
 * 暴力 cosine 排序 → top-N 送 bge-reranker-v2-m3 精排 → 用题集锚点判定。
 * 核心逻辑在 rag-eval-core.mjs（评测平台「RAG 测评」区共用同一套实现）。
 *
 * 判定原则（与 BEV-377 第零步一致）：
 * - ground truth 锚在原文独特短语上（空白归一化后子串匹配），不锚 chunk ID，
 *   题集可跨分块配置复用。
 * - 指标：锚点级 recall@5 / recall@20，按题型/维度切片。
 * - 启动锚点自检：verified 锚点在语料中找不到即报错退出（锚点写错或语料变了）；
 *   tentative/unvalidated 锚点找不到仅告警，且该题不计入基线。
 *
 * 用法：
 *   node scripts/rag-eval.mjs \
 *     --db "$HOME/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db" \
 *     [--set scripts/rag-eval-golden.json] [--candidates 20] [--rerank on|off] \
 *     [--out /tmp/rag-eval-results.json]
 *   （--golden 为 --set 的旧别名，保持兼容。）
 *
 * 代理 URL 读仓库根 .env 的 VITE_EMBEDDING_PROXY_URL；token 读 Keychain
 * （service=reading-sby, account=siliconflow-proxy），与 App 同源。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeSet, loadCorpus, checkAnchors, runRetrievalEval, computeSlices, createProxyClient,
} from './rag-eval-core.mjs';

// ── 参数解析 ────────────────────────────────────────────────────────────────
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
}
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..');
const dbPath = args.db;
const setPath = args.set ?? args.golden ?? join(scriptDir, 'rag-eval-golden.json');
const outPath = args.out;
const config = {
  candidateN: args.candidates ? Number(args.candidates) : 20,
  rerank: args.rerank !== 'off',
};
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
const client = createProxyClient({ proxyUrl: loadProxyUrl(), token: loadToken() });

// ── 数据加载 ────────────────────────────────────────────────────────────────
const set = normalizeSet(JSON.parse(readFileSync(setPath, 'utf8')));
const { topic, chunks } = await loadCorpus(dbPath, set.topic);
console.log(`主题「${topic}」：${chunks.length} 个 chunk（候选池）`);
console.log(`题库：${set.questions.length} 题，${set.questions.reduce((n, q) => n + q.anchors.length, 0)} 个锚点`);

// 锚点自检：verified 找不到即报错退出；tentative/unvalidated 找不到告警（不计入基线）
const normTexts = chunks.map((c) => c.normText);
let anchorFatal = false;
for (const report of checkAnchors(set.questions, normTexts)) {
  for (const a of report.anchors) {
    if (a.exists) continue;
    if (a.status === 'verified') {
      console.error(`[锚点自检失败] ${report.id} verified 锚点在语料中不存在：${a.text}`);
      anchorFatal = true;
    } else {
      console.warn(`[锚点告警] ${report.id} ${a.status} 锚点在语料中不存在（该题不计入基线）：${a.text}`);
    }
  }
}
if (anchorFatal) process.exit(1);

// ── 运行 ────────────────────────────────────────────────────────────────────
const results = await runRetrievalEval({
  set,
  chunks,
  embedQueries: (texts) => client.embedQueries(texts),
  rerank: (query, docs) => client.rerank(query, docs),
  config,
});
for (const r of results) {
  if (r.rerankError) console.warn(`[rerank失败，退回 cosine 排序] ${r.id}: ${r.rerankError}`);
}

// ── 汇总输出 ────────────────────────────────────────────────────────────────
console.log('\n题目 | 切片 | 锚点 | cosine排名 | rerank后 | @5 | @20');
console.log('---- | ---- | ---- | ---- | ---- | ---- | ----');
for (const r of results) {
  const sliceLabel = r.dimension ?? r.type ?? r.operation ?? '—';
  for (const a of r.perAnchor) {
    const hit5 = a.finalRank !== null && a.finalRank <= 5;
    const hit20 = a.finalRank !== null && a.finalRank <= 20;
    console.log(
      `${r.id} | ${sliceLabel} | ${a.anchor.slice(0, 18)} | ${a.cosRank ?? `>${config.candidateN}`} | ${a.finalRank ?? `miss@${config.candidateN}`} | ${hit5 ? '✅' : '❌'} | ${hit20 ? '✅' : '❌'}${r.baseline ? '' : ' | 不计入基线'}`,
    );
  }
}
const sliceKey = set.schema === 'v2' ? 'dimension' : 'type';
const slices = computeSlices(results, sliceKey);
const total = computeSlices(results, 'all')['总计'] ?? { n: 0, hit5: 0, hit20: 0 };
const baselineTotal = computeSlices(results, 'all', { baselineOnly: true })['总计'] ?? { n: 0, hit5: 0, hit20: 0 };
console.log(`\n切片汇总（锚点级，rerank 后，按 ${sliceKey}）：`);
for (const [t, s] of Object.entries(slices)) {
  console.log(`  ${t}: recall@5 = ${s.hit5}/${s.n}, recall@20 = ${s.hit20}/${s.n}`);
}
console.log(`  总计: recall@5 = ${total.hit5}/${total.n}, recall@20 = ${total.hit20}/${total.n}`);
console.log(`  基线（仅全 verified 锚点题）: recall@5 = ${baselineTotal.hit5}/${baselineTotal.n}, recall@20 = ${baselineTotal.hit20}/${baselineTotal.n}`);

if (outPath) {
  writeFileSync(outPath, JSON.stringify({
    ranAt: new Date().toISOString(),
    topic,
    setPath,
    config,
    poolSize: chunks.length,
    slices,
    baseline: baselineTotal,
    results,
  }, null, 2));
  console.log(`\n结果已写入 ${outPath}`);
}
