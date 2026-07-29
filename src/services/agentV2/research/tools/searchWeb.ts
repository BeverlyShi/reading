/**
 * research/tools/searchWeb.ts — 联网检索适配（BEV-363）
 *
 * 只做「搜」。补正文（readWebpage）刻意不放在这里：搜回来的十条里通常只有一两条
 * 会被 Supervisor 采信为证据，在检索阶段逐条抓全文等于为九条不会用的结果付钱。
 * 取 excerpt 挪到证据登记时按需进行（见 research/evidenceFactory.ts）。
 */

import { webSearch, type WebSearchResult, type WebSearchTraceMeta } from '../../../webSearchService';
import { traceWebSearch } from '../../../aiChatTrace';
import type { NormalizedSearchResult, SearchAction } from '../../protocol';
import { webResultRef } from './resultRef';

export interface WebSearchDeps {
  webSearch: (
    query: string, opts?: { freshness?: SearchAction['freshness']; topic?: SearchAction['topic'] },
  ) => Promise<{
    results: WebSearchResult[];
    isWeakHit: boolean;
    unavailable: boolean;
    traceMeta?: WebSearchTraceMeta;
  }>;
}

export interface WebSearchOutcome {
  results: NormalizedSearchResult[];
  /** 供上层区分「搜过但没料」与「这条腿断了」——后者不该继续排联网动作 */
  unavailable: boolean;
}

/**
 * 供应商缺字段时 webSearchService 归一成空串（`item.title || ''`、`item.url || ''`），
 * 而 WebEvidence.url / .title 都是协议必填的非空串。不在这里挡住，空串会一路流进
 * Evidence Ledger，直到整轮研究跑完、预算烧光，才被 assertResearchPhaseResult 拦下。
 *
 * url 为空的命中直接丢弃：它既拼不出可复算的 resultRef，也无法被引用，留着只会占
 * Supervisor 的上下文。title 为空则退回用 url 当显示名——出处仍然是真的，不算编造。
 */
function toResult(hit: WebSearchResult, action: SearchAction): NormalizedSearchResult | null {
  const url = hit.url.trim();
  if (!url) return null;
  return {
    resultRef: webResultRef(url),
    actionId: action.actionId,
    questionId: action.questionId,
    source: 'web',
    title: hit.title.trim() || url,
    snippet: hit.snippet,
    // url 已确保非空、title 已有兜底，此时才真的恒可引用
    citable: true,
    web: {
      url,
      ...(hit.siteName ? { publisher: hit.siteName } : {}),
      ...(hit.publishedAt ? { publishedAt: hit.publishedAt } : {}),
    },
  };
}

export async function searchWeb(
  action: SearchAction,
  deps: Partial<WebSearchDeps> = {},
): Promise<WebSearchOutcome> {
  const run = deps.webSearch ?? webSearch;
  const opts = (action.freshness || action.topic)
    ? { ...(action.freshness ? { freshness: action.freshness } : {}), ...(action.topic ? { topic: action.topic } : {}) }
    : undefined;
  const { results, unavailable, isWeakHit, traceMeta } = await run(action.query, opts);
  // BEV-366：细粒度联网检索 trace，口径与 V1 aiChatTools 一致
  if (traceMeta) {
    traceWebSearch({ query: action.query, ...traceMeta });
  } else {
    traceWebSearch({
      query: action.query,
      provider: unavailable ? 'unavailable' : 'tavily',
      fallbackTriggered: false,
      preRerankCount: results.length,
      afterRerankCount: results.length,
      filteredCount: 0,
      isWeakHit: isWeakHit ?? false,
      unavailable,
    });
  }
  const seen = new Set<string>();
  const normalized: NormalizedSearchResult[] = [];
  for (const hit of results) {
    const result = toResult(hit, action);
    if (!result) continue;
    if (seen.has(result.resultRef)) continue;
    seen.add(result.resultRef);
    normalized.push(result);
  }
  return { results: normalized, unavailable };
}
