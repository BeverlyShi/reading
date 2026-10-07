/**
 * feed/directory.ts — 内置精选订阅目录（随 app 走的静态清单）。
 *
 * 目录是一份 JSON（src/data/feedDirectory.json），不联网、不缓存、不更新：发版时带什么就是什么，
 * 活性由 `pnpm feeds:verify` 在发版前跑一遍兜住（scripts/verify-feed-directory.mjs）。
 * 这里只做两件事：把 JSON 拿回来时钉上类型、按关键字 / 语言 / 标记过滤。
 *
 * 源上可带几个标记（tags）：付费墙、高频、公众号三种是「订了可能不想要」的提醒，发现页可一键隐藏；
 * 可能拉不到、未验证两种是活性上的已知风险，只展示不隐藏，`pnpm feeds:verify` 也只把它们当警告。
 */
import raw from '@/data/feedDirectory.json';

/** 目录里的一个源；比 feeds 表少得多——真正的标题、图标等首次拉取后由 feed 自报。 */
export interface DirectoryFeed {
  title: string;
  url: string;
  /** 只有中英两种，决定行尾那个语言小标签。 */
  lang: 'en' | 'zh';
  /** 一句话说明，搜索也吃这一段。 */
  desc: string;
  tags?: DirectoryFeedTag[];
}

/**
 * paywall 付费墙（全文要订阅）；frequent 每周超过 50 篇；wechat 公众号经第三方服务转 RSS；
 * guarded 站点开着人机验证，部分网络下拉取会失败；unverified 收录时连不上、现状未确认。
 * guarded 与 unverified 不会同时出现。
 */
export type DirectoryFeedTag = 'paywall' | 'frequent' | 'wechat' | 'guarded' | 'unverified';

/** 发现页「筛选」里可以一键隐藏的那几种标记。 */
export type HideableFeedTag = 'paywall' | 'frequent' | 'wechat';

export interface DirectoryCategory {
  id: string;
  title: string;
  /** 一句话说明，显示在分类标题下面。 */
  desc?: string;
  feeds: DirectoryFeed[];
}

export interface FeedDirectory {
  version: number;
  /** 目录本身的更新日期（YYYY-MM-DD），面板底部那行小字用它。 */
  updatedAt: string;
  categories: DirectoryCategory[];
}

export function loadFeedDirectory(): FeedDirectory {
  return raw as FeedDirectory;
}

export interface DirectoryFilter {
  keyword?: string;
  lang?: 'all' | 'zh' | 'en';
  /** 带有其中任一标记的源整条去掉。 */
  hide?: ReadonlySet<HideableFeedTag>;
}

/**
 * 按关键字、语言、隐藏标记过滤，三个条件同时成立才留。
 * 关键字看标题、说明、地址三处任一命中，大小写不敏感。
 * 条件全空原样返回（面板此时走的是分类视图）；过滤后一条不剩的分类整个去掉，
 * 免得面板里冒出一堆空分类。
 */
export function filterDirectory(
  categories: DirectoryCategory[],
  { keyword = '', lang = 'all', hide }: DirectoryFilter,
): DirectoryCategory[] {
  const needle = keyword.trim().toLowerCase();
  const hiding = hide && hide.size > 0;
  if (!needle && lang === 'all' && !hiding) return categories;
  const keep = (feed: DirectoryFeed) =>
    (lang === 'all' || feed.lang === lang) &&
    (!hiding || !feed.tags?.some(tag => hide.has(tag as HideableFeedTag))) &&
    (!needle ||
      feed.title.toLowerCase().includes(needle) ||
      feed.desc.toLowerCase().includes(needle) ||
      feed.url.toLowerCase().includes(needle));
  return categories
    .map(category => ({ ...category, feeds: category.feeds.filter(keep) }))
    .filter(category => category.feeds.length > 0);
}
