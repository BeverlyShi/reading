/**
 * feed/fetchFeed.ts — 拉一个源（技术方案 §5.1）。
 *
 * 一次拉取只有三种结局，全部落在 feeds 这一行上，不弹任何提示（失败只在源列表里显示）：
 *   304  → 内容没变，只更新 last_fetched_at，并清掉之前的失败记录（对方能正常应答就算恢复）；
 *   2xx  → 解析 → INSERT OR IGNORE → 回写 etag / last_modified，fail_count 归零；
 *   出错 → fail_count++、last_error 记原文，≥3 次由 UI 红标。
 *
 * 条件请求（If-None-Match / If-Modified-Since）不是优化，是礼貌：每小时敲一次别人的站，
 * 至少让对方能回 304。
 */
import { appFetch } from '../httpClient';
import { parseFeed } from './parseFeed';
import { resolveFeedUrl } from './rsshub';
import * as feedRepo from './feedRepo';
import type { FeedPatch } from './feedRepo';
import type { Feed, FeedItemStatus, ParsedItem } from './types';

/** 单源超时：一个卡死的源不该拖住整轮。 */
const TIMEOUT_MS = 15000;
/** 首次拉取只留最近这么多条——几百条历史一次性倒进收件箱等于开局就是待读堆。 */
const FIRST_FETCH_LIMIT = 30;
/** 统一 UA，与导入链路一致（有些站点拒绝无 UA 请求）。 */
const USER_AGENT = 'Wenji/1.0';

export interface FetchFeedRepo {
  insertItemsIgnore(feedId: string, items: ParsedItem[], status?: FeedItemStatus): Promise<number>;
  updateFeed(id: string, patch: FeedPatch): Promise<void>;
}

export interface FetchFeedDeps {
  fetchImpl?: typeof appFetch;
  repo?: FetchFeedRepo;
  now?: () => number;
}

export interface FetchFeedResult {
  outcome: 'updated' | 'notModified' | 'failed';
  /** 本次真正新增的条目数（去重之后）。 */
  added: number;
  error?: string;
}

/** 首次拉取的截断：按「发布时间，没有就排最后」倒序取前 30 条。 */
function limitFirstFetch(items: ParsedItem[]): ParsedItem[] {
  if (items.length <= FIRST_FETCH_LIMIT) return items;
  return [...items]
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, FIRST_FETCH_LIMIT);
}

export async function fetchFeed(feed: Feed, deps: FetchFeedDeps = {}): Promise<FetchFeedResult> {
  const fetchImpl = deps.fetchImpl ?? appFetch;
  const repo = deps.repo ?? feedRepo;
  const now = deps.now ?? Date.now;

  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (feed.etag) headers['If-None-Match'] = feed.etag;
  if (feed.lastModified) headers['If-Modified-Since'] = feed.lastModified;

  try {
    // 库里存的可能是 rsshub:// 这种规范地址，真发请求时才换成当前实例
    const res = await fetchImpl(resolveFeedUrl(feed.url), { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });

    if (res.status === 304) {
      await repo.updateFeed(feed.id, { lastFetchedAt: now(), lastError: null, failCount: 0 });
      return { outcome: 'notModified', added: 0 };
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const parsed = parseFeed(await res.text());
    // 「有没有拉过」而不是「库里有没有条目」：条目可能被归档清过，但那不是第一次拉了。
    const firstFetch = feed.lastFetchedAt == null;
    const items = firstFetch ? limitFirstFetch(parsed.items) : parsed.items;
    // 首批算已看：刚关注就亮一排未看，红点就不再意味着「有更新」
    const added = await repo.insertItemsIgnore(feed.id, items, firstFetch ? 'seen' : 'unseen');

    await repo.updateFeed(feed.id, {
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
      lastFetchedAt: now(),
      lastError: null,
      failCount: 0,
    });
    return { outcome: 'updated', added };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    // last_fetched_at 失败也写：不写的话这个源每一轮都算「到期」，等于对着一个坏地址死敲。
    await repo.updateFeed(feed.id, {
      lastFetchedAt: now(),
      lastError: error,
      failCount: feed.failCount + 1,
    });
    return { outcome: 'failed', added: 0, error };
  }
}
