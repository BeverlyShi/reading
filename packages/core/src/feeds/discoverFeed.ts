/**
 * feed/discoverFeed.ts — 用户贴什么都得能订阅。
 *
 * 先认平台（platformFeeds.ts：YouTube、Apple Podcasts、小宇宙），认不出再走四步。
 * 四步（技术方案 §5.5）：直链当 feed 试 → 当 HTML 找 `link[rel=alternate]` → 探常见路径 →
 * 都没有就 null（上层提示「没找到订阅地址」）。现成的发现库都是 Node 取向且自带 fetch，
 * 不如这几十行直白。
 *
 * favicon 只**返回地址不下载**：抓 blob 转 data URL 是入库侧的事（批 2 的订阅源管理页），
 * 发现阶段还没决定要不要这个源，不该先去拉一张图。
 */
import { feedFetch, type FetchImpl } from './config.js';
import { linkTags } from './dom.js';
import { parseFeed } from './parseFeed.js';
import { NOT_A_FEED, resolvePlatformFeed } from './platformFeeds.js';

/** 站点没写 link[rel=alternate] 时按顺序探这几个路径，命中即止。 */
const COMMON_PATHS = ['/feed', '/rss.xml', '/atom.xml', '/index.xml', '/feed.xml'];

export interface DiscoveredFeed {
  feedUrl: string;
  /** 平台那边已知的名字（如苹果播客节目名）；没有就用 feed 自报的标题 */
  title?: string;
  iconUrl?: string;
  /** 站点页面上声明了不止一个订阅地址时的全部候选（第一个就是 feedUrl）；只有一个时不给 */
  candidates?: Array<{ url: string; title?: string }>;
}


async function fetchText(url: string, fetchImpl: FetchImpl): Promise<{ text: string; contentType: string } | null> {
  try {
    const res = await fetchImpl(url, { headers: { 'User-Agent': 'Wenji/1.0' } });
    if (!res.ok) return null;
    return { text: await res.text(), contentType: res.headers.get('content-type') ?? '' };
  } catch {
    return null;
  }
}

/** 看着像 feed 吗：先信 Content-Type，再看正文开头（不少站点把 RSS 发成 text/plain）。 */
function looksLikeFeed(text: string, contentType: string): boolean {
  if (/xml|json/i.test(contentType)) return true;
  const head = text.trimStart().slice(0, 200).toLowerCase();
  return head.startsWith('{') || head.includes('<rss') || head.includes('<feed') || head.includes('<rdf:rdf');
}

function tryParse(text: string): boolean {
  try {
    parseFeed(text);
    return true;
  } catch {
    return false;
  }
}

function absolute(href: string, base: string): string | null {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

/** 从站点 HTML 里取 favicon 地址；没写 link[rel~=icon] 就兜底 /favicon.ico。 */
function findIcon(links: Array<Record<string, string>>, baseUrl: string): string | undefined {
  const rels = (link: Record<string, string>) => (link.rel ?? '').toLowerCase().split(/\s+/);
  const link = links.find(l => l.href && rels(l).includes('icon'));
  const resolved = link ? absolute(link.href, baseUrl) : absolute('/favicon.ico', baseUrl);
  return resolved ?? undefined;
}

/** 从站点 HTML 里取全部 feed 自动发现链接（按页面里的顺序、去重）。 */
function findAlternates(links: Array<Record<string, string>>, baseUrl: string): Array<{ url: string; title?: string }> {
  const out: Array<{ url: string; title?: string }> = [];
  for (const link of links) {
    if (!link.href || !(link.rel ?? '').toLowerCase().split(/\s+/).includes('alternate')) continue;
    if (!/rss|atom|json/i.test(link.type ?? '')) continue;
    const url = absolute(link.href, baseUrl);
    if (!url || out.some(item => item.url === url)) continue;
    const title = link.title?.trim();
    out.push({ url, ...(title ? { title } : {}) });
  }
  return out;
}

export async function discoverFeed(
  url: string,
  fetchImpl: FetchImpl = feedFetch,
): Promise<DiscoveredFeed | null> {
  // ⓪ 平台链接（YouTube / Apple Podcasts / 小宇宙）：直接换成订阅地址；认出了但取不到会抛带原因的错
  const platform = await resolvePlatformFeed(url, fetchImpl);
  if (platform === NOT_A_FEED) return null;
  if (platform) return platform;

  const first = await fetchText(url, fetchImpl);

  // ① 贴进来的就是 feed
  if (first && looksLikeFeed(first.text, first.contentType) && tryParse(first.text)) {
    return { feedUrl: url };
  }

  // ② 当页面看：找 <link rel="alternate">
  let iconUrl: string | undefined;
  if (first) {
    const links = linkTags(first.text);
    iconUrl = findIcon(links, url);
    const alternates = findAlternates(links, url);
    if (alternates.length) {
      return { feedUrl: alternates[0].url, iconUrl, ...(alternates.length > 1 ? { candidates: alternates } : {}) };
    }
  }

  // ③ 常见路径挨个探
  for (const path of COMMON_PATHS) {
    const candidate = absolute(path, url);
    if (!candidate) break;
    const probed = await fetchText(candidate, fetchImpl);
    if (probed && tryParse(probed.text)) return { feedUrl: candidate, iconUrl };
  }

  // ④ 没找到
  return null;
}
