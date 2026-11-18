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
    contentHtml: toContentHtml(input.contentHtml),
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
        summarySource: entry.summary,
        contentHtml: entry.content,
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

/** Atom 的 link 是一组：优先 rel=alternate（正文页），否则第一个有 href 的。 */
function pickAtomLink(links: Array<{ href?: string; rel?: string }> | undefined): string | null {
  if (!links?.length) return null;
  const alternate = links.find(l => l.href && (!l.rel || l.rel === 'alternate'));
  return alternate?.href ?? links.find(l => l.href)?.href ?? null;
}
