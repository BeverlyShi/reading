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
 *   - X（Twitter）账号：没有 RSS，订阅地址存账号页 https://x.com/<handle>（显示转推的带 ?reposts=1），
 *     拉取时由 fetchFeedDocument 改调 fxtwitter（FxEmbed）的公开接口拼出 ParsedFeed，不用登录。
 *     库里已有的 rsshub://twitter/user/<handle> 路由也一并改走这里（RSSHub 公共实例的推特路由早就拉不动了）。
 *     单条推文链接不当订阅源。
 *   - 外刊书籍（开源仓库 hehonghui/awesome-english-ebooks 的杂志文件夹）：没有 RSS，订阅地址存文件夹网页，
 *     拉取时改调 GitHub 文件树接口，一期一条（见 magazineFeeds.ts）。
 *
 * 认出了平台但取不到（频道页找不到频道 ID、苹果独家节目、小宇宙改版）一律抛带原因的 Error，
 * 不静默返回空——用户贴的链接明明是对的，该知道为什么订不上。
 */
import i18n from '@/i18n';
import { appFetch } from '../httpClient';
import { getYouTubeVideoId } from '../youtube';
import { makeItem, parseFeed } from './parseFeed';
import { escapeHtml, httpUrl, plainTextToParagraphs } from './feedMedia';
import { resolveFeedUrl } from './rsshub';
import { MAGAZINE_TREE_API, magazineDirOf, magazineFeedUrl, parseMagazineTree } from './magazineFeeds';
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
  /** 平台给的头像（X 账号头像）：入库时交给 fetchFavicon 抓，比站点 favicon 好认 */
  iconUrl?: string;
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

/** 小宇宙节目页 HTML → ParsedFeed（单集 link 指向单集页；条目构造与音频链接写法与 RSS 共用 parseFeed 的 makeItem） */
export function parseXiaoyuzhouPodcastPage(html: string, pageUrl: string): ParsedFeed {
  const podcast = extractXiaoyuzhouPodcast(html);
  if (!podcast || !Array.isArray(podcast.episodes)) throw new PlatformFeedError(i18n.t('feeds:errors.xiaoyuzhouParseFailed'));
  const title = podcast.title?.trim() || podcast.author?.trim() || '小宇宙'; // i18n-exception: 平台名（品牌），写进数据库
  const items: ParsedItem[] = [];
  for (const ep of podcast.episodes) {
    if (!ep?.eid) continue;
    // 付费 / 私密单集没有公网音频，不放收听链接（收进主题时照常走小宇宙单集适配器，由它报错）
    const audioUrl = ep.isPrivateMedia || (ep.payType && ep.payType !== 'FREE')
      ? null
      : ep.enclosure?.url ?? ep.media?.source?.url ?? null;
    const notes = ep.shownotes?.trim()
      ? ep.shownotes
      : ep.description?.trim() ? plainTextToParagraphs(ep.description) : null;
    items.push(makeItem({
      guid: `xiaoyuzhou:${ep.eid}`,
      title: ep.title,
      link: `https://www.xiaoyuzhoufm.com/episode/${ep.eid}`,
      summarySource: ep.description ?? null,
      contentHtml: notes,
      audioUrl,
      published: ep.pubDate ?? null,
    }));
  }
  return { title, siteUrl: pageUrl, items };
}

// ── X（Twitter）账号 ─────────────────────────────────────────────────────────

const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;
/** 一级路径是这些的不是账号页（站内功能页），认不出就交回原来的发现流程 */
const X_RESERVED_PATHS = new Set([
  'home', 'explore', 'search', 'i', 'settings', 'notifications', 'messages', 'compose', 'login', 'logout',
  'signup', 'tos', 'privacy', 'hashtag', 'intent', 'share', 'jobs', 'account', 'download', 'about',
]);
/** RSSHub 的推特路由：rsshub://twitter/user/<handle>[/参数]，新版也叫 x */
const RSSHUB_X_ROUTE = /^rsshub:\/\/(?:twitter|x)\/user\/([A-Za-z0-9_]{1,15})(?:[/?#]|$)/i;
const FXTWITTER_API = 'https://api.fxtwitter.com';

/** 账号页的 handle（小写）；不是 X 账号页（站内功能页、单条推文、别的站）返回 null */
function xAccountHandle(u: URL): string | null {
  if (!X_HOSTS.has(u.hostname.toLowerCase())) return null;
  const segments = u.pathname.split('/').filter(Boolean);
  const first = segments[0] ?? '';
  if (!X_HANDLE.test(first) || X_RESERVED_PATHS.has(first.toLowerCase())) return null;
  if (segments[1] === 'status') return null;
  return first.toLowerCase();
}

/** X 账号订阅地址：handle 统一小写，同一个账号大小写贴法不同也只订一次 */
export function xFeedUrl(handle: string, opts: { reposts?: boolean } = {}): string {
  return `https://x.com/${handle.toLowerCase()}${opts.reposts ? '?reposts=1' : ''}`;
}

/** 是不是 X 账号订阅地址（账号页形态；rsshub 路由不算——它没有「显示转推」这个开关） */
export function isXAccountFeedUrl(url: string): boolean {
  const u = parseUrl(url);
  return !!u && xAccountHandle(u) !== null;
}

/** 订阅地址对应的 X 账号 handle（小写）：账号页与 RSSHub 推特路由都认，都改走 fxtwitter 拉取 */
export function xHandleOf(url: string): string | null {
  const route = url.trim().match(RSSHUB_X_ROUTE);
  if (route) return route[1].toLowerCase();
  const u = parseUrl(url);
  return u ? xAccountHandle(u) : null;
}

/** 这个 X 订阅显示转推吗（只有账号页地址带 ?reposts=1 才显示；rsshub 路由一律不显示） */
export function xFeedShowsReposts(url: string): boolean {
  const u = parseUrl(url);
  return !!u && xAccountHandle(u) !== null && u.searchParams.get('reposts') === '1';
}

interface FxUser {
  screen_name?: string;
  name?: string;
  avatar_url?: string;
}

interface FxMedia {
  type?: string;
  url?: string;
  thumbnail_url?: string;
}

interface FxStatus {
  type?: string;
  id?: string;
  url?: string;
  text?: string;
  author?: FxUser;
  created_at?: string;
  created_timestamp?: number;
  replying_to?: { screen_name?: string; status?: string } | null;
  quote?: FxStatus | null;
  media?: { all?: FxMedia[]; photos?: FxMedia[]; videos?: FxMedia[] } | null;
  reposted_by?: FxUser | null;
  /** X 长文（Article）：text 只是文章链接，标题与导语在这里 */
  article?: { title?: string; preview_text?: string } | null;
}

interface FxThread {
  type: 'thread';
  statuses?: FxStatus[];
}

interface FxStatusesResponse {
  code?: number;
  message?: string;
  results?: Array<FxStatus | FxThread>;
}

async function resolveXAccount(handle: string, fetchImpl: FetchImpl): Promise<PlatformFeed> {
  let data: { code?: number; message?: string; user?: FxUser };
  try {
    // 用 v2 的账号接口：老的 /<handle> 遇到不存在的账号不回 404，而是 302 跳到 FxEmbed 的 GitHub 页
    const res = await fetchImpl(`${FXTWITTER_API}/2/profile/${handle}`);
    if (res.status === 404) throw new PlatformFeedError(i18n.t('feeds:errors.xAccountNotFound', { handle }));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json() as typeof data;
  } catch (e) {
    if (e instanceof PlatformFeedError) throw e;
    throw new PlatformFeedError(i18n.t('feeds:errors.xAccountFailed', { reason: e instanceof Error ? e.message : String(e) }));
  }
  if (data.code === 404) throw new PlatformFeedError(i18n.t('feeds:errors.xAccountNotFound', { handle }));
  const user = data.user;
  if (data.code !== 200 || !user) {
    throw new PlatformFeedError(i18n.t('feeds:errors.xAccountFailed', { reason: data.message ?? `code ${data.code}` }));
  }
  const name = user.name?.trim();
  const screenName = user.screen_name?.trim() || handle;
  const iconUrl = httpUrl(user.avatar_url);
  return {
    feedUrl: xFeedUrl(handle),
    title: name ? `${name} (@${screenName})` : `@${screenName}`,
    ...(iconUrl ? { iconUrl } : {}),
  };
}

/** 账号的推文列表接口：groupthreads 让作者连着回自己的串推合成一组，一串收成一条 */
function xStatusesApi(handle: string): string {
  return `${FXTWITTER_API}/2/profile/${handle}/statuses?groupthreads=true`;
}

const X_TITLE_MAX = 80;

/** 标题取正文第一行（压空白、截 80 字）；没字时按媒体兜底 */
function xStatusTitle(status: FxStatus): string {
  const articleTitle = status.article?.title?.trim();
  if (articleTitle) return articleTitle;
  const line = (status.text ?? '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  if (line) return line.length > X_TITLE_MAX ? `${line.slice(0, X_TITLE_MAX)}…` : line;
  const media = xMediaOf(status);
  if (media.some(m => m.type === 'video' || m.type === 'gif')) return '视频'; // i18n-exception: 纯视频推文的标题兜底，写进数据库
  if (media.length) return '图片'; // i18n-exception: 纯图推文的标题兜底，写进数据库
  if (status.quote) return `引用 @${status.quote.author?.screen_name ?? ''}`; // i18n-exception: 只引用不说话的推文标题兜底，写进数据库
  return '推文'; // i18n-exception: 标题兜底，写进数据库
}

function xMediaOf(status: FxStatus): FxMedia[] {
  const media = status.media;
  if (!media) return [];
  if (media.all?.length) return media.all;
  return [...(media.photos ?? []), ...(media.videos ?? [])];
}

/**
 * 一条推文 → 正文 HTML。推文是纯文本，一律转义后再拼（不把原文当 HTML）；
 * 视频不放播放器（消毒白名单里没有 video），放缩略图 + 回推文看视频的链接。
 */
function xStatusHtml(status: FxStatus): string {
  const parts: string[] = [];
  const text = status.text?.trim() ?? '';
  if (text) parts.push(plainTextToParagraphs(text));
  const preview = status.article?.preview_text?.trim();
  if (preview) parts.push(plainTextToParagraphs(preview));
  const statusUrl = httpUrl(status.url);
  for (const media of xMediaOf(status)) {
    if (media.type === 'video' || media.type === 'gif') {
      const thumb = httpUrl(media.thumbnail_url);
      if (thumb) parts.push(`<figure><img src="${escapeHtml(thumb)}" alt=""></figure>`);
      if (statusUrl) parts.push(`<p><a href="${escapeHtml(statusUrl)}">查看视频</a></p>`); // i18n-exception: 写进数据库的正文
      continue;
    }
    const src = httpUrl(media.url);
    if (src) parts.push(`<figure><img src="${escapeHtml(src)}" alt=""></figure>`);
  }
  const quote = status.quote;
  if (quote) {
    const who = quote.author?.name?.trim();
    const sn = quote.author?.screen_name?.trim();
    const quoteUrl = httpUrl(quote.url);
    const byline = [who, sn ? `(@${sn})` : ''].filter(Boolean).join(' ');
    const inner = [
      byline ? `<p><strong>${escapeHtml(byline)}</strong></p>` : '',
      quote.text?.trim() ? plainTextToParagraphs(quote.text) : '',
      ...xMediaOf(quote).map(m => httpUrl(m.type === 'photo' ? m.url : m.thumbnail_url))
        .filter((src): src is string => !!src)
        .map(src => `<figure><img src="${escapeHtml(src)}" alt=""></figure>`),
      quoteUrl ? `<p><a href="${escapeHtml(quoteUrl)}">${escapeHtml(quoteUrl)}</a></p>` : '',
    ].join('');
    if (inner) parts.push(`<blockquote>${inner}</blockquote>`);
  }
  return parts.join('');
}

/** created_timestamp（秒）比 created_at 那种推特老格式好解析，有就用它 */
function xPublished(status: FxStatus): string | null {
  if (typeof status.created_timestamp === 'number' && Number.isFinite(status.created_timestamp)) {
    return new Date(status.created_timestamp * 1000).toISOString();
  }
  return status.created_at ?? null;
}

/**
 * fxtwitter 推文列表 → ParsedFeed（纯函数）。
 * 一条推文一条条目；串推（thread）合成一条，正文按顺序拼起每一条（收进主题时整串都在）。
 * 转推默认跳过（reposts 打开才带上，标题前缀「转推 @原作者：」，link 指原推文）；回复别人的单条跳过。
 */
export function parseXStatuses(json: unknown, handle: string, opts: { reposts?: boolean } = {}): ParsedFeed {
  const data = (json && typeof json === 'object' ? json : {}) as FxStatusesResponse;
  if (data.code !== 200 || !Array.isArray(data.results)) {
    throw new PlatformFeedError(i18n.t('feeds:errors.xAccountFailed', { reason: data.message ?? `code ${data.code}` }));
  }
  const own = handle.toLowerCase();
  let owner: FxUser | null = null;
  const items: ParsedItem[] = [];

  for (const entry of data.results) {
    const statuses = entry.type === 'thread'
      ? ((entry as FxThread).statuses ?? []).filter(s => s?.id)
      : entry.type === 'status' && (entry as FxStatus).id ? [entry as FxStatus] : [];
    const first = statuses[0];
    if (!first) continue;

    const repost = !!first.reposted_by;
    if (repost && !opts.reposts) continue;
    // 回复别人的单条：脱离上下文读不懂，不进订阅（回自己的会被 groupthreads 并进串推）
    const replyTo = first.replying_to?.screen_name?.toLowerCase();
    if (entry.type !== 'thread' && replyTo && replyTo !== first.author?.screen_name?.toLowerCase()) continue;

    if (!repost && !owner && first.author?.screen_name?.toLowerCase() === own) owner = first.author;

    const title = repost
      ? `转推 @${first.author?.screen_name ?? ''}：${xStatusTitle(first)}` // i18n-exception: 转推条目的标题前缀，写进数据库
      : xStatusTitle(first);
    const text = statuses.map(s => s.text?.trim() ?? '').filter(Boolean).join('\n');
    items.push(makeItem({
      guid: `x:${first.id}`,
      title,
      link: first.url ?? null,
      summarySource: text ? escapeHtml(text) : null,
      contentHtml: statuses.map(xStatusHtml).filter(Boolean).join('<hr>'),
      published: xPublished(first),
    }));
  }

  const name = owner?.name?.trim();
  const screenName = owner?.screen_name?.trim() || handle;
  return {
    title: name ? `${name} (@${screenName})` : `@${screenName}`,
    siteUrl: `https://x.com/${own}`,
    items,
  };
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

  if (X_HOSTS.has(host)) {
    // 单条推文不是订阅源（引导导入为资料）；站内功能页认不出，交回原流程
    const segments = u.pathname.split('/').filter(Boolean);
    if (segments[1] === 'status' && X_HANDLE.test(segments[0] ?? '')) return NOT_A_FEED;
    const handle = xAccountHandle(u);
    if (handle) return resolveXAccount(handle, fetchImpl);
    return null;
  }

  const magazineDir = magazineDirOf(u.toString());
  if (magazineDir) return { feedUrl: magazineFeedUrl(magazineDir) };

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
 * 拉一份订阅源并解析（预览、订阅、定时拉取共用）：小宇宙节目页走页面分支，X 账号（含 RSSHub 推特路由）
 * 走 fxtwitter 接口，其余按 feed 文本解析。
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
  const magazineDir = magazineDirOf(feedUrl);
  if (magazineDir) {
    const res = await fetchImpl(MAGAZINE_TREE_API, init);
    return { res, parse: async () => parseMagazineTree(await res.json(), magazineDir) };
  }
  const xHandle = xHandleOf(feedUrl);
  if (xHandle) {
    const reposts = xFeedShowsReposts(feedUrl);
    const res = await fetchImpl(xStatusesApi(xHandle), init);
    return { res, parse: async () => parseXStatuses(await res.json(), xHandle, { reposts }) };
  }
  const res = await fetchImpl(resolveFeedUrl(feedUrl), init);
  return { res, parse: async () => parseFeed(await res.text()) };
}
