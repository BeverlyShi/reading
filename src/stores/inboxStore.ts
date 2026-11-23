/**
 * inboxStore — 收件箱的内存态（技术方案 §四）。
 *
 * 一次把条目全读进来（除 ignored 外的全部状态，含 14 天后归档的 archived——界面上它就是「已看」，
 * 日历往前翻才看得到老消息），范围（全部 / 某个主题）、筛选与排序都在内存里算（见 feed/feedTable）：
 * 量不大，每次切范围都打一次库反而更慢，也会让「标记已看」的乐观更新闪回。
 *
 * 范围、视图（动态 / 管理订阅）与筛选只在内存里（不落盘），在列表与正文页之间保留（读完返回还是同一份筛选）；
 * 动态的筛选（filters）与管理订阅的筛选 / 排序（manageFilters / manageSort）各存各的。
 * 换范围只清搜索词、主题筛选与订阅源筛选（两边都清）。
 *
 * 拉取由 feed/scheduler 驱动，store 只负责在有新条目或拉取失败时把结果拽上屏。
 */
import { create } from 'zustand';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { appFetch } from '@/services/httpClient';
import * as feedRepo from '@/services/feed/feedRepo';
import type { FeedPatch } from '@/services/feed/feedRepo';
import { fetchFeed, type FetchFeedResult } from '@/services/feed/fetchFeed';
import { fetchFeedDocument, xHandleOf } from '@/services/feed/platformFeeds';
import { normalizeFeedAddress } from '@/services/feed/previewFeed';
import { discoverFeed } from '@/services/feed/discoverFeed';
import { fetchFavicon } from '@/services/feed/fetchFavicon';
import { isRssHubUrl, resolveFeedUrl } from '@/services/feed/rsshub';
import { saveToLibrary } from '@/services/feed/saveToLibrary';
import { fetchFullContent } from '@/services/feed/fetchFullContent';
import { getYouTubeVideoId } from '@/services/youtube';
import { createFeedScheduler, type FeedScheduler } from '@/services/feed/scheduler';
import { startOfDay } from '@/services/feed/itemTime';
import {
  DEFAULT_SORT, defaultFilters, defaultManageFilters, focusFeedState,
  type FeedFilters, type FeedScope, type FeedSort, type ManageFilters,
} from '@/services/feed/feedTable';
import type { DirectoryFeed } from '@/services/feed/directory';
import type { OpmlFeed } from '@/services/feed/opml';
import type { Feed, FeedFolder, FeedItem, FeedItemStatus } from '@/services/feed/types';

/** 读进内存的状态：除了 ignored（用户删掉的，所有列表都隐藏）都读，archived 在界面上算「已看」。 */
const LISTED_STATUSES: FeedItemStatus[] = ['unseen', 'seen', 'saved', 'archived'];
/** 一次最多读这么多条（新 → 旧）：兜住畸形源灌爆列表，也给日历往前翻留够余量。 */
const ITEM_LIMIT = 3000;
/** 新建主题没给名字（或只给了空白）时的默认名。 */
const DEFAULT_FOLDER_NAME = '未命名分类'; // i18n-exception: 默认主题名写进数据库
/** 取消订阅的撤销窗口：过了这么久才真删。toast 的 duration 用同一个值，撤销按钮消失时正好落库。 */
export const UNSUBSCRIBE_UNDO_MS = 6000;

/** 乐观更新落库失败：内存已回滚，告诉用户这一下没改成。 */
function reportWriteError(e: unknown) {
  toast.error(e instanceof Error ? i18n.t('feeds:errors.writeFailedWithReason', { reason: e.message }) : i18n.t('feeds:errors.writeFailed'));
}

// 调度器是应用级单例：init 可能被 StrictMode 调两次，多起一个 60s 定时器就等于双倍敲人家的站。
let scheduler: FeedScheduler | null = null;

// 取消订阅还在撤销窗口里的源 → 它那一批的真删定时器。窗口内只从界面上拿掉、库里原样留着，
// 撤销 = 从库里原样读回（已看状态、历史消息都在）；窗口过了才真删（连条目一起）。
// loadFeeds / loadItems 都要滤掉它们：调度器拉完一个源会整表重读，不滤就会闪回来。
// 已知取舍：撤销窗口内直接退出 app，这次取消不落库、源还在——停在安全的一侧，接受。
// 记着 url 是为了窗口内重新订阅同一个源：库里那行还在，插入会撞 url 唯一约束，得把它从这一批里「复活」（见 importFeeds）。
// batch 是这次取消订阅的那一批：真删 / 撤销只认还属于本批的源（期间被复活、又被另一批取消的不归它管）。
interface UnsubscribeBatch { settled: boolean }
const pendingUnsubscribe = new Map<string, { url: string; batch: UnsubscribeBatch }>();

/** 撤销窗口里（还没开始真删）的这个 url 的源：从待删里摘掉，返回它的 id；没有返回 null。 */
function revivePendingUnsubscribe(url: string): string | null {
  for (const [id, pending] of pendingUnsubscribe) {
    if (pending.url !== url || pending.batch.settled) continue;
    pendingUnsubscribe.delete(id);
    return id;
  }
  return null;
}

// 正在抓全文的条目 → 那次抓取。StrictMode 双调 effect、或用户快速来回翻篇时，同一条只抓一次。
const contentFetches = new Map<string, Promise<void>>();

/** 订阅页两个视图：全部条目（逐条列表 + 原文标签）/ 管理订阅；每日速递已挪进概览 */
export type FeedView = 'stream' | 'manage';

/** 一次收录的来龙去脉：撤销收录要知道资料是不是这次新建的、条目原先是什么状态。 */
export interface SaveOrigin {
  bookId: string;
  /** false = 认下了已有的那份资料（早先从别处导入过），撤销时不能删它。 */
  created: boolean;
  prevStatus: FeedItemStatus;
}

interface InboxStore {
  feeds: Feed[];
  /** 订阅主题（feed_folders），按侧栏顺序。 */
  folders: FeedFolder[];
  items: FeedItem[];
  /** 当前看的范围：全部订阅源 / 某个主题（null = 未分类）。 */
  scope: FeedScope;
  /** 订阅页当前视图（默认动态）；侧栏范围对两个视图都生效。 */
  feedView: FeedView;
  /** 动态的筛选（时间默认今天）。 */
  filters: FeedFilters;
  /** 管理订阅的筛选（搜索源名 / 主题 / 健康状态），与动态的筛选互不影响。 */
  manageFilters: ManageFilters;
  /** 管理订阅表格的排序（默认最近更新降序）。 */
  manageSort: FeedSort;
  loading: boolean;
  /** 顶栏红点的数据源（§5.3）：今天到达且还没看的条数。 */
  unseenTodayCount: number;
  /** 最近一轮拉取完成的时刻，null = 这次开机还没拉过。 */
  lastFetchedAt: number | null;

  init: () => Promise<void>;
  loadFeeds: () => Promise<void>;
  loadFolders: () => Promise<void>;
  loadItems: () => Promise<void>;
  /** 换范围：搜索词、主题筛选与订阅源筛选清掉（动态与管理订阅两边），时间 / 状态 / 健康状态 / 排序保留。 */
  setScope: (scope: FeedScope) => void;
  /** 换视图；顺带改一部分筛选（比如管理订阅里点源名 = 回动态只看这个源）。 */
  setFeedView: (view: FeedView, patch?: Partial<FeedFilters>) => void;
  setFilters: (patch: Partial<FeedFilters>) => void;
  /** 只看这个源：订阅源筛选换成只有它；当前范围装不下就换到它所在的主题（见 feedTable.focusFeedState）。 */
  focusFeed: (feedId: string) => void;
  /** 筛选回到默认（今天 / 全部状态 / 不搜 / 不按主题、订阅源筛）。 */
  resetFilters: () => void;
  setManageFilters: (patch: Partial<ManageFilters>) => void;
  resetManageFilters: () => void;
  setManageSort: (sort: FeedSort) => void;
  markSeen: (itemId: string) => Promise<void>;
  /** 某个主题的「全部标记已看」（侧栏右键）：认主题不认筛选。 */
  markFolderSeen: (folderId: string) => Promise<void>;
  /**
   * 一批源的未看一次标成已看（不看时间筛选）。返回这次真被改的条目 id（撤销要把它们恢复成 unseen）；
   * 落库失败回滚并报错，返回 null。
   */
  markFeedsSeen: (feedIds: string[]) => Promise<string[] | null>;
  /** 一批条目改状态（删除消息 = 置 ignored）；乐观更新，失败回滚并报错，返回是否成功。 */
  setItemsStatus: (itemIds: string[], status: FeedItemStatus) => Promise<boolean>;
  /** 收录到未归类：返回落库后的 bookId（幂等，已收过的还旧账）。 */
  save: (itemId: string) => Promise<string>;
  /** 同 save，另报这次是否新建了资料、收录前是什么状态（撤销收录用）。 */
  saveWithOrigin: (itemId: string) => Promise<SaveOrigin>;
  /** 撤销收录：条目退回收录前的状态、去向清空。资料本身由调用方删。 */
  unsave: (itemId: string, status: FeedItemStatus) => Promise<void>;
  /** 打开条目时补全正文：只给摘要的源现抓一次全文，抓不动就静默（UI 退化成摘要）。 */
  ensureContent: (itemId: string) => Promise<void>;
  refreshUnseenToday: () => Promise<void>;
  /** 手动刷新：立刻跑一轮调度（到期的源），结果照常由调度回调拽上屏。 */
  refreshNow: () => Promise<void>;
  /**
   * 管理订阅里「重试」：不管到没到期，单拉这一个源（与调度器同一层，失败照样记进 last_error），
   * 之后重读源、条目与未看计数，按拉取后的 failCount / lastError 判成败；失败带上原因。
   */
  retryFeed: (feedId: string) => Promise<{ ok: boolean; error?: string }>;
  /** 贴一个地址就订上：自动发现 feed 地址 → 登记 → 抓图标 → 立刻拉一轮。folderId = 直接放进哪个主题（缺省未分类）。 */
  addFeed: (url: string, folderId?: string | null) => Promise<Feed>;
  updateFeed: (feedId: string, patch: FeedPatch) => Promise<void>;
  /** 立即删源（连条目）。界面上的取消订阅走 unsubscribeFeeds（可撤销）；这条留给 MCP 删源。 */
  deleteFeed: (feedId: string) => Promise<void>;
  /** 立即删多个源（各自连条目一起删），最后统一重读一遍。也用于撤销刚订上的源（没有用户状态，直接删）。 */
  deleteFeeds: (feedIds: string[]) => Promise<void>;
  /**
   * 取消订阅（界面上所有入口都走它）：立刻从界面拿掉，UNSUBSCRIBE_UNDO_MS 后才真删（连条目）。
   * 返回撤销函数：窗口内调用就原样恢复；已经真删了再调用什么也不做。
   */
  unsubscribeFeeds: (feedIds: string[]) => () => void;
  /** 一批源一起放进主题（null = 未分类）；乐观更新，失败回滚并报错，返回是否成功。 */
  setFeedsFolder: (feedIds: string[], folderId: string | null) => Promise<boolean>;
  /** 一批源一起暂停 / 恢复更新；乐观更新，失败回滚并报错，返回是否成功。 */
  setFeedsEnabled: (feedIds: string[], enabled: boolean) => Promise<boolean>;
  /** 新建主题排在最后；名字 trim 后为空用「未命名主题」。 */
  createFolder: (name?: string) => Promise<FeedFolder>;
  /** 改名；trim 后为空则不改。 */
  renameFolder: (folderId: string, name: string) => Promise<void>;
  /** 删主题只拆主题，源退回未分类；返回退回未分类的源数。 */
  deleteFolder: (folderId: string) => Promise<number>;
  /**
   * OPML 导入：url 重复的跳过（已有的源也不挪文件夹），返回真正新增的源 id（撤销订阅要按它删）。
   * 带分组名的新源落到同名文件夹（没有就新建），不带的进 folderId（缺省未归类——在某个主题页里导入就落进那个主题）。
   * 撤销窗口里刚取消订阅的同一个源不重插，原地复活进这次的主题，也算新增。
   */
  importFeeds: (feeds: OpmlFeed[], folderId?: string | null) => Promise<string[]>;
  /** 从内置目录关注：与 OPML 导入同一条路（重复跳过、新增拉一轮），放进 folderId（缺省未归类），返回新增源的 id。 */
  followDirectoryFeeds: (feeds: DirectoryFeed[], folderId?: string | null) => Promise<string[]>;
}

/**
 * 拉一个源并把结果拽上屏：调度器每个源走它，「重试」也走它。
 * 拉完一个源就拽（scheduler 没有「一轮结束」的回调，而且边拉边上屏比等一整轮更像回事）；
 * 304 和无新增的那些不刷，免得每分钟白重排一次列表。
 */
async function fetchAndPublish(feed: Feed): Promise<FetchFeedResult> {
  // 撤销窗口里的源马上要删，不再敲人家的站
  if (pendingUnsubscribe.has(feed.id)) return { outcome: 'notModified', added: 0 };
  const result = await fetchFeed(feed);
  const store = useInboxStore.getState();
  useInboxStore.setState({ lastFetchedAt: Date.now() });
  if (result.added > 0 || result.outcome === 'failed') {
    await store.loadFeeds();
    await store.loadItems();
    await store.refreshUnseenToday();
  }
  return result;
}

/** 取消订阅后把这些源从订阅源筛选里拿掉。 */
function dropFromFeedFilter(feedIds: string[]) {
  const { filters } = useInboxStore.getState();
  if (!filters.feedIds.some(id => feedIds.includes(id))) return;
  useInboxStore.setState({ filters: { ...filters, feedIds: filters.feedIds.filter(id => !feedIds.includes(id)) } });
}

export const useInboxStore = create<InboxStore>((set, get) => ({
  feeds: [],
  folders: [],
  items: [],
  scope: { kind: 'all' },
  feedView: 'stream',
  filters: defaultFilters(),
  manageFilters: defaultManageFilters(),
  manageSort: DEFAULT_SORT,
  loading: false,
  unseenTodayCount: 0,
  lastFetchedAt: null,

  async init() {
    set({ loading: true });
    try {
      await Promise.all([get().loadFeeds(), get().loadFolders(), get().loadItems(), get().refreshUnseenToday()]);
    } finally {
      set({ loading: false });
    }
    if (scheduler) return;
    scheduler = createFeedScheduler({ repo: feedRepo, fetchFeed: fetchAndPublish });
    scheduler.start();
  },

  async loadFeeds() {
    const feeds = await feedRepo.listFeeds();
    set({ feeds: feeds.filter(f => !pendingUnsubscribe.has(f.id)) });
  },

  async loadFolders() {
    set({ folders: await feedRepo.listFolders() });
  },

  async loadItems() {
    const items = await feedRepo.listItems({ statuses: LISTED_STATUSES, limit: ITEM_LIMIT });
    set({ items: items.filter(i => !pendingUnsubscribe.has(i.feedId)) });
  },

  setScope(scope) {
    set({
      scope,
      filters: { ...get().filters, q: '', folderIds: [], feedIds: [] },
      manageFilters: { ...get().manageFilters, q: '', folderIds: [] },
    });
  },

  setFeedView(feedView, patch) {
    set(patch ? { feedView, filters: { ...get().filters, ...patch } } : { feedView });
  },

  setFilters(patch) {
    set({ filters: { ...get().filters, ...patch } });
  },

  focusFeed(feedId) {
    const { scope, filters, feeds, folders } = get();
    set(focusFeedState(scope, filters, feedId, feeds, folders));
  },

  resetFilters() {
    set({ filters: defaultFilters() });
  },

  setManageFilters(patch) {
    set({ manageFilters: { ...get().manageFilters, ...patch } });
  },

  resetManageFilters() {
    set({ manageFilters: defaultManageFilters() });
  },

  setManageSort(manageSort) {
    set({ manageSort });
  },

  /** 点开即已看：库里改一行，内存里就地改一条（列表不重排，红点跟着重算）。 */
  async markSeen(itemId) {
    const item = get().items.find(i => i.id === itemId);
    if (!item || item.status !== 'unseen') return;
    await feedRepo.setItemStatus(itemId, 'seen');
    set({ items: get().items.map(i => (i.id === itemId ? { ...i, status: 'seen' } : i)) });
    await get().refreshUnseenToday();
  },

  /** 主题右键「全部标记已看」：逐个成员源走 markFeedSeen 那条 UPDATE，内存里一次改完。 */
  async markFolderSeen(folderId) {
    const feedIds = new Set(get().feeds.filter(f => f.folderId === folderId).map(f => f.id));
    const targets = get().items.filter(i => feedIds.has(i.feedId) && i.status === 'unseen');
    if (!targets.length) return;
    for (const feedId of new Set(targets.map(i => i.feedId))) await feedRepo.markFeedSeen(feedId);
    const ids = new Set(targets.map(i => i.id));
    set({ items: get().items.map(i => (ids.has(i.id) ? { ...i, status: 'seen' } : i)) });
    await get().refreshUnseenToday();
  },

  async markFeedsSeen(feedIds) {
    const wanted = new Set(feedIds);
    const ids = get().items.filter(i => wanted.has(i.feedId) && i.status === 'unseen').map(i => i.id);
    if (!ids.length) return [];
    return (await get().setItemsStatus(ids, 'seen')) ? ids : null;
  },

  async setItemsStatus(itemIds, status) {
    if (!itemIds.length) return true;
    const ids = new Set(itemIds);
    const before = new Map(get().items.filter(i => ids.has(i.id)).map(i => [i.id, i.status]));
    set({ items: get().items.map(i => (ids.has(i.id) ? { ...i, status } : i)) });
    try {
      await feedRepo.setItemsStatus(itemIds, status);
    } catch (e) {
      set({ items: get().items.map(i => (before.has(i.id) ? { ...i, status: before.get(i.id)! } : i)) });
      reportWriteError(e);
      return false;
    }
    await get().refreshUnseenToday();
    return true;
  },

  async save(itemId) {
    return (await get().saveWithOrigin(itemId)).bookId;
  },

  /**
   * 收录后条目就地变「已收录」并记住去向——「已收录到 X」标签靠 savedBookId 查归属、整屏阅读。
   * 幂等在 saveToLibrary 那层，这里只管把结果落回内存。
   */
  async saveWithOrigin(itemId) {
    const item = get().items.find(i => i.id === itemId);
    if (!item) throw new Error(i18n.t('feeds:errors.itemGone'));
    const feed = get().feeds.find(f => f.id === item.feedId);
    if (!feed) throw new Error(i18n.t('feeds:errors.itemFeedDeleted'));
    const prevStatus = item.status;
    const { bookId, created } = await saveToLibrary(item, feed);
    set({ items: get().items.map(i => (i.id === itemId ? { ...i, status: 'saved', savedBookId: bookId } : i)) });
    await get().refreshUnseenToday();
    return { bookId, created, prevStatus };
  },

  async unsave(itemId, status) {
    await feedRepo.unmarkSaved(itemId, status);
    set({ items: get().items.map(i => (i.id === itemId ? { ...i, status, savedBookId: null } : i)) });
    await get().refreshUnseenToday();
  },

  /**
   * 只给摘要的源（多数镜像源）在阅读页现抓一次全文，落库后内存里就地补上这一条。
   * 抓取走资料导入的同一条链路，所以抓回来的正文与「收录」拿到的完全一致——
   * 补写之后再收录就走「正文已在手」的分支，不会再抓一遍。
   *
   * 抓不动不是错误（很多站点拦爬虫），静默返回让阅读页退回摘要视图。
   */
  async ensureContent(itemId) {
    const item = get().items.find(i => i.id === itemId);
    if (!item || item.contentHtml || !item.link) return;
    // YouTube 视频页跑 Readability 只会抓到一堆杂物：不抓，阅读面板直接嵌播放器
    if (getYouTubeVideoId(item.link)) return;
    const running = contentFetches.get(itemId);
    if (running) return running;

    const link = item.link;
    const task = (async () => {
      try {
        const html = await fetchFullContent(link);
        if (!html) return;
        await feedRepo.updateItemContent(itemId, html);
        set({ items: get().items.map(i => (i.id === itemId ? { ...i, contentHtml: html } : i)) });
      } catch {
        /* 抓取或补写失败都由 UI 退化，不打断阅读 */
      } finally {
        contentFetches.delete(itemId);
      }
    })();
    contentFetches.set(itemId, task);
    return task;
  },

  async refreshUnseenToday() {
    set({ unseenTodayCount: await feedRepo.countUnseenSince(startOfDay(Date.now())) });
  },

  /**
   * 手动刷新走调度器自己那一轮：并发上限、失败兜底、14 天归档 sweep 都在里面，
   * 这里再写一遍等于两份口径。没到间隔的源本轮不拉——按点刷新不该变成挨个敲人家的站。
   */
  async refreshNow() {
    if (!scheduler) return;
    set({ loading: true });
    try {
      await scheduler.runOnce();
    } finally {
      set({ loading: false });
    }
  },

  async retryFeed(feedId) {
    const feed = get().feeds.find(f => f.id === feedId);
    if (!feed) return { ok: false, error: i18n.t('feeds:errors.feedGone') };
    let thrown: string | undefined;
    try {
      await fetchAndPublish(feed);
    } catch (e) {
      // fetchFeed 自己会把拉取错误记进库；能抛到这里的是落库本身出了错
      thrown = e instanceof Error ? e.message : String(e);
    }
    await get().loadFeeds();
    await get().loadItems();
    await get().refreshUnseenToday();
    const after = get().feeds.find(f => f.id === feedId);
    if (!thrown && after && after.failCount === 0 && !after.lastError) return { ok: true };
    return { ok: false, error: thrown ?? after?.lastError ?? i18n.t('feeds:errors.fetchFailed') };
  },

  async addFeed(rawUrl, folderId = null) {
    // 不带协议的域名、X 的 @handle 也能直接订（MCP 与面板之外的入口不一定先归一过）
    const url = normalizeFeedAddress(rawUrl);
    // rsshub:// 是路由不是网址，发现那一套（当页面找 link[rel=alternate]、探 /feed）对它没意义：
    // 直接拿当前实例拉一把校验，但**入库存原始地址**，换实例时这些源不用动。
    const rssHub = isRssHubUrl(url);
    const discovered = rssHub ? { feedUrl: url.trim(), iconUrl: undefined } : await discoverFeed(url);
    if (!discovered) {
      throw new Error(i18n.t('feeds:errors.noPublicFeed'));
    }
    // 同一个 X 账号只订一次：x.com/h、x.com/h?reposts=1、rsshub 推特路由都算同一个（地址不同，库里 UNIQUE 拦不住）
    const xHandle = xHandleOf(discovered.feedUrl);
    const sameAccount = xHandle ? get().feeds.find(f => xHandleOf(f.url) === xHandle) : undefined;
    if (sameAccount) {
      throw new Error(i18n.t('feeds:errors.xAlreadySubscribed', { handle: xHandle, title: sameAccount.title }));
    }
    const requestUrl = resolveFeedUrl(discovered.feedUrl);
    // 源的名字用 feed 自报的标题，取不到就退回域名（rsshub 退回路由本身）——左栏总得有个能认的词。
    let title = rssHub ? discovered.feedUrl.slice('rsshub://'.length) : new URL(discovered.feedUrl).hostname;
    let siteUrl: string | null = null;
    try {
      const { parse } = await fetchFeedDocument(discovered.feedUrl, appFetch, { headers: { 'User-Agent': 'Wenji/1.0' } });
      const parsed = await parse();
      if (parsed.title) title = parsed.title;
      siteUrl = parsed.siteUrl;
    } catch (e) {
      // rsshub 路由没有「发现」那步兜底，这一把拉不动就是真拉不动，早说比订上一个死源强
      if (rssHub) throw new Error(i18n.t('feeds:errors.rssHubFailed', { reason: e instanceof Error ? e.message : String(e) }));
      /* 名字取不到不算失败，先订上，拉取那步自己会记错误 */
    }
    // 平台那边给的名字（苹果播客节目名）比 feed 自报的更可靠
    if ('title' in discovered && discovered.title) title = discovered.title;
    const feed = await feedRepo.insertFeed({ title, url: discovered.feedUrl, siteUrl, folderId });
    await get().loadFeeds();
    // 图标是装饰，抓它不该拖住「添加完了没有」——脱开这条链子自己慢慢抓，回来再补一行
    void fetchFavicon(discovered.iconUrl, siteUrl ?? requestUrl).then(async iconDataUrl => {
      if (!iconDataUrl) return;
      await get().updateFeed(feed.id, { iconDataUrl });
    }).catch(() => {});
    await fetchFeed(feed);
    await get().loadFeeds();
    await get().loadItems();
    await get().refreshUnseenToday();
    return feed;
  },

  async updateFeed(feedId, patch) {
    await feedRepo.updateFeed(feedId, patch);
    set({ feeds: get().feeds.map(f => (f.id === feedId ? { ...f, ...patch } : f)) });
  },

  /** 删源连它的条目一起走（repo 里级联），并把它从订阅源筛选里拿掉（筛选只剩它时回到订阅源表格）。 */
  async deleteFeed(feedId) {
    await feedRepo.deleteFeed(feedId);
    dropFromFeedFilter([feedId]);
    await get().loadFeeds();
    await get().loadItems();
    await get().refreshUnseenToday();
  },

  async deleteFeeds(feedIds) {
    if (!feedIds.length) return;
    dropFromFeedFilter(feedIds);
    try {
      for (const feedId of feedIds) await feedRepo.deleteFeed(feedId);
    } finally {
      await get().loadFeeds();
      await get().loadItems();
      await get().refreshUnseenToday();
    }
  },

  unsubscribeFeeds(feedIds) {
    const known = new Set(get().feeds.map(f => f.id));
    const ids = [...new Set(feedIds)].filter(id => known.has(id) && !pendingUnsubscribe.has(id));
    if (!ids.length) return () => {};
    const gone = new Set(ids);
    const reload = async () => {
      await get().loadFeeds();
      await get().loadItems();
      await get().refreshUnseenToday();
    };
    // 真删开始（或撤销过）之后再撤销就是 noop：删到一半不能再「恢复」
    const batch: UnsubscribeBatch = { settled: false };
    const inBatch = (id: string) => pendingUnsubscribe.get(id)?.batch === batch;
    const release = () => { for (const id of ids) if (inBatch(id)) pendingUnsubscribe.delete(id); };
    const commit = async () => {
      batch.settled = true;
      try {
        // 窗口内被重新订阅（复活）的已不在本批，不删
        for (const id of ids) if (inBatch(id)) await feedRepo.deleteFeed(id);
      } catch (e) {
        // 删到一半失败：没删掉的出了 pending 会随重读回到界面，用户看得到哪些还在
        reportWriteError(e);
      } finally {
        release();
        await reload();
      }
    };
    const timer = setTimeout(() => void commit(), UNSUBSCRIBE_UNDO_MS);
    const urls = new Map(get().feeds.map(f => [f.id, f.url]));
    for (const id of ids) pendingUnsubscribe.set(id, { url: urls.get(id)!, batch });
    dropFromFeedFilter(ids);
    set({
      feeds: get().feeds.filter(f => !gone.has(f.id)),
      items: get().items.filter(i => !gone.has(i.feedId)),
    });
    return () => {
      if (batch.settled) return;
      batch.settled = true;
      clearTimeout(timer);
      release();
      void reload();
    };
  },

  async setFeedsFolder(feedIds, folderId) {
    if (!feedIds.length) return true;
    const ids = new Set(feedIds);
    const before = new Map(get().feeds.filter(f => ids.has(f.id)).map(f => [f.id, f.folderId]));
    set({ feeds: get().feeds.map(f => (ids.has(f.id) ? { ...f, folderId } : f)) });
    try {
      await feedRepo.setFeedsFolder(feedIds, folderId);
      return true;
    } catch (e) {
      set({ feeds: get().feeds.map(f => (before.has(f.id) ? { ...f, folderId: before.get(f.id)! } : f)) });
      reportWriteError(e);
      return false;
    }
  },

  async setFeedsEnabled(feedIds, enabled) {
    if (!feedIds.length) return true;
    const ids = new Set(feedIds);
    const before = new Map(get().feeds.filter(f => ids.has(f.id)).map(f => [f.id, f.enabled]));
    set({ feeds: get().feeds.map(f => (ids.has(f.id) ? { ...f, enabled } : f)) });
    try {
      await feedRepo.setFeedsEnabled(feedIds, enabled);
      return true;
    } catch (e) {
      set({ feeds: get().feeds.map(f => (before.has(f.id) ? { ...f, enabled: before.get(f.id)! } : f)) });
      reportWriteError(e);
      return false;
    }
  },

  async createFolder(name) {
    const folder = await feedRepo.insertFolder(name?.trim() || DEFAULT_FOLDER_NAME);
    set({ folders: [...get().folders, folder] });
    return folder;
  },

  async renameFolder(folderId, name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    await feedRepo.renameFolder(folderId, trimmed);
    set({ folders: get().folders.map(f => (f.id === folderId ? { ...f, name: trimmed } : f)) });
  },

  /** 成员退回未分类（不取消订阅）；正看着这个主题就退回「全部」，免得主区空着没解释。 */
  async deleteFolder(folderId) {
    const released = get().feeds.filter(f => f.folderId === folderId).length;
    await feedRepo.deleteFolder(folderId);
    set({
      folders: get().folders.filter(f => f.id !== folderId),
      feeds: get().feeds.map(f => (f.folderId === folderId ? { ...f, folderId: null } : f)),
    });
    const { scope } = get();
    if (scope.kind === 'folder' && scope.folderId === folderId) get().setScope({ kind: 'all' });
    return released;
  },

  async importFeeds(feeds, defaultFolderId = null) {
    const existing = new Set(get().feeds.map(f => f.url));
    // 分组名 → 文件夹 id：同名文件夹有多个时认侧栏里排前面的那个；没有的等真有新源要放进去才建，
    // 免得一组源全都已订阅时凭空多出一个空文件夹。
    const folderByName = new Map<string, string>();
    for (const folder of get().folders) {
      const key = folder.name.trim();
      if (!folderByName.has(key)) folderByName.set(key, folder.id);
    }
    const added: string[] = [];
    for (const feed of feeds) {
      if (existing.has(feed.url)) continue;
      existing.add(feed.url);
      // 单条登记失败（url 上的 UNIQUE 或畸形行）不该让剩下的一起回滚，跳过继续
      try {
        const folderName = feed.folder?.trim();
        let folderId: string | null = defaultFolderId;
        if (folderName) {
          folderId = folderByName.get(folderName) ?? null;
          if (!folderId) {
            folderId = (await get().createFolder(folderName)).id;
            folderByName.set(folderName, folderId);
          }
        }
        // 撤销窗口里刚取消订阅的同一个源：库里那行还在（插入会撞 url 唯一约束），把它从待删里摘出来、换到这次选的主题，
        // 算作这次新增——这次订阅的「撤销」照样删它。同批其它源照常到点删除。
        const revived = revivePendingUnsubscribe(feed.url);
        if (revived) {
          await feedRepo.setFeedsFolder([revived], folderId);
          added.push(revived);
          continue;
        }
        const inserted = await feedRepo.insertFeed({ title: feed.title, url: feed.url, siteUrl: feed.siteUrl ?? null, folderId });
        added.push(inserted.id);
      } catch {
        /* 跳过这一条 */
      }
    }
    await get().loadFeeds();
    // 新源都还没拉过，一律算到期，交给调度器跑一轮（并发上限也在它那儿）
    if (added.length) await scheduler?.runOnce();
    await get().loadItems();
    await get().refreshUnseenToday();
    return added;
  },

  // 目录条目比 OPML 少一个 siteUrl（首页地址等首次拉取后由 feed 自报），其余同形，直接借道 importFeeds。
  // 不带分组名，全都进 folderId 指定的主题（缺省未归类）。
  async followDirectoryFeeds(feeds, folderId = null) {
    return get().importFeeds(feeds.map(feed => ({ title: feed.title, url: feed.url })), folderId);
  },
}));

/**
 * 左栏红点的口径：还有没看过的条目的那些源。不掐时间——昨天到的没扫也该亮着，
 * 与顶栏那颗「今天新到」的红点各说各的（§5.3）。
 *
 * 返回新 Set，不要直接作为 zustand selector 传给 hook，会无限重渲。
 */
export function unseenFeedIds(items: FeedItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.status === 'unseen') ids.add(item.feedId);
  }
  return ids;
}
