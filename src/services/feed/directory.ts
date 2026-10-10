/**
 * feed/directory.ts — 内置精选订阅目录（随 app 走的静态清单）。
 *
 * 目录是一份 JSON（src/data/feedDirectory.json），不联网、不缓存、不更新：发版时带什么就是什么，
 * 活性由 `pnpm feeds:verify` 在发版前跑一遍兜住（scripts/verify-feed-directory.mjs）。
 * 这里只把 JSON 拿回来时钉上类型；发现页怎么摊平、怎么筛见 discoverTable。
 *
 * 源上可带几个标记（tags）：付费墙、高频、公众号三种是「订了可能不想要」的提醒，发现页可一键隐藏；
 * 可能拉不到、未验证两种是活性上的已知风险，只展示不隐藏，`pnpm feeds:verify` 也只把它们当警告。
 */
import raw from '@/data/feedDirectory.json';
import { currentUiLanguage, type UiLanguage } from '@/i18n';

/** 目录里的一个源；比 feeds 表少得多——真正的标题、图标等首次拉取后由 feed 自报。 */
export interface DirectoryFeed {
  title: string;
  url: string;
  /** 只有中英两种，决定行尾那个语言小标签。 */
  lang: 'en' | 'zh';
  /** 一句话说明（发现页的「介绍」列），搜索也吃这一段。 */
  desc: string;
  /** 英文界面用的一句话说明；只有英文源才有。 */
  descEn?: string;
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
  /** 英文界面用的分类名；只有含英文源的分类才有。 */
  titleEn?: string;
  /** 一句话说明，显示在分类标题下面。 */
  desc?: string;
  /** 英文界面用的分类说明；只有含英文源的分类才有。 */
  descEn?: string;
  feeds: DirectoryFeed[];
}

export interface FeedDirectory {
  version: number;
  /** 目录本身的更新日期（YYYY-MM-DD），面板底部那行小字用它。 */
  updatedAt: string;
  categories: DirectoryCategory[];
}

/** 全量目录（不分界面语言）；MCP 等需要全部源的地方用它，发现页用 loadLocalizedFeedDirectory。 */
export function loadFeedDirectory(): FeedDirectory {
  return raw as FeedDirectory;
}

/**
 * 按界面语言裁剪目录：中文原样返回；英文只留英文源，分类名、说明换成英文字段（缺了退回中文），
 * 源一个不剩的分类整个去掉。
 */
export function localizeFeedDirectory(dir: FeedDirectory, lang: UiLanguage): FeedDirectory {
  if (lang === 'zh') return dir;
  const categories: DirectoryCategory[] = [];
  for (const category of dir.categories) {
    const feeds = category.feeds
      .filter(feed => feed.lang === 'en')
      .map(feed => ({ ...feed, desc: feed.descEn ?? feed.desc }));
    if (!feeds.length) continue;
    categories.push({
      ...category,
      title: category.titleEn ?? category.title,
      ...(category.desc !== undefined ? { desc: category.descEn ?? category.desc } : {}),
      feeds,
    });
  }
  return { ...dir, categories };
}

/** 发现页用：按当前界面语言裁剪过的目录。 */
export function loadLocalizedFeedDirectory(): FeedDirectory {
  return localizeFeedDirectory(loadFeedDirectory(), currentUiLanguage());
}
