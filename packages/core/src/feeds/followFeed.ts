/**
 * feed/followFeed.ts — 关注一个源：发现订阅地址 → 判重 → 登记 → 抓图标 → 首次拉取。
 *
 * 契约的 feeds.follow（助手关注、界面的添加订阅）在知识库服务里走这里（架构 v2 任务 B2 从界面搬进 core）。图标是装饰，脱开主链慢慢抓，抓到落库后回调 onIcon（界面据此补一行，契约发 feed 变更）。
 */
import { feedFetch } from './config.js';
import { errorText, feedMessages } from './messages.js';
import type { FeedRepo } from './repo.js';
import { fetchFeed } from './fetchFeed.js';
import { fetchFeedDocument, xHandleOf } from './platformFeeds.js';
import { normalizeFeedAddress } from './previewFeed.js';
import { discoverFeed } from './discoverFeed.js';
import { fetchFavicon } from './fetchFavicon.js';
import { isRssHubUrl, resolveFeedUrl } from './rsshub.js';
import type { Feed } from './types.js';

export interface FollowFeedOptions {
  repo: Pick<FeedRepo, 'listFeeds' | 'insertFeed' | 'updateFeed' | 'insertItemsIgnore'>;
  /** 放进哪个分类（null = 未分类） */
  folderId?: string | null;
  /** 已关注的源（X 账号判重用）；不给就现查库 */
  existing?: Feed[];
  /** 登记完、首次拉取之前（界面据此先把源亮出来） */
  onInserted?: (feed: Feed) => void | Promise<void>;
  /** 图标抓到并已落库 */
  onIcon?: (feedId: string, iconDataUrl: string) => void;
}

export async function followFeed(rawUrl: string, options: FollowFeedOptions): Promise<Feed> {
  const feedRepo = options.repo;
  const folderId = options.folderId ?? null;
  // 不带协议的域名、X 的 @handle 也能直接订（MCP 与面板之外的入口不一定先归一过）
  const url = normalizeFeedAddress(rawUrl);
  // rsshub:// 是路由不是网址，发现那一套（当页面找 link[rel=alternate]、探 /feed）对它没意义：
  // 直接拿当前实例拉一把校验，但**入库存原始地址**，换实例时这些源不用动。
  const rssHub = isRssHubUrl(url);
  const discovered = rssHub ? { feedUrl: url.trim(), iconUrl: undefined } : await discoverFeed(url);
  if (!discovered) {
    throw new Error(feedMessages.noPublicFeed());
  }
  // 同一个 X 账号只订一次：x.com/h、x.com/h?reposts=1、rsshub 推特路由都算同一个（地址不同，库里 UNIQUE 拦不住）
  const xHandle = xHandleOf(discovered.feedUrl);
  if (xHandle) {
    const existing = options.existing ?? await feedRepo.listFeeds();
    const sameAccount = existing.find(f => xHandleOf(f.url) === xHandle);
    if (sameAccount) {
      throw new Error(feedMessages.xAlreadySubscribed(xHandle, sameAccount.title));
    }
  }
  const requestUrl = resolveFeedUrl(discovered.feedUrl);
  // 源的名字用 feed 自报的标题，取不到就退回域名（rsshub 退回路由本身）——左栏总得有个能认的词。
  let title = rssHub ? discovered.feedUrl.slice('rsshub://'.length) : new URL(discovered.feedUrl).hostname;
  let siteUrl: string | null = null;
  try {
    const { parse } = await fetchFeedDocument(discovered.feedUrl, feedFetch, { headers: { 'User-Agent': 'Wenji/1.0' } });
    const parsed = await parse();
    if (parsed.title) title = parsed.title;
    siteUrl = parsed.siteUrl;
  } catch (e) {
    // rsshub 路由没有「发现」那步兜底，这一把拉不动就是真拉不动，早说比订上一个死源强
    if (rssHub) throw new Error(feedMessages.rssHubFailed(errorText(e)));
    /* 名字取不到不算失败，先订上，拉取那步自己会记错误 */
  }
  // 平台那边给的名字（苹果播客节目名）比 feed 自报的更可靠
  if ('title' in discovered && discovered.title) title = discovered.title;
  const feed = await feedRepo.insertFeed({ title, url: discovered.feedUrl, siteUrl, folderId });
  await options.onInserted?.(feed);
  void fetchFavicon(discovered.iconUrl, siteUrl ?? requestUrl).then(async iconDataUrl => {
    if (!iconDataUrl) return;
    await feedRepo.updateFeed(feed.id, { iconDataUrl });
    options.onIcon?.(feed.id, iconDataUrl);
  }).catch(() => {});
  await fetchFeed(feed, { repo: feedRepo });
  return feed;
}
