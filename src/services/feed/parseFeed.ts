/**
 * feed/parseFeed.ts — 把任意 feed 文本抹平成一个结构。
 *
 * 解析本身全交给 feedsmith（RSS 0.9x/2.0、Atom 0.3/1.0、RDF、JSON Feed 一个库吃下），
 * 这一层只做四件它不管的事：
 *   ① 四种格式的字段各叫各的（description / summary / content_html / content:encoded），
 *      在这里收敛成 title / link / summary / contentHtml / publishedAt；
 *   ② guid 缺失时退化为「link 归一化后的哈希」——去重靠 UNIQUE(feed_id, guid)，这一列不能空；
 *   ③ summary 一律是纯文本且 ≤ 300 字，列表页不需要富文本；
 *   ④ 日期烂成什么样都不抛，解析不出来就是 null（feed 的日期格式实在没有下限）。
 *
 * 畸形到 feedsmith 都不认的输入直接抛 Error，由拉取侧记进 last_error，不影响别的源。
 */
import { parseFeed as parseAnyFeed } from 'feedsmith';
import { sanitizeArticleHtml } from '../htmlSanitize';
import { decodeEntities } from './decodeEntities';
import type { ParsedFeed, ParsedItem } from './types';

/** 摘要上限，与 feed_items.summary 的口径一致。 */
const SUMMARY_MAX = 300;

/** 归一化 link：去 utm_* 跟踪参数、去 hash、去尾部斜杠——同一篇文章不该因为分享渠道算成两条。 */
export function normalizeLink(link: string): string {
  try {
    const u = new URL(link);
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key)) u.searchParams.delete(key);
    }
    u.hash = '';
    u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString().replace(/\/$/, '');
  } catch {
    return link.trim().replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

/**
 * djb2 哈希（十六进制）。只用来给缺 guid 的条目造一个稳定 id，不是安全场景；
 * 选同步实现而非 Web Crypto，是因为整条解析链是纯同步函数，为一个 32 位散列改成异步不划算。
 */
export function hashString(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 去标签取纯文本：有 DOM 就交给 DOM（顺带解实体），没有则退回正则粗剥。
 *
 * 不少源（尤其 JSON Feed 的镜像）把转义序列原样当正文发过来，摘要里于是出现字面的
 * `\n`（反斜杠加 n 两个字符）——DOM 剥不掉它，只能连同真换行一起折成空格。
 *
 * 最后再过一遍 decodeEntities：无 DOM 时正则粗剥完全不解实体，双重转义（`&amp;#8217;`）
 * DOM 也只解一层，都靠它补齐。
 */
export function stripHtml(html: string): string {
  let text: string;
  if (typeof DOMParser !== 'undefined') {
    text = new DOMParser().parseFromString(html, 'text/html').body?.textContent ?? '';
  } else {
    text = html.replace(/<[^>]*>/g, ' ');
  }
  return decodeEntities(text).replace(/\\[nrt]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 富文本 → 列表页那一句摘要：去标签、压空白、超长截断加省略号。 */
export function toSummary(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = stripHtml(raw);
  if (!text) return null;
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX)}…` : text;
}

/** 日期 → 毫秒时间戳；空值与解析不出来的一律 null（不抛）。 */
export function toTimestamp(value: string | undefined | null): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toContentHtml(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  return sanitizeArticleHtml(raw);
}

// ── 播客与视频 ──────────────────────────────────────────────────────────────
//
// 条目表不加列：音频地址以一个固定 class 的链接写进正文最前面（`<p><a class="feed-audio">`），
// 能过现有消毒器、不用放开 audio 标签；阅读面板认到它就换成播放器，收进主题时据它改走播客导入。

/** 正文里标记音频地址的那个链接的 class */
export const FEED_AUDIO_CLASS = 'feed-audio';

const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;

function httpUrl(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** 一个附件算不算音频：先看 type（audio/*），没写 type 就看地址后缀 */
function audioOf(media: { url?: string; type?: string; medium?: string } | undefined): string | null {
  const url = httpUrl(media?.url);
  if (!url) return null;
  const type = media?.type?.toLowerCase() ?? '';
  if (type.startsWith('audio/') || media?.medium === 'audio') return url;
  if (type) return null;
  try {
    return AUDIO_EXT.test(new URL(url).pathname) ? url : null;
  } catch {
    return null;
  }
}

/** 第一个音频附件：RSS 的 enclosure 优先，其次 media:content（含 media:group 里的） */
function pickAudio(item: {
  enclosures?: Array<{ url?: string; type?: string }>;
  media?: { contents?: Array<{ url?: string; type?: string; medium?: string }>; group?: { contents?: Array<{ url?: string; type?: string; medium?: string }> } };
}): string | null {
  for (const enclosure of item.enclosures ?? []) {
    const url = audioOf(enclosure);
    if (url) return url;
  }
  for (const content of [...(item.media?.contents ?? []), ...(item.media?.group?.contents ?? [])]) {
    const url = audioOf(content);
    if (url) return url;
  }
  return null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 纯文本简介 → 段落 HTML（按换行分段，网址变成链接）；YouTube 简介、小宇宙的纯文本简介都走这里 */
export function plainTextToParagraphs(text: string): string {
  return text.split(/\n+/).map(line => line.trim()).filter(Boolean)
    .map(line => `<p>${escapeHtml(line).replace(/https?:\/\/[^\s<>"']+/g, url => `<a href="${url}">${url}</a>`)}</p>`)
    .join('');
}

/** 音频链接那一段：插在正文最前面 */
export function feedAudioParagraph(audioUrl: string): string {
  return `<p><a class="${FEED_AUDIO_CLASS}" href="${escapeHtml(audioUrl)}">收听</a></p>`; // i18n-exception: 写进数据库的正文，阅读面板会换成播放器
}

/** 从条目正文里取音频地址（没有就 null）；有 DOM 用 DOM，没有退回正则 */
export function feedAudioUrl(contentHtml: string | null | undefined): string | null {
  if (!contentHtml || !contentHtml.includes(FEED_AUDIO_CLASS)) return null;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(contentHtml, 'text/html');
    return httpUrl(doc.querySelector(`a.${FEED_AUDIO_CLASS}`)?.getAttribute('href'));
  }
  const m = contentHtml.match(/<a[^>]*class="feed-audio"[^>]*href="([^"]+)"/) ?? contentHtml.match(/<a[^>]*href="([^"]+)"[^>]*class="feed-audio"/);
  return m ? httpUrl(m[1].replace(/&amp;/g, '&')) : null;
}

/** 去掉正文里的音频链接段（阅读面板另放播放器，不再显示那个「收听」链接） */
export function stripFeedAudio(contentHtml: string): string {
  return contentHtml.replace(/<p>\s*<a[^>]*class="feed-audio"[^>]*>[\s\S]*?<\/a>\s*<\/p>/, '');
}

/** guid 优先级：feed 自带 → 归一化 link 的哈希 → 标题的哈希（连 link 都没有的烂 feed）。 */
function resolveGuid(guid: string | null | undefined, link: string | null, title: string): string {
  const trimmed = guid?.trim();
  if (trimmed) return trimmed;
  if (link) return `link:${hashString(normalizeLink(link))}`;
  return `title:${hashString(title)}`;
}

/** 构造一条 ParsedItem（RSS / Atom / JSON Feed 与小宇宙节目页共用，见 platformFeeds.ts） */
export function makeItem(input: {
  guid?: string | null;
  title?: string | null;
  link?: string | null;
  summarySource?: string | null;
  contentHtml?: string | null;
  published?: string | null;
  /** 播客单集的音频地址：插到正文最前面；原来没正文的用「音频链接 + 简介」当正文 */
  audioUrl?: string | null;
}): ParsedItem {
  const link = input.link?.trim() || null;
  // 标题本该单行：解码后连 nbsp 带换行一起压成单个空格
  const title = decodeEntities(input.title ?? '').replace(/\s+/g, ' ').trim() || '（无标题）'; // i18n-exception: 缺省标题写进数据库（也参与 guid）
  return {
    guid: resolveGuid(input.guid, link, title),
    title,
    link,
    // 摘要优先用 feed 给的 description/summary；只给全文的就从全文里截一句。
    summary: toSummary(input.summarySource) ?? toSummary(input.contentHtml),
    contentHtml: toContentHtml(
      input.audioUrl
        ? feedAudioParagraph(input.audioUrl) + (input.contentHtml?.trim() ? input.contentHtml : input.summarySource ?? '')
        : input.contentHtml,
    ),
    publishedAt: toTimestamp(input.published),
  };
}

export function parseFeed(text: string): ParsedFeed {
  const parsed = parseAnyFeed(text);

  if (parsed.format === 'json') {
    const feed = parsed.feed;
    return {
      title: decodeEntities(feed.title ?? '').trim() || '未命名订阅源', // i18n-exception: 缺省源名写进数据库
      siteUrl: feed.home_page_url ?? null,
      items: (feed.items ?? []).map(item => makeItem({
        guid: item.id,
        title: item.title,
        link: item.url ?? item.external_url,
        summarySource: item.summary ?? item.content_text,
        contentHtml: item.content_html,
        published: item.date_published,
        audioUrl: pickAudio({ enclosures: item.attachments?.map(a => ({ url: a.url, type: a.mime_type })) }),
      })),
    };
  }

  if (parsed.format === 'atom') {
    const feed = parsed.feed;
    const channel = youtubeUploadsChannel(feed);
    return {
      title: channel?.name || decodeEntities(feed.title ?? '').trim() || '未命名订阅源', // i18n-exception: 缺省源名写进数据库
      siteUrl: channel?.uri ?? pickAtomLink(feed.links) ?? null,
      items: (feed.entries ?? []).map(entry => makeItem({
        guid: entry.id,
        title: entry.title,
        link: pickAtomLink(entry.links),
        summarySource: entry.summary ?? youtubeDescription(entry),
        // YouTube 的条目没有正文，视频简介在 media:group/media:description 里，转成段落当正文
        contentHtml: entry.content ?? youtubeDescriptionHtml(entry),
        audioUrl: pickAudio({ enclosures: atomEnclosures(entry.links), media: entry.media }),
        // published 是可选的，updated 才是必填——两个都试。
        published: entry.published ?? entry.updated,
      })),
    };
  }

  // rss 与 rdf 的条目形状几乎一致（title/link/description + content:encoded + dc:date）
  const feed = parsed.feed;
  return {
    title: decodeEntities(feed.title ?? '').trim() || '未命名订阅源', // i18n-exception: 缺省源名写进数据库
    siteUrl: feed.link ?? null,
    items: (feed.items ?? []).map(item => makeItem({
      guid: 'guid' in item ? item.guid?.value : undefined,
      title: item.title,
      link: item.link,
      summarySource: item.description,
      contentHtml: item.content?.encoded,
      published: ('pubDate' in item ? item.pubDate : undefined) ?? item.dc?.date,
      audioUrl: pickAudio(item as Parameters<typeof pickAudio>[0]),
    })),
  };
}

/**
 * YouTube 频道上传列表（playlist_id=UU… / UULF…）的 feed 标题是「Videos」「Uploads from X」这类，
 * 认不出是谁——这时用 feed 级 author（频道名与频道主页）顶上。
 */
function youtubeUploadsChannel(feed: { id?: string; authors?: Array<{ name?: string; uri?: string }> }): { name: string; uri?: string } | null {
  if (!/^yt:playlist:UU/.test(feed.id ?? '')) return null;
  const author = feed.authors?.find(a => a.name?.trim());
  if (!author?.name) return null;
  return { name: decodeEntities(author.name).trim(), ...(author.uri ? { uri: author.uri } : {}) };
}

/** Atom 里 rel=enclosure 的 link 就是附件 */
function atomEnclosures(links: Array<{ href?: string; rel?: string; type?: string }> | undefined) {
  return (links ?? []).filter(l => l.rel === 'enclosure').map(l => ({ url: l.href, type: l.type }));
}

type MediaDescribed = { media?: { group?: { description?: { value?: string } }; description?: { value?: string } } };

/** YouTube 条目的视频简介（纯文本） */
function youtubeDescription(entry: MediaDescribed): string | null {
  const text = entry.media?.group?.description?.value ?? entry.media?.description?.value;
  return text?.trim() ? decodeEntities(text) : null;
}

function youtubeDescriptionHtml(entry: MediaDescribed): string | null {
  const text = youtubeDescription(entry);
  return text ? plainTextToParagraphs(text) : null;
}

/** Atom 的 link 是一组：优先 rel=alternate（正文页），否则第一个有 href 的。 */
function pickAtomLink(links: Array<{ href?: string; rel?: string }> | undefined): string | null {
  if (!links?.length) return null;
  const alternate = links.find(l => l.href && (!l.rel || l.rel === 'alternate'));
  return alternate?.href ?? links.find(l => l.href)?.href ?? null;
}
