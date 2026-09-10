/**
 * feed/directory.ts — 内置精选订阅目录（随 app 走的静态清单）。
 *
 * 目录是一份 JSON（src/data/feedDirectory.json），不联网、不缓存、不更新：发版时带什么就是什么，
 * 活性由 `pnpm feeds:verify` 在发版前跑一遍兜住（scripts/verify-feed-directory.mjs）。
 * 这里只做三件事：把 JSON 拿回来时钉上类型、搜索时按关键字过滤，以及判断某个地址是不是目录里的源。
 */
import raw from '@/data/feedDirectory.json';
import type { Feed } from './types';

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

/** 这个地址是不是内置目录里的源——「我的导入」与「精选目录」两拨源就靠它分家。 */
export function isDirectoryUrl(url: string, directory: FeedDirectory): boolean {
  return directory.categories.some(category => category.feeds.some(feed => feed.url === url));
}

/**
 * 把库里的源按「来自目录」还是「自己加的」拆开：管理面板第一个标签只放后者。
 * 目录地址一次收成 Set 供行内反复查（每行都要判「已关注没有」）。
 */
export function splitFeedsByDirectory(feeds: Feed[], directory: FeedDirectory): {
  imported: Feed[];
  directoryUrls: Set<string>;
} {
  const directoryUrls = new Set(directory.categories.flatMap(c => c.feeds.map(f => f.url)));
  return { imported: feeds.filter(feed => !directoryUrls.has(feed.url)), directoryUrls };
}
