/**
 * rag-eval.mjs —— BEV-377/BEV-378 检索层评测 CLI
 *
 * --pipeline legacy：完整复现（重实现）App 检索链路——query 向量化（bge-m3，经代理）→
 *   对目标主题全部 chunk 暴力 cosine 排序 → top-N 送 bge-reranker-v2-m3 精排 →
 *   用题集锚点判定。这是 BEV-378 之前的唯一实现，现在降级为 legacy 对照臂。
 * --pipeline product（默认，BEV-378 A1）：直接调用产品真实检索链路（短文档直读分流 →
 *   向量/BM25 混合召回 → RRF 融合 → 精排，src/services/retrieval/pipeline.ts），
 *   经 Node 适配器（rag-eval-node-ports.mjs）接入同一套 IO 端口。
 * 两条链路核心逻辑都在 rag-eval-core.mjs（评测平台「RAG 测评」区共用同一套实现）。
 *
 * 判定原则（与 BEV-377 第零步一致）：
 * - ground truth 锚在原文独特短语上（空白归一化后子串匹配），不锚 chunk ID，
 *   题集可跨分块配置复用。
 * - 指标：锚点级 recall@5 / recall@6 / recall@20，按题型/维度切片
 *   （recall@6 = BOOK_SEARCH_TOP_K，产品 agent 侧实际操作点）。
 * - 启动锚点自检：verified 锚点在语料中找不到即报错退出（锚点写错或语料变了）；
 *   tentative/unvalidated 锚点找不到仅告警，且该题不计入基线。
 *
 * 用法：
 *   node --import tsx/esm scripts/rag-eval.mjs \
 *     --db "$HOME/Library/Application Support/com.tauri-app.reading-sby/reading-sby.db" \
 *     [--pipeline product|legacy] [--set scripts/rag-eval-busybrain.json] \
 *     [--candidates 30] [--rerank on|off] [--out /tmp/rag-eval-results.json]
 *   （--golden 为 --set 的旧别名，保持兼容；亦可用 `pnpm eval:rag -- ...`。）
 *
 * 地址是常量（同 @reading/core 的 SILICONFLOW_BASE_URL）；Key 读 Keychain
 * （service=reading-sby, account=siliconflow），与 App 同源。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeSet, loadCorpus, loadCorpusFingerprint, checkAnchors, runRetrievalEval, runProductRetrievalEval, computeSlices,
  nonRecallDimensionKeys, createProxyClient,
} from './rag-eval-core.mjs';
import { ensureFtsTokenizeBin, createNodeRetrievalPorts } from './rag-eval-node-ports.mjs';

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
const pipeline = args.pipeline === 'legacy' ? 'legacy' : 'product'; // BEV-378 A1：默认 product
const config = {
  candidateN: args.candidates ? Number(args.candidates) : (pipeline === 'product' ? 30 : 20),
  rerank: args.rerank !== 'off',
};
if (!dbPath) {
  console.error('缺少 --db <sqlite路径>');
  process.exit(1);
}

// ── 凭证 ────────────────────────────────────────────────────────────────────
// 与 @reading/core 的 SILICONFLOW_BASE_URL 同值（.mjs 引不动 TS 源，这里抄一份）
const SILICONFLOW_BASE_URL = 'https://api.siliconflow.cn';
function loadToken() {
  // 钥匙串条目改名过（siliconflow-proxy → siliconflow），新名读不到时退旧名
  for (const account of ['siliconflow', 'siliconflow-proxy']) {
    try {
      const token = execFileSync(
        'security',
        ['find-generic-password', '-s', 'reading-sby', '-a', account, '-w'],
        { encoding: 'utf8' },
      ).trim();
      if (token) return token;
    } catch { /* 无此条目，试下一个 */ }
  }
  throw new Error('Keychain 里找不到硅基流动 API Key（reading-sby / siliconflow）');
}
const client = createProxyClient({ proxyUrl: SILICONFLOW_BASE_URL, token: loadToken() });

// ── 数据加载 + 锚点自检（两条链路共用：都要保证锚点确实存在于语料）───────────
const set = normalizeSet(JSON.parse(readFileSync(setPath, 'utf8')));
const { topic, chunks } = await loadCorpus(dbPath, set.topic);
// BEV-378 A3 方案 4：语料指纹随结果落盘，语料重写时基线失效可被显式发现。
const corpusFingerprint = await loadCorpusFingerprint(dbPath, set.topic);
console.log(`主题「${topic}」：${chunks.length} 个 chunk（候选池）——评测链路：${pipeline}`);
console.log(
  `语料指纹：model=${corpusFingerprint.embeddingModels.join('+') || '（无）'}，embedding ${corpusFingerprint.embeddingCount} 条，chunk ${corpusFingerprint.chunkCount} 条，最大写入时间 ${corpusFingerprint.maxWriteTime ?? '（无）'}`,
);
console.log(`题库：${set.questions.length} 题，${set.questions.reduce((n, q) => n + q.anchors.length, 0)} 个锚点`);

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
let results;
if (pipeline === 'legacy') {
  results = await runRetrievalEval({
    set,
    chunks,
    embedQueries: (texts) => client.embedQueries(texts),
    rerank: (query, docs) => client.rerank(query, docs),
    config,
  });
  for (const r of results) {
    if (r.rerankError) console.warn(`[rerank失败，退回 cosine 排序] ${r.id}: ${r.rerankError}`);
  }
} else {
  // BEV-378 A1：product 链路——枚举主题下的书，走产品真实检索核心（Node 适配器）。
  const srcTauriDir = join(repoRoot, 'src-tauri');
  console.log('[product] 确保 fts-tokenize 已编译（防陈旧，增量构建，无改动是空操作）…');
  const ftsBinPath = ensureFtsTokenizeBin(srcTauriDir);

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const topicRow = db.prepare('SELECT id FROM topics WHERE name = ?').get(set.topic);
  if (!topicRow) throw new Error(`找不到主题：${set.topic}`);
  const bookRows = db.prepare('SELECT id, title FROM books WHERE topic_id = ?').all(topicRow.id);
  if (bookRows.length === 0) throw new Error(`主题「${set.topic}」下没有书`);
  const bookIds = bookRows.map((b) => b.id);
  const bookTitles = new Map(bookRows.map((b) => [b.id, b.title]));
  console.log(`[product] 主题下 ${bookIds.length} 本书：${bookRows.map((b) => b.title).join('、')}`);

  const ports = createNodeRetrievalPorts({ db, ftsBinPath, proxyClient: client });
  results = await runProductRetrievalEval({
    set,
    bookIds,
    ports,
    config,
    bookTitles,
    onProgress: (done, total) => process.stdout.write(`\r[product] ${done}/${total}`),
  });
  process.stdout.write('\n');
  db.close();

  const directReadQs = results.filter((r) => r.directRead).map((r) => r.id);
  if (directReadQs.length > 0) {
    console.warn(`[product 告警] 触发短文档直读分流的题（召回数字对这些题无意义）：${directReadQs.join(', ')}`);
  }
  const ftsZeroQs = results.filter((r) => r.ftsZeroRecall).map((r) => r.id);
  if (ftsZeroQs.length > 0) {
    console.warn(`[product 告警] FTS 零召回的题：${ftsZeroQs.join(', ')}`);
  }
}

// ── 汇总输出 ────────────────────────────────────────────────────────────────
/** recall@6：computeSlices 签名不变（legacy 对照臂钉死），@6 单独在此本地小计，不改核心导出。
 *  excludeDimensions：BEV-378 B1/B2——检索层总计需摘除声明为 e2e 的维度，与 computeSlices 同口径。 */
function computeRecallAt6(results, { baselineOnly = false, excludeDimensions } = {}) {
  const exclude = excludeDimensions instanceof Set ? excludeDimensions : null;
  let n = 0, hit6 = 0;
  for (const r of results) {
    if (baselineOnly && !r.baseline) continue;
    if (exclude && exclude.has(r.dimension)) continue;
    for (const a of r.perAnchor) {
      n++;
      if (a.finalRank !== null && a.finalRank <= 6) hit6++;
    }
  }
  return { n, hit6 };
}

console.log('\n题目 | 切片 | 锚点 | 精排前(RRF/cos) | rerank后 | @5 | @6 | @20');
console.log('---- | ---- | ---- | ---- | ---- | ---- | ---- | ----');
for (const r of results) {
  const sliceLabel = r.dimension ?? r.type ?? r.operation ?? '—';
  for (const a of r.perAnchor) {
    const hit5 = a.finalRank !== null && a.finalRank <= 5;
    const hit6 = a.finalRank !== null && a.finalRank <= 6;
    const hit20 = a.finalRank !== null && a.finalRank <= 20;
    console.log(
      `${r.id} | ${sliceLabel} | ${a.anchor.slice(0, 18)} | ${a.cosRank ?? `>${config.candidateN}`} | ${a.finalRank ?? `miss@${config.candidateN}`} | ${hit5 ? '✅' : '❌'} | ${hit6 ? '✅' : '❌'} | ${hit20 ? '✅' : '❌'}${r.baseline ? '' : ' | 不计入基线'}`,
    );
  }
}
const sliceKey = set.schema === 'v2' ? 'dimension' : 'type';
const slices = computeSlices(results, sliceKey);
// BEV-378 B1/B2：D6「全书综合」、D7「陷阱题」考点在生成层，锚点召回数字不表达任何东西，
// 退出检索层总计（headline），转由端到端层测（承接见 A4）；分维度表仍保留其行供参考。
const nonRecallDims = nonRecallDimensionKeys(set.dimensions);
const total = computeSlices(results, 'all', { excludeDimensions: nonRecallDims })['总计'] ?? { n: 0, hit5: 0, hit20: 0 };
const baselineTotal = computeSlices(results, 'all', { baselineOnly: true, excludeDimensions: nonRecallDims })['总计'] ?? { n: 0, hit5: 0, hit20: 0 };
const total6 = computeRecallAt6(results, { excludeDimensions: nonRecallDims });
const baselineTotal6 = computeRecallAt6(results, { baselineOnly: true, excludeDimensions: nonRecallDims });
console.log(`\n切片汇总（锚点级，rerank 后，按 ${sliceKey}，链路=${pipeline}）：`);
for (const [t, s] of Object.entries(slices)) {
  const e2eNote = nonRecallDims.has(t) ? '（e2e 维度，不计入检索层总分，仅供参考）' : '';
  console.log(`  ${t}: recall@5 = ${s.hit5}/${s.n}, recall@20 = ${s.hit20}/${s.n}${e2eNote}`);
}
const e2eAnchorCount = Object.entries(slices).reduce((n, [t, s]) => n + (nonRecallDims.has(t) ? s.n : 0), 0);
console.log(`  总计（检索层，已剔除 e2e 维度）: recall@5 = ${total.hit5}/${total.n}, recall@6 = ${total6.hit6}/${total6.n}, recall@20 = ${total.hit20}/${total.n}`);
if (nonRecallDims.size > 0) {
  console.log(`  端到端维度（不计入检索层总分，锚点仅供定位排查）：${[...nonRecallDims].join('、')}，合计 ${e2eAnchorCount} 锚点`);
}
console.log(`  基线（仅全 verified 锚点题，检索层口径）: recall@5 = ${baselineTotal.hit5}/${baselineTotal.n}, recall@6 = ${baselineTotal6.hit6}/${baselineTotal6.n}, recall@20 = ${baselineTotal.hit20}/${baselineTotal.n}`);

if (outPath) {
  writeFileSync(outPath, JSON.stringify({
    ranAt: new Date().toISOString(),
    pipeline,
    topic,
    setPath,
    config,
    poolSize: chunks.length,
    corpusFingerprint,
    slices,
    metricLayerNote: { nonRecallDimensions: [...nonRecallDims], retrievalAnchors: total.n, e2eAnchors: e2eAnchorCount },
    recall6: { total: total6, baseline: baselineTotal6 },
    baseline: baselineTotal,
    results,
  }, null, 2));
  console.log(`\n结果已写入 ${outPath}`);
}
