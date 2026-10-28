/**
 * 通用探测适配器：不按网站名判断，「能拿到媒体文件就是音视频，拿不到就是网页」（PRD 5.1）。
 *
 * 排在已知适配器（小宇宙、Fireside 系）之后。match 对任何 http(s) 链接都成立，所以不能靠它
 * 做「仅 URL 判定」——isPodcastUrl 只问已知适配器，通用这条由导入时联网探测（probeMediaEpisode）决定。
 *
 * 探测顺序：
 *  ① 页面里的媒体标签：`<audio src>` / `<audio><source src>` / `<video src>` / `<video><source src>`，
 *     一个元素算一个候选（同一元素里多个 <source> 是同一段的不同格式）；
 *  ② 页面上没有媒体标签：`<link rel=alternate type=application/rss+xml>` → RSS 里按页面路径匹配本集 → enclosure。
 * **恰好一个候选**才当音视频；零个或多个都返回 null（调用方回落文章导入，多个让用户挑的界面还没做）。
 */
import type { PodcastAdapter, ResolvedEpisode } from './types';
import { fetchText, fetchImageAsBase64, htmlToPlainText } from './util';
import { episodeFromRssItem, parseXml, pickItem } from './firesideRss';

/** 探测整体超时：探测失败只会回落文章导入，不值得让用户多等 */
const PROBE_TIMEOUT_MS = 10_000;

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function abs(href: string | null | undefined, base: string): string | null {
  if (!href || !href.trim() || href.startsWith('blob:') || href.startsWith('data:')) return null;
  try {
    return new URL(href.trim(), base).toString();
  } catch {
    return null;
  }
}

function meta(doc: Document, key: string): string | null {
  const el = doc.querySelector(`meta[property="${key}"], meta[name="${key}"]`);
  const v = el?.getAttribute('content')?.trim();
  return v || null;
}

/** 页面上的媒体标签 → 去重后的直链（一个元素取自身 src，没有就取第一个 <source>） */
function mediaCandidates(doc: Document, pageUrl: string): string[] {
  const urls = new Set<string>();
  doc.querySelectorAll('audio, video').forEach(el => {
    const src = abs(el.getAttribute('src'), pageUrl)
      ?? abs(el.querySelector('source[src]')?.getAttribute('src'), pageUrl);
    if (src) urls.add(src);
  });
  return [...urls];
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

async function episodeFromMediaTag(doc: Document, pageUrl: string, audioUrl: string): Promise<ResolvedEpisode> {
  const title = meta(doc, 'og:title') ?? doc.querySelector('title')?.textContent?.trim() ?? '未命名单集'; // i18n-exception: 缺省标题写进资料库
  const podcastName = meta(doc, 'og:site_name') ?? (hostOf(pageUrl) || 'Podcast');
  const rawDesc = meta(doc, 'og:description') ?? meta(doc, 'description');
  const description = rawDesc ? htmlToPlainText(rawDesc) || undefined : undefined;
  const coverData = await fetchImageAsBase64(meta(doc, 'og:image'));
  return { episodeUrl: pageUrl, audioUrl, title, podcastName, coverData, description };
}

async function probe(url: string): Promise<ResolvedEpisode | null> {
  const html = await fetchText(url);
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const media = mediaCandidates(doc, url);
  if (media.length === 1) return episodeFromMediaTag(doc, url, media[0]);
  if (media.length > 1) return null;

  const rssHref = doc.querySelector('link[rel~="alternate"][type="application/rss+xml"]')?.getAttribute('href');
  const rssUrl = abs(rssHref, url);
  if (!rssUrl) return null;
  const rss = parseXml(await fetchText(rssUrl));
  let item: Element;
  try {
    item = pickItem(rss, url); // 按页面路径匹配本集；对不上（频道首页之类）就不算候选
  } catch {
    return null;
  }
  if (!item.getElementsByTagName('enclosure')[0]?.getAttribute('url')) return null;
  return episodeFromRssItem(rss, item, url);
}

/**
 * 联网探测一个链接是不是单集音视频：恰好一个媒体候选返回单集元数据，否则（零个 / 多个 / 抓取失败 / 超时）返回 null。
 * 从不抛错——探测失败只意味着「当网页导入」。
 */
export async function probeMediaEpisode(url: string): Promise<ResolvedEpisode | null> {
  if (!isHttpUrl(url)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probe(url),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS); }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const genericAdapter: PodcastAdapter = {
  id: 'generic',
  match: isHttpUrl,

  async resolve(url: string): Promise<ResolvedEpisode> {
    const episode = await probeMediaEpisode(url);
    if (!episode) throw new Error('NOT_A_PODCAST');
    return episode;
  },
};
