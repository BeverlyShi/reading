/**
 * feed/directory.ts — 内置精选订阅目录（随 app 走的静态清单）。
 *
 * 目录是一份 JSON（src/data/feedDirectory.json），不联网、不缓存、不更新：发版时带什么就是什么，
 * 活性由 `pnpm feeds:verify` 在发版前跑一遍兜住（scripts/verify-feed-directory.mjs）。
 * 这里只把 JSON 拿回来时钉上类型；发现页怎么摊平、怎么筛见 discoverTable。
 */
import raw from '@/data/feedDirectory.json';

/** 目录里的一个源；比 feeds 表少得多——真正的标题、图标等首次拉取后由 feed 自报。 */
export interface DirectoryFeed {
  title: string;
  url: string;
  /** 只有中英两种，决定行尾那个语言小标签。 */
  lang: 'en' | 'zh';
  /** 一句话说明（发现页的「介绍」列），搜索也吃这一段。 */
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
