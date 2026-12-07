/**
 * feed/previewFeed.ts — 「添加订阅源」面板里粘贴网址后的识别：先看清订到的是什么，再决定订不订。
 *
 * 输入框只按格式猜「像网址」（looksLikeFeedAddress），真正判断交给 discoverFeed 那四步（直链 → 页面声明的
 * link[rel=alternate] → 常见路径 → 没有）。识别到一个就把 feed 拉一遍，拿名字、网站与最近几篇标题做预览；
 * 页面声明了好几个就把候选都列出来让用户挑（不默默取第一个）；都没有就说没找到。
 * rsshub:// 是路由不是网页，跳过发现、直接拿当前实例拉一把。
 *
 * 只读不写：订阅仍走 inboxStore.addFeed（会再发现一次——直链那步当场命中，多一个请求，换来入库只有一条路）。
 */
import { feedFetch, type FetchImpl } from './config.js';
import { discoverFeed } from './discoverFeed.js';
import { PlatformFeedError, fetchFeedDocument, xFeedUrl } from './platformFeeds.js';
import { isRssHubUrl } from './rsshub.js';

/** 预览里最多列几篇最近的文章 */
export const PREVIEW_ITEMS = 3;

export type FeedPreview =
  | {
    kind: 'feed';
    feedUrl: string;
    title: string;
    siteUrl: string | null;
    iconUrl?: string;
    /** 最近几篇（新 → 旧）；拉不动或解析失败时为空，不算识别失败 */
    items: Array<{ title: string; publishedAt: number | null }>;
  }
  | { kind: 'choices'; candidates: Array<{ url: string; title?: string }> }
  | { kind: 'none' }
  /** 认出了平台（YouTube 频道、苹果播客、小宇宙）但取不到订阅地址：带上原因 */
  | { kind: 'error'; message: string };

/** X 账号的 @写法：用户常直接贴 @handle，不带网址 */
const X_AT_HANDLE = /^@([A-Za-z0-9_]{1,15})$/;

/** 只按格式猜：rsshub:// 路由、X 的 @handle、http(s):// 开头、www. 开头，或「xx.yy/…」这种中间没空格的域名写法 */
export function looksLikeFeedAddress(input: string): boolean {
  const s = input.trim();
  if (!s || /\s/.test(s)) return false;
  if (X_AT_HANDLE.test(s)) return true;
  if (isRssHubUrl(s)) return s.length > 'rsshub://'.length;
  return /^(https?:\/\/|www\.)/i.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s);
}

/** 补上协议：用户常贴不带 https:// 的域名；@handle 换成 X 账号页 */
export function normalizeFeedAddress(input: string): string {
  const s = input.trim();
  const at = s.match(X_AT_HANDLE);
  if (at) return xFeedUrl(at[1]);
  if (isRssHubUrl(s) || /^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

async function fetchParsed(feedUrl: string, fetchImpl: FetchImpl) {
  try {
    const { res, parse } = await fetchFeedDocument(feedUrl, fetchImpl, { headers: { 'User-Agent': 'Wenji/1.0' } });
    if (!res.ok) return null;
    return await parse();
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

export async function previewFeed(
  input: string,
  deps: { discover?: typeof discoverFeed; fetchImpl?: FetchImpl } = {},
): Promise<FeedPreview> {
  const discover = deps.discover ?? discoverFeed;
  const fetchImpl = deps.fetchImpl ?? feedFetch;
  const url = normalizeFeedAddress(input);

  if (isRssHubUrl(url)) {
    const parsed = await fetchParsed(url, fetchImpl);
    if (!parsed) return { kind: 'none' };
    return { kind: 'feed', feedUrl: url, title: parsed.title, siteUrl: parsed.siteUrl, items: latest(parsed.items) };
  }

  let discovered: Awaited<ReturnType<typeof discoverFeed>>;
  try {
    discovered = await discover(url);
  } catch (e) {
    // 认出了平台但取不到：带上原因；别的意外（网络等）照旧算没找到
    return e instanceof PlatformFeedError ? { kind: 'error', message: e.message } : { kind: 'none' };
  }
  if (!discovered) return { kind: 'none' };
  if (discovered.candidates && discovered.candidates.length > 1) return { kind: 'choices', candidates: discovered.candidates };

  const parsed = await fetchParsed(discovered.feedUrl, fetchImpl);
  return {
    kind: 'feed',
    feedUrl: discovered.feedUrl,
    title: discovered.title || parsed?.title || hostOf(discovered.feedUrl),
    siteUrl: parsed?.siteUrl ?? null,
    iconUrl: discovered.iconUrl,
    items: parsed ? latest(parsed.items) : [],
  };
}

function latest(items: Array<{ title: string; publishedAt: number | null }>) {
  return [...items]
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, PREVIEW_ITEMS)
    .map(item => ({ title: item.title, publishedAt: item.publishedAt }));
}
