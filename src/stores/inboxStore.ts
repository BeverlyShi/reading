/**
 * inboxStore — 收件箱的内存态（技术方案 §四）。
 *
 * 一次把「还在收件箱里」的条目全读进来（unseen/seen/saved/ignored，不含 archived），
 * 左栏筛选与今天/昨天/更早分组都在内存里算：条目是短流水（14 天自动归档），量小，
 * 每次切源都打一次库反而更慢，也会让「标记已看」的乐观更新闪回。
 *
 * 拉取由 feed/scheduler 驱动，store 只负责在有新条目或拉取失败时把结果拽上屏。
 */
import { create } from 'zustand';
import { appFetch } from '@/services/httpClient';
import * as feedRepo from '@/services/feed/feedRepo';
import { fetchFeed } from '@/services/feed/fetchFeed';
import { parseFeed } from '@/services/feed/parseFeed';
import { discoverFeed } from '@/services/feed/discoverFeed';
import { createFeedScheduler, type FeedScheduler } from '@/services/feed/scheduler';
import { startOfDay } from '@/services/feed/groupByDay';
import type { Feed, FeedItem, FeedItemStatus } from '@/services/feed/types';

/** 收件箱里「还没处理完」的四种状态；archived 一律不读（§5.4 归档即消失）。 */
const INBOX_STATUSES: FeedItemStatus[] = ['unseen', 'seen', 'saved', 'ignored'];
/** 一次最多读这么多条：14 天的流水正常远小于它，兜住畸形源灌爆列表。 */
const ITEM_LIMIT = 500;

// 调度器是应用级单例：init 可能被 StrictMode 调两次，多起一个 60s 定时器就等于双倍敲人家的站。
let scheduler: FeedScheduler | null = null;

interface InboxStore {
  feeds: Feed[];
  items: FeedItem[];
  /** null = 左栏选的是「全部」。 */
  selectedFeedId: string | null;
  loading: boolean;
  /** 顶栏红点的数据源（§5.3）：今天到达且还没看的条数。 */
  unseenTodayCount: number;
  /** 最近一轮拉取完成的时刻，null = 这次开机还没拉过。 */
  lastFetchedAt: number | null;

  init: () => Promise<void>;
  loadFeeds: () => Promise<void>;
  loadItems: () => Promise<void>;
  selectFeed: (feedId: string | null) => void;
  markSeen: (itemId: string) => Promise<void>;
  markAllSeen: () => Promise<void>;
  ignore: (itemId: string) => Promise<void>;
  refreshUnseenToday: () => Promise<void>;
  /** 临时开发入口用：贴一个地址就订上（TODO 批2 移到 FeedManagerPage）。 */
  addFeedByUrl: (url: string) => Promise<Feed>;
}

export const useInboxStore = create<InboxStore>((set, get) => ({
  feeds: [],
  items: [],
  selectedFeedId: null,
  loading: false,
  unseenTodayCount: 0,
  lastFetchedAt: null,

  async init() {
    set({ loading: true });
    try {
      await Promise.all([get().loadFeeds(), get().loadItems(), get().refreshUnseenToday()]);
    } finally {
      set({ loading: false });
    }
    if (scheduler) return;
    scheduler = createFeedScheduler({
      repo: feedRepo,
      // 拉完一个源就把它的结果拽上屏（scheduler 没有「一轮结束」的回调，而且边拉边上屏
      // 比等一整轮更像回事）。304 和无新增的那些不刷，免得每分钟白重排一次列表。
      fetchFeed: async feed => {
        const result = await fetchFeed(feed);
        set({ lastFetchedAt: Date.now() });
        if (result.added > 0 || result.outcome === 'failed') {
          await get().loadFeeds();
          await get().loadItems();
          await get().refreshUnseenToday();
        }
        return result;
      },
    });
    scheduler.start();
  },

  async loadFeeds() {
    set({ feeds: await feedRepo.listFeeds() });
  },

  async loadItems() {
    set({ items: await feedRepo.listItems({ statuses: INBOX_STATUSES, limit: ITEM_LIMIT }) });
  },

  selectFeed(feedId) {
    set({ selectedFeedId: feedId });
  },

  /** 点开即已看：库里改一行，内存里就地改一条（列表不重排，红点跟着重算）。 */
  async markSeen(itemId) {
    const item = get().items.find(i => i.id === itemId);
    if (!item || item.status !== 'unseen') return;
    await feedRepo.setItemStatus(itemId, 'seen');
    set({ items: get().items.map(i => (i.id === itemId ? { ...i, status: 'seen' } : i)) });
    await get().refreshUnseenToday();
  },

  /** 「全部标记已看」只作用于当前左栏筛选看得见的那些——选着某个源时不该顺手清掉别人。 */
  async markAllSeen() {
    const { selectedFeedId, items } = get();
    const targets = items.filter(i => i.status === 'unseen' && (!selectedFeedId || i.feedId === selectedFeedId));
    if (!targets.length) return;
    for (const item of targets) await feedRepo.setItemStatus(item.id, 'seen');
    const ids = new Set(targets.map(i => i.id));
    set({ items: get().items.map(i => (ids.has(i.id) ? { ...i, status: 'seen' } : i)) });
    await get().refreshUnseenToday();
  },

  async ignore(itemId) {
    await feedRepo.setItemStatus(itemId, 'ignored');
    set({ items: get().items.map(i => (i.id === itemId ? { ...i, status: 'ignored' } : i)) });
    await get().refreshUnseenToday();
  },

  async refreshUnseenToday() {
    set({ unseenTodayCount: await feedRepo.countUnseenSince(startOfDay(Date.now())) });
  },

  // TODO 批2 移到 FeedManagerPage：那边要接 favicon 抓取、频率、开关、OPML。
  async addFeedByUrl(url) {
    const discovered = await discoverFeed(url);
    if (!discovered) throw new Error('没找到订阅地址');
    // 源的名字用 feed 自报的标题，取不到就退回域名——左栏总得有个能认的词。
    let title = new URL(discovered.feedUrl).hostname;
    let siteUrl: string | null = null;
    try {
      const res = await appFetch(discovered.feedUrl, { headers: { 'User-Agent': 'Wenji/1.0' } });
      const parsed = parseFeed(await res.text());
      if (parsed.title) title = parsed.title;
      siteUrl = parsed.siteUrl;
    } catch {
      /* 名字取不到不算失败，先订上，拉取那步自己会记错误 */
    }
    const feed = await feedRepo.insertFeed({ title, url: discovered.feedUrl, siteUrl });
    await get().loadFeeds();
    await fetchFeed(feed);
    await get().loadFeeds();
    await get().loadItems();
    await get().refreshUnseenToday();
    return feed;
  },
}));

/** 左栏筛选后的条目（组件都从这里取，免得每处各写一遍 feedId 判空）。 */
export function selectVisibleItems(state: InboxStore): FeedItem[] {
  const { items, selectedFeedId } = state;
  return selectedFeedId ? items.filter(i => i.feedId === selectedFeedId) : items;
}

/** 每个源今天新到的条数（左栏 badge）；key 为 feedId，另有 null 键放全部。 */
export function countTodayByFeed(items: FeedItem[], now: number = Date.now()): Map<string, number> {
  const today = startOfDay(now);
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.fetchedAt < today) continue;
    counts.set(item.feedId, (counts.get(item.feedId) ?? 0) + 1);
  }
  return counts;
}
