/**
 * web-rerank-calibration.mjs —— BEV-329 web 侧 rerank 阈值标定实验
 *
 * 对比 web 搜索（博查/Tavily）与 rerank 打分，标定弱命中阈值（tHigh/tLow）。
 * 流程：逐题 → 按语言路由调用 web search API → 收集 snippet → 过 rerank
 *      → 记录 top1/top3均值 → 分组统计 → 建议阈值。
 *
 * 用法：
 *   node scripts/web-rerank-calibration.mjs \
 *     --keys ~/bev329-proxy-keys.txt \
 *     [--questions scripts/web-rerank-calibration-questions.json] \
 *     [--out scripts/web-rerank-calibration-results.json] \
 *     [--limit 40]
 *
 * --keys 文件格式：
 *   TAVILY_API_KEY=xxx
 *   BOCHA_API_KEY=yyy
 *
 * Rerank base URL 读仓库根 .env 的 VITE_EMBEDDING_PROXY_URL；siliconflow token 读 Keychain
 * （service=reading-sby, account=siliconflow-proxy），与 App 同源。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';

// ── 参数解析 ────────────────────────────────────────────────────────────────
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..');
const keysPath = args.keys;
const questionsPath = args.questions ?? join(scriptDir, 'web-rerank-calibration-questions.json');
const outPath = args.out ?? join(scriptDir, 'web-rerank-calibration-results.json');
const limitQuestions = args.limit ? Number(args.limit) : undefined;

if (!keysPath) {
  console.error('缺少 --keys <凭证文件路径>');
  process.exit(1);
}

// ── 凭证加载 ────────────────────────────────────────────────────────────────
function loadKeys() {
  const content = readFileSync(keysPath, 'utf8');
  const keys = {};
  for (const line of content.split('\n')) {
    const [k, v] = line.split('=');
    if (k && v) keys[k.trim()] = v.trim();
  }
  return keys;
}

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

const KEYS = loadKeys();
const PROXY = loadProxyUrl();
const TOKEN = loadToken();

if (!KEYS.TAVILY_API_KEY) console.warn('警告：--keys 文件中缺少 TAVILY_API_KEY');
if (!KEYS.BOCHA_API_KEY) console.warn('警告：--keys 文件中缺少 BOCHA_API_KEY');

// ── HTTP 请求辅助 ────────────────────────────────────────────────────────────
async function postWithRetry(url, body, headers = {}, maxRetries = 2) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        const bodyText = await res.text().catch(() => '');
        throw new Error(`${url} ${res.status}: ${bodyText.slice(0, 200)}`);
      }

      return await res.json();
    } catch (e) {
      if (attempt < maxRetries) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw e;
    }
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Web 搜索 ─────────────────────────────────────────────────────────────────
async function searchWeb(query, lang) {
  if (lang === 'zh') {
    if (!KEYS.BOCHA_API_KEY) throw new Error('缺少 BOCHA_API_KEY');
    const data = await postWithRetry(
      'https://api.bochaai.com/v1/web-search',
      { query, count: 8, summary: true },
      { Authorization: `Bearer ${KEYS.BOCHA_API_KEY}` },
    );
    const pages = data.data?.webPages?.value ?? [];
    return pages.map((p) => ({
      title: p.name,
      url: p.url,
      snippet: p.snippet ?? p.summary ?? '',
    }));
  } else {
    // en
    if (!KEYS.TAVILY_API_KEY) throw new Error('缺少 TAVILY_API_KEY');
    const data = await postWithRetry(
      'https://api.tavily.com/search',
      { query, max_results: 8 },
      { Authorization: `Bearer ${KEYS.TAVILY_API_KEY}` },
    );
    const results = data.results ?? [];
    return results.map((r) => ({
      title: r.title,
      url: r.url,
      snippet: r.content ?? '',
    }));
  }
}

// ── Rerank ──────────────────────────────────────────────────────────────────
async function rerankSnippets(query, snippets) {
  if (snippets.length === 0) return [];

  const data = await postWithRetry(
    `${PROXY}/v1/rerank`,
    {
      model: RERANK_MODEL,
      query,
      documents: snippets,
    },
    { Authorization: `Bearer ${TOKEN}` },
  );

  const results = data.results ?? [];
  if (results.length !== snippets.length) {
    console.warn(`  [警告] rerank 部分返回：期望 ${snippets.length}，得到 ${results.length}`);
  }

  return results
    .slice()
    .sort((a, b) => b.relevance_score - a.relevance_score)
    .map((r) => r.relevance_score);
}

// ── 数据加载 ────────────────────────────────────────────────────────────────
const { questions } = JSON.parse(readFileSync(questionsPath, 'utf8'));
const testQuestions = limitQuestions ? questions.slice(0, limitQuestions) : questions;
console.log(
  `题库：${questions.length} 题；本次运行 ${testQuestions.length} 题（pos ${testQuestions.filter((q) => q.group === 'positive').length} / neg ${testQuestions.filter((q) => q.group === 'negative').length}）`,
);

// ── 逐题：搜索 → rerank → 记录分数 ────────────────────────────────────────────
const results = [];
for (let i = 0; i < testQuestions.length; i++) {
  const q = testQuestions[i];
  process.stdout.write(`[${i + 1}/${testQuestions.length}] ${q.id} [${q.group}] `);

  try {
    // 1. web 搜索
    const startSearch = Date.now();
    const snippets = await searchWeb(q.q, q.lang);
    const searchMs = Date.now() - startSearch;
    process.stdout.write(`搜索 ${snippets.length} 条 (${searchMs}ms) → `);

    if (snippets.length === 0) {
      results.push({ id: q.id, group: q.group, lang: q.lang, q: q.q, error: '搜索返回 0 条' });
      console.log('跳过');
      continue;
    }

    // 2. rerank
    const startRerank = Date.now();
    const scores = await rerankSnippets(q.q, snippets.map((s) => s.snippet));
    const rerankMs = Date.now() - startRerank;

    if (scores.length === 0) {
      results.push({ id: q.id, group: q.group, lang: q.lang, q: q.q, error: 'rerank 失败' });
      console.log(`rerank 失败`);
      continue;
    }

    // 3. 统计
    const top1 = scores[0] ?? 0;
    const top3 = scores.slice(0, 3);
    const top3Mean = top3.length > 0 ? top3.reduce((s, v) => s + v, 0) / top3.length : 0;

    results.push({
      id: q.id,
      group: q.group,
      lang: q.lang,
      q: q.q,
      snippetCount: snippets.length,
      searchMs,
      rerankMs,
      rerankTop1: parseFloat(top1.toFixed(4)),
      rerankTop3Mean: parseFloat(top3Mean.toFixed(4)),
      rerankTop3: top3.slice(0, 3).map((v) => parseFloat(v.toFixed(4))),
      top1Title: snippets[scores.indexOf(Math.max(...scores))]?.title ?? '',
    });

    console.log(
      `top1=${top1.toFixed(3)} top3均值=${top3Mean.toFixed(3)} (${rerankMs}ms) ${q.q.slice(0, 20)}`,
    );

    // 4. 防限频
    if (i < testQuestions.length - 1) await sleep(300);
  } catch (e) {
    results.push({
      id: q.id,
      group: q.group,
      lang: q.lang,
      q: q.q,
      error: String(e).slice(0, 100),
    });
    console.log(`错误：${e}`);
  }
}

// ── 统计 ────────────────────────────────────────────────────────────────────
function percentile(arr, p) {
  if (arr.length === 0) return null;
  const sorted = arr.slice().sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

function stats(values, label) {
  if (values.length === 0) {
    console.log(`\n${label}（n=0）——无数据`);
    return { n: 0, min: null, p10: null, p50: null, p90: null, max: null };
  }
  const sorted = values.slice().sort((a, b) => a - b);
  const stat = {
    n: values.length,
    min: sorted[0],
    p10: percentile(values, 10),
    p50: percentile(values, 50),
    p90: percentile(values, 90),
    max: sorted[sorted.length - 1],
  };
  console.log(`\n${label}（n=${stat.n}）`);
  console.log(`  min=${stat.min.toFixed(3)} p10=${stat.p10.toFixed(3)} p50=${stat.p50.toFixed(3)} p90=${stat.p90.toFixed(3)} max=${stat.max.toFixed(3)}`);
  return stat;
}

const posTop1 = results
  .filter((r) => r.group === 'positive' && typeof r.rerankTop1 === 'number')
  .map((r) => r.rerankTop1);
const posTop3Mean = results
  .filter((r) => r.group === 'positive' && typeof r.rerankTop3Mean === 'number')
  .map((r) => r.rerankTop3Mean);
const negTop1 = results
  .filter((r) => r.group === 'negative' && typeof r.rerankTop1 === 'number')
  .map((r) => r.rerankTop1);
const negTop3Mean = results
  .filter((r) => r.group === 'negative' && typeof r.rerankTop3Mean === 'number')
  .map((r) => r.rerankTop3Mean);

const posStats = {
  top1: stats('正例 top1', posTop1),
  top3Mean: stats('正例 top3均值', posTop3Mean),
};
const negStats = {
  top1: stats('负例 top1', negTop1),
  top3Mean: stats('负例 top3均值', negTop3Mean),
};

// ── 建议阈值 ────────────────────────────────────────────────────────────────
console.log('\n┌─ 阈值建议 ──────────────────────────────────────────────┐');

let tHigh = null,
  tLow = null,
  recommendation = '';

// tHigh: 正例 P10 与负例 P90 之间取
const posP10 = posStats.top1.p10;
const negP90 = negStats.top1.p90;
if (posP10 !== null && negP90 !== null) {
  if (posP10 > negP90) {
    // 不重叠
    tHigh = (posP10 + negP90) / 2;
    recommendation += `top1 分隔明确：正例P10=${posP10.toFixed(3)} > 负例P90=${negP90.toFixed(3)}\n  → tHigh = ${tHigh.toFixed(3)}\n`;
  } else {
    // 重叠
    recommendation += `top1 重叠区间：正例P10=${posP10.toFixed(3)} <= 负例P90=${negP90.toFixed(3)}\n  → tHigh 无明确分隔（建议用 top3均值）\n`;
    tHigh = (posStats.top1.p50 + negStats.top1.p90) / 2; // fallback
  }
} else {
  recommendation += `无法计算 top1 阈值（数据不足）\n`;
  tHigh = 0.25;
}

// tLow: 正例 P10 与负例 P90 之间取（用 top3Mean）
const posTop3P10 = posStats.top3Mean.p10;
const negTop3P90 = negStats.top3Mean.p90;
if (posTop3P10 !== null && negTop3P90 !== null) {
  if (posTop3P10 > negTop3P90) {
    tLow = (posTop3P10 + negTop3P90) / 2;
    recommendation += `top3均值分隔明确：正例P10=${posTop3P10.toFixed(3)} > 负例P90=${negTop3P90.toFixed(3)}\n  → tLow = ${tLow.toFixed(3)}\n`;
  } else {
    recommendation += `top3均值重叠：正例P10=${posTop3P10.toFixed(3)} <= 负例P90=${negTop3P90.toFixed(3)}\n  → tLow 无明确分隔\n`;
    tLow = (posStats.top3Mean.p50 + negStats.top3Mean.p90) / 2; // fallback
  }
} else {
  recommendation += `无法计算 top3均值阈值（数据不足）\n`;
  tLow = 0.15;
}

// 确保在 [0, 1] 范围内
tHigh = Math.max(0, Math.min(1, tHigh));
tLow = Math.max(0, Math.min(1, tLow));

console.log(recommendation);
console.log(`最终建议：\n  tHigh = ${tHigh.toFixed(3)} (top1 < tHigh → 弱命中)\n  tLow  = ${tLow.toFixed(3)} (top3均值 < tLow → 弱命中)\n`);
console.log('└─────────────────────────────────────────────────────────┘');

// ── 保存结果 ─────────────────────────────────────────────────────────────────
const output = {
  ranAt: new Date().toISOString(),
  limit: limitQuestions,
  totalQuestions: questions.length,
  testedQuestions: testQuestions.length,
  successfulTests: results.filter((r) => typeof r.rerankTop1 === 'number').length,
  stats: {
    positive: posStats,
    negative: negStats,
  },
  suggestedThresholds: {
    tHigh: parseFloat(tHigh.toFixed(3)),
    tLow: parseFloat(tLow.toFixed(3)),
    note: recommendation.trim(),
  },
  results,
};

writeFileSync(outPath, JSON.stringify(output, null, 2));
console.log(`\n结果已保存至 ${outPath}`);
