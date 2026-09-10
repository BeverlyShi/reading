/**
 * feed/directory.ts — 内置精选订阅目录（随 app 走的静态清单）。
 *
 * 目录是一份 JSON（src/data/feedDirectory.json），不联网、不缓存、不更新：发版时带什么就是什么，
 * 活性由 `pnpm feeds:verify` 在发版前跑一遍兜住（scripts/verify-feed-directory.mjs）。
 * 这里只做两件事：把 JSON 拿回来时钉上类型，以及搜索时按关键字过滤。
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
}

export interface DirectoryCategory {
  id: string;
  title: string;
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

/**
 * 按关键字过滤：标题、说明、地址三处任一命中即留，大小写不敏感。
 * 空关键字原样返回（面板此时走的是分类视图）；过滤后一条不剩的分类整个去掉，
 * 免得跨分类的扁平结果里冒出一堆空标题。
 */
export function searchDirectory(categories: DirectoryCategory[], keyword: string): DirectoryCategory[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return categories;
  const hit = (feed: DirectoryFeed) =>
    feed.title.toLowerCase().includes(needle) ||
    feed.desc.toLowerCase().includes(needle) ||
    feed.url.toLowerCase().includes(needle);
  return categories
    .map(category => ({ ...category, feeds: category.feeds.filter(hit) }))
    .filter(category => category.feeds.length > 0);
}
