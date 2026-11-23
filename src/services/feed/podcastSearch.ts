/**
 * feed/podcastSearch.ts — 「添加订阅源」里按节目名搜播客（苹果 iTunes 搜索接口，不用 key）。
 *
 * 同时搜中国区和美国区：中文节目多在 cn、英文节目多在 us，两区结果按 feedUrl 去重合并（cn 在前）。
 * 没有 feedUrl 的（苹果独家）订不了，直接丢掉。某一区失败不影响另一区；两区都失败就是空结果——
 * 面板上这一组不出现，不弹报错。请求走 appFetch，和拉取订阅源一致。
 */
import { appFetch } from '../httpClient';

/** 每区取多少条 */
const PER_REGION = 25;
/** 合并后最多给面板多少条 */
const MAX_RESULTS = 20;
const REGIONS = ['cn', 'us'] as const;

export interface PodcastSearchResult {
  feedUrl: string;
  title: string;
  author: string;
  artworkUrl: string | null;
  genre: string | null;
  /** 集数（苹果给的 trackCount）；没给为 null */
  episodeCount: number | null;
}

interface ITunesPodcast {
  feedUrl?: string;
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  artworkUrl100?: string;
  artworkUrl600?: string;
  artworkUrl60?: string;
  primaryGenreName?: string;
  trackCount?: number;
}

export function podcastSearchUrl(term: string, country: string): string {
  const params = new URLSearchParams({
    media: 'podcast',
    entity: 'podcast',
    limit: String(PER_REGION),
    country,
    term,
  });
  return `https://itunes.apple.com/search?${params.toString()}`;
}

function toResult(raw: ITunesPodcast): PodcastSearchResult | null {
  const feedUrl = raw.feedUrl?.trim();
  if (!feedUrl || !/^https?:\/\//i.test(feedUrl)) return null;
  const title = (raw.collectionName ?? raw.trackName ?? '').trim();
  if (!title) return null;
  return {
    feedUrl,
    title,
    author: raw.artistName?.trim() ?? '',
    artworkUrl: raw.artworkUrl100 ?? raw.artworkUrl600 ?? raw.artworkUrl60 ?? null,
    genre: raw.primaryGenreName?.trim() || null,
    episodeCount: typeof raw.trackCount === 'number' && raw.trackCount > 0 ? raw.trackCount : null,
  };
}

/** 同一档节目两区给的 feedUrl 偶尔只差协议或末尾斜杠 */
function feedKey(url: string): string {
  return url.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
}

async function searchRegion(term: string, country: string, fetchImpl: typeof appFetch, signal?: AbortSignal): Promise<PodcastSearchResult[]> {
  const res = await fetchImpl(podcastSearchUrl(term, country), signal ? { signal } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as { results?: ITunesPodcast[] };
  return (data.results ?? []).map(toResult).filter((r): r is PodcastSearchResult => r !== null);
}

export async function searchPodcasts(
  term: string,
  deps: { fetchImpl?: typeof appFetch; signal?: AbortSignal } = {},
): Promise<PodcastSearchResult[]> {
  const q = term.trim();
  if (!q) return [];
  const fetchImpl = deps.fetchImpl ?? appFetch;
  const settled = await Promise.allSettled(REGIONS.map(region => searchRegion(q, region, fetchImpl, deps.signal)));
  const seen = new Set<string>();
  const merged: PodcastSearchResult[] = [];
  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue;
    for (const result of outcome.value) {
      const key = feedKey(result.feedUrl);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(result);
    }
  }
  return merged.slice(0, MAX_RESULTS);
}
