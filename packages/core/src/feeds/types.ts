/**
 * feed/types.ts — 收件箱数据形状（迁移 v102 两张表 + v104/v105 订阅文件夹的 TS 侧对应）。
 *
 * 两组类型分工明确：`Feed` / `FeedItem` 是**库里的行**（camelCase，字段与列一一对应）；
 * `ParsedFeed` / `ParsedItem` 是**刚解析出来、还没落库的东西**（没有 id、没有 feedId、
 * 没有 fetchedAt / status，这些由入库侧现给）。解析层因此不需要知道库的存在。
 */

/**
 * 条目的一生：unseen（新到）→ seen（扫过一眼）→ saved（已收录）/ ignored（不要）；
 * 14 天没处理的由调度器 sweep 成 archived，不再出现在收件箱里。
 */
export type FeedItemStatus = 'unseen' | 'seen' | 'saved' | 'ignored' | 'archived';

/** 一个订阅源（feeds 表一行）。 */
export interface Feed {
  id: string;
  title: string;
  /** feed 地址（RSS/Atom/RDF/JSON Feed），全库唯一。 */
  url: string;
  /** 站点主页，用于 UI 上「打开原站」；feed 没给就为空。 */
  siteUrl: string | null;
  /** favicon 转成的 data URL；抓不到为空，UI 用首字母头像兜底。 */
  iconDataUrl: string | null;
  /** 拉取间隔（分钟）。 */
  intervalMin: number;
  enabled: boolean;
  /** 上次响应的 ETag / Last-Modified，下次拉取带上做条件请求。 */
  etag: string | null;
  lastModified: string | null;
  lastFetchedAt: number | null;
  lastError: string | null;
  /** 连续失败次数，成功即归零；≥3 在源列表上红标。 */
  failCount: number;
  /** 所属订阅文件夹；NULL = 未归类（直接挂在侧栏「订阅」下）。 */
  folderId: string | null;
  createdAt: number;
}

/** 一个订阅文件夹（feed_folders 表一行）。只有一层，一个源最多属于一个文件夹。 */
export interface FeedFolder {
  id: string;
  /** 不唯一，同名由用户自己分辨。 */
  name: string;
  /** 侧栏顺序，升序。 */
  sortOrder: number;
  createdAt: number;
}

/** 一条已入库的条目（feed_items 表一行）。 */
export interface FeedItem {
  id: string;
  feedId: string;
  /** feed 自带的 guid；缺失时是 link 归一化后的哈希（见 parseFeed.ts）。 */
  guid: string;
  title: string;
  link: string | null;
  /** 纯文本摘要，≤ 300 字。 */
  summary: string | null;
  /** feed 自带的全文，可空（没有就等收录时走 Readability 取）。 */
  contentHtml: string | null;
  publishedAt: number | null;
  fetchedAt: number;
  status: FeedItemStatus;
  /** 收录后指向 books.id。 */
  savedBookId: string | null;
}

/** 解析出来的一条条目（还没落库）。 */
export interface ParsedItem {
  guid: string;
  title: string;
  link: string | null;
  summary: string | null;
  contentHtml: string | null;
  publishedAt: number | null;
}

/** 解析出来的一份 feed（还没落库）。 */
export interface ParsedFeed {
  title: string;
  siteUrl: string | null;
  items: ParsedItem[];
}
