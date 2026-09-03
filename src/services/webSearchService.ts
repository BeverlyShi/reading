/**
 * webSearchService.ts — 联网搜索服务（BEV-329）
 * 支持 Tavily（英文主）和博查（中文主）两家供应商，直连官方 API，带 fallback 和 rerank 弱命中判定。
 */

import { toast } from 'sonner';
import { appFetch } from './httpClient';
import { detectQueryLang, getWebRerankThresholds } from './rerankService';
import { isTauri } from './env';
import { getKeychainKey } from './apiKeyStore';

/**
 * 缺 Key 时联网搜索原地返回空数组，用户只看到「没搜到」——BYOK 之后这是常态，
 * 必须说出来。每家每次会话只提示一次（一轮问答可能连搜好几次，弹一串没意义）。
 */
const warnedMissingKey = new Set<string>();

function warnMissingKeyOnce(providerLabel: string): void {
  if (warnedMissingKey.has(providerLabel)) return;
  warnedMissingKey.add(providerLabel);
  toast.warning(`未配置 ${providerLabel} API Key，网页搜索已跳过`);
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  siteName?: string;
  publishedAt?: string;
  provider: 'tavily' | 'bocha';
}

export interface WebSearchTraceMeta {
  provider: 'tavily' | 'bocha' | 'unavailable';
  fallbackTriggered: boolean;
  preRerankCount: number;
  afterRerankCount: number;
  filteredCount: number;
  isWeakHit: boolean;
  unavailable: boolean;
  freshness?: string;
  retriedWithoutFreshness?: boolean;
  topic?: string;
}

/** URL 标准化：去 fragment、去常见 tracking 参数 */
function normalizeUrl(urlStr: string): string {
  try {
    const url = new URL(urlStr);
    // 去 fragment
    url.hash = '';
    // 去常见 tracking 参数
    const trackers = [
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
      'fbclid', 'gclid', 'msclkid', '__xts__', '__tn__',
    ];
    trackers.forEach((t) => url.searchParams.delete(t));
    return url.toString();
  } catch {
    return urlStr;
  }
}

/** 去重 URL 数组 */
function dedupeUrls(results: WebSearchResult[]): WebSearchResult[] {
  const seen = new Set<string>();
  return results.filter((r) => {
    const normalized = normalizeUrl(r.url);
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}

/** Tavily 结果归一化 */
function normalizeTavilyResult(item: any): WebSearchResult {
  return {
    title: item.title || '',
    url: item.url || '',
    snippet: item.content || item.snippet || '',
    siteName: item.title || '',
    publishedAt: item.published_date,
    provider: 'tavily',
  };
}

/** 博查结果归一化 */
function normalizeBochaResult(item: any): WebSearchResult {
  return {
    title: item.title || '',
    url: item.link || item.url || '',
    snippet: item.content || item.snippet || '',
    siteName: item.source || item.domain,
    publishedAt: item.date,
    provider: 'bocha',
  };
}

/** 使用 Tavily 进行搜索（直连 https://api.tavily.com） */
async function searchTavily(query: string, freshness?: string, topic?: string): Promise<WebSearchResult[]> {
  try {
    const key = await getKeychainKey('tavily', 'tavily_api_key');
    if (!key) {
      console.warn('[web] 无 Tavily API key，跳过搜索');
      warnMissingKeyOnce('Tavily');
      return [];
    }

    const url = 'https://api.tavily.com/search';
    const body: any = { query, max_results: 8 };
    // Tavily time_range 合法值就是 day/week/month/year，直接透传（'1d' 等写法会被 400 拒绝）
    if (freshness) body.time_range = freshness;
    // Tavily topic: general/news/finance，finance 返回权威行情源
    if (topic) body.topic = topic;

    const res = await appFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      console.warn(`[web] Tavily search failed: ${res.status}`);
      return [];
    }

    const data = await res.json() as any;
    return (data.results || []).map(normalizeTavilyResult);
  } catch (err) {
    console.warn('[web] Tavily search error:', err);
    return [];
  }
}

/** 使用博查进行搜索（直连 https://api.bochaai.com） */
async function searchBocha(query: string, freshness?: string): Promise<WebSearchResult[]> {
  try {
    const key = await getKeychainKey('bocha', 'bocha_api_key');
    if (!key) {
      console.warn('[web] 无博查 API key，跳过搜索');
      warnMissingKeyOnce('博查');
      return [];
    }

    const url = 'https://api.bochaai.com/v1/web-search';
    const body: any = { query, count: 8 };
    // 博查 freshness 合法值为 oneDay/oneWeek/oneMonth/oneYear/noLimit，需从工具枚举映射（裸传 'week' 会被拒）
    if (freshness) {
      const bochaFreshness: Record<string, string> = { day: 'oneDay', week: 'oneWeek', month: 'oneMonth', year: 'oneYear' };
      body.freshness = bochaFreshness[freshness] ?? 'noLimit';
    }

    const res = await appFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      console.warn(`[web] Bocha search failed: ${res.status}`);
      return [];
    }

    const data = await res.json() as any;
    return (data.results || []).map(normalizeBochaResult);
  } catch (err) {
    console.warn('[web] Bocha search error:', err);
    return [];
  }
}

/**
 * 精排 web 搜索结果，判弱命中。
 * @param query 查询
 * @param results 搜索结果
 * @returns { ranked: 精排后结果, isWeakHit: 弱命中判定, filteredCount: 过滤掉的低分数量 }
 */
async function rerankWebResults(query: string, results: WebSearchResult[]): Promise<{
  ranked: WebSearchResult[];
  isWeakHit: boolean;
  filteredCount: number;
}> {
  if (results.length === 0) {
    return { ranked: [], isWeakHit: true, filteredCount: 0 };
  }

  if (!isTauri()) {
    // 非 Tauri 环境不做 rerank
    return { ranked: results, isWeakHit: false, filteredCount: 0 };
  }

  try {
    const { rerankDocuments } = await import('./rerankService');
    const snippets = results.map((r) => r.snippet);
    const scores = await rerankDocuments(query, snippets);

    if (scores.length === 0 || scores.length !== results.length) {
      // rerank 失败或降级，按原顺序返回，不认为弱命中
      return { ranked: results, isWeakHit: false, filteredCount: 0 };
    }

    // 对应索引排序
    const withScores = results.map((r, i) => ({ result: r, score: scores[i] }));
    withScores.sort((a, b) => b.score - a.score);

    const thresholds = await getWebRerankThresholds();
    // Web 侧独立阈值键（默认值暂沿用 book 的 0.25/0.15，待 snippet 两组题标定后单独调）
    const t_low = thresholds.tLow;

    // 过滤低分（< t_low）
    const filtered = withScores.filter((x) => x.score >= t_low);
    const filteredCount = withScores.length - filtered.length;

    const isWeakHit = filtered.length === 0; // 全低分 → 弱命中
    const ranked = filtered.map((x) => x.result);

    return { ranked, isWeakHit, filteredCount };
  } catch (err) {
    console.warn('[web] rerank failed:', err);
    return { ranked: results, isWeakHit: false, filteredCount: 0 };
  }
}

/**
 * 联网检索是否可用（BEV-363）：两家供应商任一有 key 即可用。
 * webSearch 的 unavailable 要搜完才知道，而研究环需要在「排计划之前」就判定 ——
 * 让 Planner 排一批注定打不出去的联网检索，等于白烧一次模型调用。
 * 与上面两处 getKeychainKey 同文件，key 名不会各写一份而漂移。
 */
export async function isWebSearchAvailable(): Promise<boolean> {
  const [tavily, bocha] = await Promise.all([
    getKeychainKey('tavily', 'tavily_api_key'),
    getKeychainKey('bocha', 'bocha_api_key'),
  ]);
  return Boolean(tavily || bocha);
}

/**
 * 执行 web 搜索（支持语言路由、fallback、去重、rerank）。
 * @param query 查询文本
 * @param opts 选项
 * @returns { results, isWeakHit, unavailable, traceMeta }；unavailable 时 results 为空、isWeakHit=true
 */
export async function webSearch(
  query: string,
  opts?: { freshness?: 'day' | 'week' | 'month' | 'year'; topic?: 'general' | 'news' | 'finance' },
): Promise<{
  results: WebSearchResult[];
  isWeakHit: boolean;
  unavailable: boolean;
  traceMeta?: WebSearchTraceMeta;
}> {
  if (!query.trim()) return { results: [], isWeakHit: true, unavailable: false };

  const lang = detectQueryLang(query);
  // 语言路由：中文→博查主 + Tavily fallback；英文/其他→Tavily 主 + 博查 fallback。
  // topic='finance' 覆盖该默认路由——博查没有行情领域参数，中文行情题走博查正是
  // 矛盾行情数据的来源，finance 一律 Tavily 主。
  const forceTavilyPrimary = opts?.topic === 'finance';
  const tavilyPrimary = lang !== 'zh' || forceTavilyPrimary;
  const callTavily = (q: string, freshness?: string) => searchTavily(q, freshness, opts?.topic);
  const runChain = async (freshness?: string): Promise<{ results: WebSearchResult[]; fallbackTriggered: boolean }> => {
    const primary = tavilyPrimary ? callTavily : searchBocha;
    const secondary = tavilyPrimary ? searchBocha : callTavily;
    let chainResults = await primary(query, freshness);
    let fb = false;
    if (chainResults.length === 0) {
      fb = true;
      chainResults = await secondary(query, freshness);
    } else if (chainResults.length < 3) {
      fb = true;
      chainResults = chainResults.concat(await secondary(query, freshness));
    }
    return { results: chainResults, fallbackTriggered: fb };
  };

  let { results, fallbackTriggered } = await runChain(opts?.freshness);

  // 带 freshness 全空 → 去掉 freshness 重试一次：时效过滤可能过窄或参数被供应商拒绝，
  // 宁可给出不带时效约束的结果，也不把整条联网链路判死
  let retriedWithoutFreshness = false;
  if (results.length === 0 && opts?.freshness) {
    retriedWithoutFreshness = true;
    ({ results, fallbackTriggered } = await runChain(undefined));
  }

  let unavailable = false;
  let primaryProvider: 'tavily' | 'bocha' | 'unavailable' = tavilyPrimary ? 'tavily' : 'bocha';
  if (results.length === 0) {
    unavailable = true;
    primaryProvider = 'unavailable';
  }

  // 去重
  results = dedupeUrls(results);
  const preRerankCount = results.length;

  // rerank 并判弱命中
  const { ranked, isWeakHit, filteredCount } = await rerankWebResults(query, results);

  const traceMeta: WebSearchTraceMeta = {
    provider: primaryProvider,
    fallbackTriggered,
    preRerankCount,
    afterRerankCount: ranked.length,
    filteredCount,
    isWeakHit,
    unavailable,
    freshness: opts?.freshness,
    retriedWithoutFreshness: retriedWithoutFreshness || undefined,
    topic: opts?.topic,
  };

  return { results: ranked, isWeakHit, unavailable, traceMeta };
}

export type WebRerankResult = {
  ranked: WebSearchResult[];
  isWeakHit: boolean;
  filteredCount: number;
};
