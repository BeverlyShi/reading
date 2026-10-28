/**
 * 标准 RSS / Fireside 单集适配器（BEV-250）。
 *
 * 「做一个通吃一批」：Fireside / Anchor / 自建站等把音频直链明文放在 RSS `<enclosure>` 里。
 * 两种入参：
 *  ① 单集页面（如晚点 `podcast.latepost.com/169`）：抓页面 → 找 `<link type=application/rss+xml>`
 *     → 拉 RSS → 用页面 URL 匹配对应 `<item>`。
 *  ② 直接 RSS feed 链接（`.../rss`、`.../feed`）：取最新一期（best-effort，单集导入语义下少见）。
 *
 * 实测晚点：mp3 经 302 跳 media24.fireside.fm，终点 200 audio/mpeg；故下载/喂 ASR 前需跟随重定向
 * （由 Rust 下载侧 / DashScope 取数侧处理）。
 *
 * 平台白名单按需增长——每加一个 vanity 域名/平台多一条，呼应 issue 的「适配器插槽」。
 */
import type { PodcastAdapter, ResolvedEpisode } from './types';
import { fetchText, fetchImageAsBase64, htmlToPlainText, parseDurationToMs } from './util';

/** 已知 Fireside 托管的自定义域名（非 *.fireside.fm，靠 host 命中分流）。 */
const KNOWN_FIRESIDE_HOSTS = new Set(['podcast.latepost.com']);

function isFeedUrl(pathname: string): boolean {
  return /\/(rss|feed)\/?$/i.test(pathname);
}

function matchUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (/(^|\.)fireside\.fm$/.test(host)) return true;
    if (KNOWN_FIRESIDE_HOSTS.has(host)) return true;
    if (isFeedUrl(u.pathname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('RSS_PARSE_FAILED');
  return doc;
}

/** 从单集页面 HTML 找 RSS feed 链接；找不到则回退 `${origin}/rss`。 */
function findRssLink(html: string, pageUrl: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const link = doc.querySelector('link[type="application/rss+xml"]') as HTMLLinkElement | null;
  const href = link?.getAttribute('href');
  if (href) return new URL(href, pageUrl).toString();
  return new URL('/rss', pageUrl).toString();
}

function normPath(u: string): string {
  try {
    return new URL(u).pathname.replace(/\/$/, '');
  } catch {
    return u;
  }
}

/** 从 RSS 选 item：有 episodePageUrl 则按 `<link>` 路径匹配，否则取第一个（最新一期）。 */
export function pickItem(doc: Document, episodePageUrl: string | null): Element {
  const items = Array.from(doc.getElementsByTagName('item'));
  if (!items.length) throw new Error('RSS_NO_ITEMS');
  if (!episodePageUrl) return items[0];
  const target = normPath(episodePageUrl);
  const hit = items.find(it => {
    const link = it.getElementsByTagName('link')[0]?.textContent ?? '';
    return normPath(link) === target;
  });
  if (!hit) throw new Error('RSS_EPISODE_NOT_FOUND');
  return hit;
}

function childText(el: Element | Document, tag: string): string | null {
  return el.getElementsByTagName(tag)[0]?.textContent?.trim() ?? null;
}

/** 单集简介（show notes）：content:encoded 最全，其次 description、itunes:summary；HTML 转纯文本保留换行 */
function itemDescription(item: Element): string | undefined {
  for (const tag of ['content:encoded', 'description', 'itunes:summary']) {
    const raw = childText(item, tag);
    const text = raw ? htmlToPlainText(raw) : '';
    if (text) return text;
  }
  return undefined;
}

/** RSS 里选中的那一期 → 单集元数据（enclosure 即音频直链）。通用探测（generic.ts）也走这里 */
export async function episodeFromRssItem(doc: Document, item: Element, episodeUrl: string): Promise<ResolvedEpisode> {
  const enclosure = item.getElementsByTagName('enclosure')[0];
  const audioUrl = enclosure?.getAttribute('url') ?? '';
  if (!audioUrl) throw new Error('RSS_ENCLOSURE_NOT_FOUND');

  const title = childText(item, 'title') ?? '未命名单集'; // i18n-exception: 缺省标题写进资料库
  const podcastName = childText(doc.querySelector('channel') ?? doc, 'title') ?? 'Podcast';
  const durationMs = parseDurationToMs(childText(item, 'itunes:duration'));

  // 封面：优先 item 级 <itunes:image href>，回退频道级 <image><url> / <itunes:image>
  const itemImg = item.getElementsByTagName('itunes:image')[0]?.getAttribute('href');
  const channel = doc.querySelector('channel');
  const channelImg =
    channel?.getElementsByTagName('itunes:image')[0]?.getAttribute('href') ??
    childText(channel ?? doc, 'url');
  const coverData = await fetchImageAsBase64(itemImg ?? channelImg);

  return { episodeUrl, audioUrl, title, podcastName, durationMs, coverData, description: itemDescription(item) };
}

export const firesideRssAdapter: PodcastAdapter = {
  id: 'fireside-rss',
  match: matchUrl,

  async resolve(url: string): Promise<ResolvedEpisode> {
    const u = new URL(url);
    let rssUrl: string;
    let episodePageUrl: string | null;
    if (isFeedUrl(u.pathname)) {
      rssUrl = url;
      episodePageUrl = null;
    } else {
      const html = await fetchText(url);
      rssUrl = findRssLink(html, url);
      episodePageUrl = url;
    }

    const doc = parseXml(await fetchText(rssUrl));
    const item = pickItem(doc, episodePageUrl);
    return episodeFromRssItem(doc, item, episodePageUrl ?? url);
  },
};
