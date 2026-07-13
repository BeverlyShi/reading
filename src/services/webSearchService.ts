/**
 * webSearchService.ts — 联网搜索服务（BEV-329）
 * 支持 Tavily（英文主）和博查（中文主）两家供应商，直连官方 API，带 fallback 和 rerank 弱命中判定。
 */

import { appFetch } from './httpClient';
import { detectQueryLang, getWebRerankThresholds } from './rerankService';
import { isTauri } from './env';
import { getKeychainKey } from './apiKeyStore';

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
async function searchTavily(query: string, freshness?: string): Promise<WebSearchResult[]> {
  try {
    const key = await getKeychainKey('tavily', 'tavily_api_key');
    if (!key) {
      console.warn('[web] 无 Tavily API key，跳过搜索');
      return [];
    }

    const url = 'https://api.tavily.com/search';
    const body: any = { query, max_results: 8 };
    if (freshness) {
      body.time_range = freshness === 'day' ? '1d' : freshness === 'week' ? '1w' : freshness === 'month' ? '1m' : '1y';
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
      return [];
    }

    const url = 'https://api.bochaai.com/v1/web-search';
    const body: any = { query, count: 8 };
    if (freshness) body.freshness = freshness;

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
 * 执行 web 搜索（支持语言路由、fallback、去重、rerank）。
 * @param query 查询文本
 * @param opts 选项
 * @returns { results, isWeakHit, unavailable, traceMeta }；unavailable 时 results 为空、isWeakHit=true
 */
export async function webSearch(
  query: string,
  opts?: { freshness?: 'day' | 'week' | 'month' | 'year' },
): Promise<{
  results: WebSearchResult[];
  isWeakHit: boolean;
  unavailable: boolean;
  traceMeta?: WebSearchTraceMeta;
}> {
  if (!query.trim()) return { results: [], isWeakHit: true, unavailable: false };

  const lang = detectQueryLang(query);
  let results: WebSearchResult[] = [];
  let fallbackTriggered = false;
  let unavailable = false;
  let primaryProvider: 'tavily' | 'bocha' | 'unavailable' = lang === 'zh' ? 'bocha' : 'tavily';

  if (lang === 'zh') {
    // 中文：博查主 + Tavily fallback
    results = await searchBocha(query, opts?.freshness);
    if (results.length === 0) {
      // 博查返回空，尝试 fallback
      fallbackTriggered = true;
      const tavilyResults = await searchTavily(query, opts?.freshness);
      results = tavilyResults;
      if (results.length === 0) {
        unavailable = true;
        primaryProvider = 'unavailable';
      }
    } else if (results.length < 3) {
      fallbackTriggered = true;
      const tavilyResults = await searchTavily(query, opts?.freshness);
      results = results.concat(tavilyResults);
    }
  } else {
    // 英文/其他：Tavily 主 + 博查 fallback
    results = await searchTavily(query, opts?.freshness);
    if (results.length === 0) {
      fallbackTriggered = true;
      const bochaResults = await searchBocha(query, opts?.freshness);
      results = bochaResults;
      if (results.length === 0) {
        unavailable = true;
        primaryProvider = 'unavailable';
      }
    } else if (results.length < 3) {
      fallbackTriggered = true;
      const bochaResults = await searchBocha(query, opts?.freshness);
      results = results.concat(bochaResults);
    }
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
  };

  return { results: ranked, isWeakHit, unavailable, traceMeta };
}

export type WebRerankResult = {
  ranked: WebSearchResult[];
  isWeakHit: boolean;
  filteredCount: number;
};
