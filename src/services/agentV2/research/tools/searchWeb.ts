/**
 * research/tools/searchWeb.ts — 联网检索适配（BEV-363）
 *
 * 只做「搜」。补正文（readWebpage）刻意不放在这里：搜回来的十条里通常只有一两条
 * 会被 Supervisor 采信为证据，在检索阶段逐条抓全文等于为九条不会用的结果付钱。
 * 取 excerpt 挪到证据登记时按需进行（见 research/evidenceFactory.ts）。
 */

import { webSearch, type WebSearchResult } from '../../../webSearchService';
import type { NormalizedSearchResult, SearchAction } from '../../protocol';
import { webResultRef } from './resultRef';

export interface WebSearchDeps {
  webSearch: (
    query: string, opts?: { freshness?: SearchAction['freshness'] },
  ) => Promise<{ results: WebSearchResult[]; isWeakHit: boolean; unavailable: boolean }>;
}

export interface WebSearchOutcome {
  results: NormalizedSearchResult[];
  /** 供上层区分「搜过但没料」与「这条腿断了」——后者不该继续排联网动作 */
  unavailable: boolean;
}

function toResult(hit: WebSearchResult, action: SearchAction): NormalizedSearchResult {
  return {
    resultRef: webResultRef(hit.url),
    actionId: action.actionId,
    questionId: action.questionId,
    source: 'web',
    title: hit.title,
    snippet: hit.snippet,
    // web 结果拼 WebEvidence 只需 url/title/accessedAt，恒可引用
    citable: true,
    web: {
      url: hit.url,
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
  const { results, unavailable } = await run(
    action.query,
    action.freshness ? { freshness: action.freshness } : undefined,
  );
  const seen = new Set<string>();
  const normalized: NormalizedSearchResult[] = [];
  for (const hit of results) {
    const result = toResult(hit, action);
    if (seen.has(result.resultRef)) continue;
    seen.add(result.resultRef);
    normalized.push(result);
  }
  return { results: normalized, unavailable };
}
