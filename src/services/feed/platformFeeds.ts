/**
 * feed/platformFeeds.ts — 认出几个不发 RSS 链接的平台，统一换成能订的 RSS 地址。
 *
 * 排在 discoverFeed 那四步前面：认出来就直接给订阅地址，认不出来（返回 null）照旧走四步。
 *   - YouTube：播放列表 → 官方播放列表 feed；频道（/channel/UC…、@handle、/c/、/user/）→ 频道的
 *     「长视频」列表 feed（UULF + 频道 ID 去掉 UC），Shorts 不会挤掉正片。单个视频链接不当订阅源。
 *   - Apple Podcasts 节目页：iTunes lookup 接口拿节目自己的 RSS（feedUrl）。
 *   - 小宇宙节目页：页面数据里没有公开 RSS，订阅地址就存节目页本身，拉取时由 fetchFeedDocument
 *     现抓页面、从 `__NEXT_DATA__` 拼出一份 ParsedFeed（单集 link 指向小宇宙单集页，收进主题直接
 *     走现有的小宇宙单集适配器）。
 *
 * 认出了平台但取不到（频道页找不到频道 ID、苹果独家节目、小宇宙改版）一律抛带原因的 Error，
 * 不静默返回空——用户贴的链接明明是对的，该知道为什么订不上。
 */
import i18n from '@/i18n';
import { appFetch } from '../httpClient';
import { getYouTubeVideoId } from '../youtube';
import { makeItem, parseFeed } from './parseFeed';
import { resolveFeedUrl } from './rsshub';
import type { ParsedFeed, ParsedItem } from './types';

type FetchImpl = typeof appFetch;

/** 平台页面（YouTube、小宇宙）按浏览器 UA 去抓，不少页面对陌生 UA 给的是精简版。 */
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** 认出了平台但取不到：消息就是给用户看的原因（预览面板据此直接显示，不笼统说「没找到」） */
export class PlatformFeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlatformFeedError';
  }
}

export interface PlatformFeed {
  feedUrl: string;
  /** 平台那边已知的节目 / 频道名（苹果 lookup 给的节目名）；没有就由 feed 自报 */
  title?: string;
}

/** 认出来但是单个视频：不当订阅源（上层按「没找到订阅地址」处理，引导导入为资料） */
export const NOT_A_FEED = 'not-a-feed' as const;

export type PlatformResult = PlatformFeed | typeof NOT_A_FEED | null;

function parseUrl(input: string): URL | null {
  try {
    const u = new URL(input);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

async function fetchPage(url: string, fetchImpl: FetchImpl): Promise<string> {
  const res = await fetchImpl(url, { headers: { 'User-Agent': BROWSER_UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// ── YouTube ──────────────────────────────────────────────────────────────────

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const CHANNEL_ID = /^UC[\w-]{22}$/;
/** 不是频道的一级路径：看到它们就别当频道页去抓 */
const NON_CHANNEL_PATHS = new Set(['watch', 'shorts', 'playlist', 'results', 'feed', 'feeds', 'embed', 'live', 'hashtag', 'premium', 'account', 'gaming']);

/** 播放列表 ID：mix（RD…）、稍后观看（WL）、点赞（LL）没有公开 feed，不算 */
function publicPlaylistId(u: URL): string | null {
  const list = u.searchParams.get('list')?.trim();
  if (!list || /^RD/.test(list) || list === 'WL' || list === 'LL') return null;
  return /^[\w-]+$/.test(list) ? list : null;
}

export function youtubePlaylistFeed(playlistId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId}`;
}

/** 频道 → 长视频列表的 feed：UULF + 频道 ID 去掉开头的 UC */
export function youtubeChannelFeed(channelId: string): string {
  return youtubePlaylistFeed(`UULF${channelId.slice(2)}`);
}

/** 频道页 HTML 里找频道 ID：canonical → externalId → channelId（越往后越容易认错，只作兜底） */
export function extractYouTubeChannelId(html: string): string | null {
  const patterns = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["'][^"']*\/channel\/(UC[\w-]{22})/i,
    /<link[^>]+href=["'][^"']*\/channel\/(UC[\w-]{22})["'][^>]+rel=["']canonical["']/i,
    /"externalId"\s*:\s*"(UC[\w-]{22})"/,
    /"channelId"\s*:\s*"(UC[\w-]{22})"/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) return m[1];
  }
  return null;
}

async function resolveYouTube(u: URL, fetchImpl: FetchImpl): Promise<PlatformResult> {
  const segments = u.pathname.split('/').filter(Boolean);
  const first = segments[0] ?? '';

  // 已经是 feed 地址：交给原来的四步（直链那步当场命中）
  if (first === 'feeds') return null;

  const playlistId = publicPlaylistId(u);
  if (playlistId && (first === 'playlist' || first === 'watch')) {
    return { feedUrl: youtubePlaylistFeed(playlistId) };
  }
  // 单个视频（含 Shorts）：不当订阅源
  if (getYouTubeVideoId(u.toString()) || first === 'watch' || first === 'shorts') return NOT_A_FEED;

  if (first === 'channel' && segments[1] && CHANNEL_ID.test(segments[1])) {
    return { feedUrl: youtubeChannelFeed(segments[1]) };
  }

  const isChannelPage = first.startsWith('@') || first === 'c' || first === 'user'
    || (!!first && !NON_CHANNEL_PATHS.has(first));
  if (!isChannelPage) return null;

  // 只抓频道首页（/@x/videos 这类子页也归到频道本身）
  const base = first.startsWith('@') || !['c', 'user', 'channel'].includes(first)
    ? `/${first}`
    : `/${first}/${segments[1] ?? ''}`;
  let html: string;
  try {
    html = await fetchPage(`https://www.youtube.com${base}`, fetchImpl);
  } catch (e) {
    throw new PlatformFeedError(i18n.t('feeds:errors.youtubeChannelFailed', { reason: e instanceof Error ? e.message : String(e) }));
  }
  const channelId = extractYouTubeChannelId(html);
  if (!channelId) throw new PlatformFeedError(i18n.t('feeds:errors.youtubeChannelNotFound'));
  return { feedUrl: youtubeChannelFeed(channelId) };
}

// ── Apple Podcasts ──────────────────────────────────────────────────────────

function applePodcastId(u: URL): string | null {
  const host = u.hostname.toLowerCase();
  if (host !== 'podcasts.apple.com' && host !== 'itunes.apple.com') return null;
  if (host === 'itunes.apple.com' && !/\/podcast\//.test(u.pathname)) return null;
  return u.pathname.match(/\/id(\d+)/)?.[1] ?? null;
}

interface ITunesLookup {
  results?: Array<{ feedUrl?: string; collectionName?: string; kind?: string; wrapperType?: string }>;
}

async function resolveApplePodcast(id: string, fetchImpl: FetchImpl): Promise<PlatformFeed> {
  let data: ITunesLookup;
  try {
    const res = await fetchImpl(`https://itunes.apple.com/lookup?id=${id}&entity=podcast`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json() as ITunesLookup;
  } catch (e) {
    throw new PlatformFeedError(i18n.t('feeds:errors.appleLookupFailed', { reason: e instanceof Error ? e.message : String(e) }));
  }
  const hit = data.results?.find(r => typeof r.feedUrl === 'string' && r.feedUrl.trim());
  if (!hit?.feedUrl) throw new PlatformFeedError(i18n.t('feeds:errors.appleNoFeed'));
  return { feedUrl: hit.feedUrl.trim(), ...(hit.collectionName ? { title: hit.collectionName } : {}) };
}

// ── 小宇宙 ──────────────────────────────────────────────────────────────────

const XYZ_PODCAST_PATH = /^\/podcast\/([a-z0-9]+)\/?$/i;

/** 是不是小宇宙节目页（订阅地址存的就是它，拉取时走专门分支） */
export function isXiaoyuzhouPodcastUrl(url: string): boolean {
  const u = parseUrl(url);
  return !!u && /(^|\.)xiaoyuzhoufm\.com$/i.test(u.hostname) && XYZ_PODCAST_PATH.test(u.pathname);
}

/** 节目页统一成 https://www.xiaoyuzhoufm.com/podcast/<pid>：同一档节目贴法不同也只订一次 */
function canonicalXiaoyuzhouPodcastUrl(u: URL): string {
  const pid = u.pathname.match(XYZ_PODCAST_PATH)![1];
  return `https://www.xiaoyuzhoufm.com/podcast/${pid}`;
}

interface XyzEpisodeSummary {
  eid?: string;
  title?: string;
  description?: string;
  shownotes?: string | null;
  pubDate?: string;
  enclosure?: { url?: string };
  media?: { source?: { url?: string } };
  isPrivateMedia?: boolean;
  payType?: string;
}

interface XyzPodcast {
  pid?: string;
  title?: string;
  author?: string;
  episodes?: XyzEpisodeSummary[];
  /** 有的节目会带自己的公开 RSS（字段名没有定论，几个常见写法都看一眼） */
  rssUrl?: string;
  rss?: string;
  feedUrl?: string;
}

function extractXiaoyuzhouPodcast(html: string): XyzPodcast | null {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    const podcast = JSON.parse(m[1])?.props?.pageProps?.podcast;
    return podcast && typeof podcast === 'object' ? podcast as XyzPodcast : null;
  } catch {
    return null;
  }
}

function publicRssOf(podcast: XyzPodcast): string | null {
  for (const value of [podcast.rssUrl, podcast.feedUrl, podcast.rss]) {
    if (typeof value === 'string' && parseUrl(value.trim())) return value.trim();
  }
  return null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 纯文本简介 → 段落 HTML（按空行 / 换行分段） */
export function plainTextToParagraphs(text: string): string {
  return text.split(/\n+/).map(line => line.trim()).filter(Boolean)
    .map(line => `<p>${escapeHtml(line)}</p>`).join('');
}

/** 小宇宙节目页 HTML → ParsedFeed（单集 link 指向单集页，条目构造与 RSS 共用 parseFeed 的 makeItem） */
export function parseXiaoyuzhouPodcastPage(html: string, pageUrl: string): ParsedFeed {
  const podcast = extractXiaoyuzhouPodcast(html);
  if (!podcast || !Array.isArray(podcast.episodes)) throw new PlatformFeedError(i18n.t('feeds:errors.xiaoyuzhouParseFailed'));
  const title = podcast.title?.trim() || podcast.author?.trim() || '小宇宙'; // i18n-exception: 平台名（品牌），写进数据库
  const items: ParsedItem[] = [];
  for (const ep of podcast.episodes) {
    if (!ep?.eid) continue;
    const notes = ep.shownotes?.trim()
      ? ep.shownotes
      : ep.description?.trim() ? plainTextToParagraphs(ep.description) : null;
    items.push(makeItem({
      guid: `xiaoyuzhou:${ep.eid}`,
      title: ep.title,
      link: `https://www.xiaoyuzhoufm.com/episode/${ep.eid}`,
      summarySource: ep.description ?? null,
      contentHtml: notes,
      published: ep.pubDate ?? null,
    }));
  }
  return { title, siteUrl: pageUrl, items };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 认平台：认出来返回订阅地址（或 NOT_A_FEED），认不出来返回 null 交给原来的发现四步。
 * 认出了但取不到时抛带原因的 Error。
 */
export async function resolvePlatformFeed(input: string, fetchImpl: FetchImpl = appFetch): Promise<PlatformResult> {
  const u = parseUrl(input);
  if (!u) return null;
  const host = u.hostname.toLowerCase();

  if (YT_HOSTS.has(host) || host === 'youtu.be') {
    if (host === 'youtu.be') return NOT_A_FEED;
    return resolveYouTube(u, fetchImpl);
  }

  const appleId = applePodcastId(u);
  if (appleId) return resolveApplePodcast(appleId, fetchImpl);

  if (isXiaoyuzhouPodcastUrl(u.toString())) {
    const pageUrl = canonicalXiaoyuzhouPodcastUrl(u);
    let html: string;
    try {
      html = await fetchPage(pageUrl, fetchImpl);
    } catch (e) {
      throw new PlatformFeedError(i18n.t('feeds:errors.xiaoyuzhouFetchFailed', { reason: e instanceof Error ? e.message : String(e) }));
    }
    const podcast = extractXiaoyuzhouPodcast(html);
    if (!podcast) throw new PlatformFeedError(i18n.t('feeds:errors.xiaoyuzhouParseFailed'));
    const rss = publicRssOf(podcast);
    if (rss) return { feedUrl: rss, ...(podcast.title ? { title: podcast.title } : {}) };
    // 校验一遍能拼出单集，订上之后第一次拉取才不会是空的
    parseXiaoyuzhouPodcastPage(html, pageUrl);
    return { feedUrl: pageUrl, ...(podcast.title ? { title: podcast.title } : {}) };
  }

  return null;
}

/**
 * 拉一份订阅源并解析（预览、订阅、定时拉取共用）：小宇宙节目页走页面分支，其余按 feed 文本解析。
 * 返回原始 Response，拉取侧要读 304 / ETag / Last-Modified。
 */
export async function fetchFeedDocument(
  feedUrl: string,
  fetchImpl: FetchImpl = appFetch,
  init: RequestInit = {},
): Promise<{ res: Response; parse: () => Promise<ParsedFeed> }> {
  if (isXiaoyuzhouPodcastUrl(feedUrl)) {
    // 节目页是动态页面，条件请求没有意义；带浏览器 UA 去抓
    const res = await fetchImpl(feedUrl, { ...init, headers: { 'User-Agent': BROWSER_UA } });
    return { res, parse: async () => parseXiaoyuzhouPodcastPage(await res.text(), feedUrl) };
  }
  const res = await fetchImpl(resolveFeedUrl(feedUrl), init);
  return { res, parse: async () => parseFeed(await res.text()) };
}
