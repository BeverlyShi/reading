/**
 * feeds/repo.ts — feeds / feed_items / feed_folders 的读写（迁移 v102、v104/v105）。
 *
 * 2026-12（架构 v2 任务 B2）整份从界面（src/services/feed/feedRepo.ts）搬进 core：知识库服务用仓储的连接跑它，
 * 界面不再直接发这些 SQL（界面那个文件改成经 feeds.* 接口的薄壳）。行→对象由 toFeed / toFeedItem 收口；
 * SQL 拼装（列白名单、筛选条件）是顶部的纯函数，既能单测又不必在测试里起一个真库。
 */
import type { SqlExecutor } from '../db/types.js';
import { parseTerms } from '../tools/index.js';
import { decodeEntities } from './decodeEntities.js';
import type { Feed, FeedFolder, FeedItem, FeedItemStatus, ParsedItem } from './types.js';

// ── 行形状与映射 ────────────────────────────────────────────────────────────

interface FeedRow {
  id: string;
  title: string;
  url: string;
  site_url: string | null;
  icon_data_url: string | null;
  interval_min: number;
  enabled: number;
  etag: string | null;
  last_modified: string | null;
  last_fetched_at: number | null;
  last_error: string | null;
  fail_count: number;
  folder_id: string | null;
  created_at: number;
}

interface FeedFolderRow {
  id: string;
  name: string;
  sort_order: number;
  created_at: number;
}

interface FeedItemRow {
  id: string;
  feed_id: string;
  guid: string;
  title: string;
  link: string | null;
  summary: string | null;
  content_html: string | null;
  published_at: number | null;
  fetched_at: number;
  status: string;
  saved_book_id: string | null;
}

const STATUSES: FeedItemStatus[] = ['unseen', 'seen', 'saved', 'ignored', 'archived'];

export function toFeed(row: FeedRow): Feed {
  return {
    id: row.id,
    title: decodeEntities(row.title),
    url: row.url,
    siteUrl: row.site_url,
    iconDataUrl: row.icon_data_url,
    intervalMin: row.interval_min,
    enabled: row.enabled === 1,
    etag: row.etag,
    lastModified: row.last_modified,
    lastFetchedAt: row.last_fetched_at,
    lastError: row.last_error,
    failCount: row.fail_count,
    folderId: row.folder_id,
    createdAt: row.created_at,
  };
}

export function toFeedFolder(row: FeedFolderRow): FeedFolder {
  return { id: row.id, name: row.name, sortOrder: row.sort_order, createdAt: row.created_at };
}

// v102 之后、实体解码修复之前入库的条目带着未解码实体，INSERT OR IGNORE
// 不会被重抓覆盖，所以在读侧收口兜底；对干净数据幂等，不需要迁移。
export function toFeedItem(row: FeedItemRow): FeedItem {
  return {
    id: row.id,
    feedId: row.feed_id,
    guid: row.guid,
    title: decodeEntities(row.title),
    link: row.link,
    summary: row.summary === null ? null : decodeEntities(row.summary),
    contentHtml: row.content_html,
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
    // 脏值一律回落 unseen：读不懂的状态不该让整条流崩掉，最差就是多显示一条
    status: STATUSES.includes(row.status as FeedItemStatus) ? (row.status as FeedItemStatus) : 'unseen',
    savedBookId: row.saved_book_id,
  };
}

// ── SQL 拼装（纯函数）──────────────────────────────────────────────────────

/** 可改的源字段 → 列名的**运行时**白名单（同 canvas/dbUtil 的 SCOPE_COL 纪律：列名只能取自这里）。 */
const FEED_COLUMN: Record<keyof FeedPatch, string> = {
  title: 'title',
  url: 'url',
  siteUrl: 'site_url',
  iconDataUrl: 'icon_data_url',
  intervalMin: 'interval_min',
  enabled: 'enabled',
  etag: 'etag',
  lastModified: 'last_modified',
  lastFetchedAt: 'last_fetched_at',
  lastError: 'last_error',
  failCount: 'fail_count',
  folderId: 'folder_id',
};

export type FeedPatch = Partial<Omit<Feed, 'id' | 'createdAt'>>;

export interface ListItemsOptions {
  feedId?: string;
  statuses?: FeedItemStatus[];
  /** 只要这个时刻之后到达的（按 fetched_at 比）。 */
  since?: number;
  limit?: number;
}

/**
 * 条目流的查询：默认全源全状态，倒序按「发布时间，没有就用到达时间」——
 * 与 UI 的今天/昨天/更早分组同一把尺子，免得分组和排序打架。
 */
export function buildListItemsQuery(opts: ListItemsOptions = {}): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];

  if (opts.feedId) {
    where.push('feed_id = ?');
    params.push(opts.feedId);
  }
  if (opts.statuses?.length) {
    where.push(`status IN (${opts.statuses.map(() => '?').join(', ')})`);
    params.push(...opts.statuses);
  }
  if (opts.since != null) {
    where.push('fetched_at >= ?');
    params.push(opts.since);
  }

  let sql = 'SELECT * FROM feed_items';
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY COALESCE(published_at, fetched_at) DESC';
  if (opts.limit != null) {
    sql += ' LIMIT ?';
    params.push(opts.limit);
  }
  return { sql, params };
}

export interface SearchItemsOptions {
  feedId?: string;
  /** 只看这几个源（MCP 按分类筛）；空数组 = 一条都不要 */
  feedIds?: string[];
  statuses?: FeedItemStatus[];
  /** 时间窗，两端都含，按「发布时间，没有就用到达时间」比（与排序同一把尺子）。 */
  since?: number;
  until?: number;
  /** 关键词：按空格拆词，每个词都要是标题或摘要的子串（大小写不敏感）；引号括起的整句算一个词。 */
  query?: string;
  limit?: number;
}

/** LIKE 的通配符来自外部输入，先转义再拼，否则一个 % 就把过滤条件整个废掉。 */
function likeParam(keyword: string): string {
  return `%${keyword.toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
}

/**
 * 带时间窗与关键词的条目查询（MCP 的 check_feeds list）。时间窗按**拉到本机的时间**（fetched_at）算——
 * 「今天有什么更新」与速递的素材窗口同一个口径（工具面 V3 批 4，原来按发布时间）；按到达时间倒序。
 * 口径与 packages/core/src/node/deps.ts 的 listFeedItemsFromDb 逐条对齐（两个宿主必须同序同筛）。
 */
export function buildSearchItemsQuery(opts: SearchItemsOptions = {}): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];

  if (opts.feedId) {
    where.push('feed_id = ?');
    params.push(opts.feedId);
  }
  if (opts.feedIds) {
    // 空数组 = 这个分类下一个源都没有：IN () 不合法，写成恒假
    where.push(opts.feedIds.length ? `feed_id IN (${opts.feedIds.map(() => '?').join(', ')})` : '0');
    params.push(...opts.feedIds);
  }
  if (opts.statuses?.length) {
    where.push(`status IN (${opts.statuses.map(() => '?').join(', ')})`);
    params.push(...opts.statuses);
  }
  if (opts.since != null) {
    where.push('fetched_at >= ?');
    params.push(opts.since);
  }
  if (opts.until != null) {
    where.push('fetched_at <= ?');
    params.push(opts.until);
  }
  // 按词匹配（同 browse_topics search）：空格分开的每个词都要在标题或摘要里出现，引号括起的整句算一个词
  for (const term of opts.query ? parseTerms(opts.query) : []) {
    where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(COALESCE(summary, '')) LIKE ? ESCAPE '\\')");
    params.push(likeParam(term), likeParam(term));
  }

  let sql = 'SELECT * FROM feed_items';
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY fetched_at DESC';
  if (opts.limit != null) {
    sql += ' LIMIT ?';
    params.push(opts.limit);
  }
  return { sql, params };
}

/** 按 patch 里出现的键拼 UPDATE；一个键都没有则返回 null（调用方直接跳过写库）。 */
export function buildUpdateFeedSql(id: string, patch: FeedPatch): { sql: string; params: unknown[] } | null {
  const sets: string[] = [];
  const params: unknown[] = [];

  for (const key of Object.keys(patch) as Array<keyof FeedPatch>) {
    const column = FEED_COLUMN[key];
    if (!column) continue;
    const value = patch[key];
    if (value === undefined) continue;
    sets.push(`${column} = ?`);
    params.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
  }

  if (!sets.length) return null;
  params.push(id);
  return { sql: `UPDATE feeds SET ${sets.join(', ')} WHERE id = ?`, params };
}

/**
 * 批量 UPDATE：ids 按块拆成若干条 `… WHERE id IN (?, …)`（SQLite 单条语句的参数有上限），
 * 走同一批原子写——要么都改，要么都不改，乐观更新失败回滚时内存与库才对得上。
 */
const IN_CHUNK = 500;

export function buildUpdateByIdsBatch(
  table: 'feeds' | 'feed_items', set: string, value: unknown, ids: string[],
): BatchStatement[] {
  const statements: BatchStatement[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    statements.push({
      sql: `UPDATE ${table} SET ${set} = ? WHERE id IN (${chunk.map(() => '?').join(', ')})`,
      params: [value, ...chunk],
    });
  }
  return statements;
}

export interface NewFeed {
  title: string;
  url: string;
  siteUrl?: string | null;
  iconDataUrl?: string | null;
  intervalMin?: number;
  enabled?: boolean;
  /** 落到哪个文件夹；缺省未归类（目录订阅、添加来源都走缺省，只有 OPML 导入会带）。 */
  folderId?: string | null;
}

/** 批量写：一批语句同一个事务（服务里是仓储的 executeBatch） */
export type BatchStatement = { sql: string; params: unknown[] };

export interface FeedRepoDeps {
  db: SqlExecutor;
  batch: (statements: BatchStatement[]) => Promise<void>;
  /** 条目正文入库前消毒（入库侧把关；服务用 sanitize-html，界面进程内用 DOMPurify，同一份白名单口径） */
  sanitizeHtml: (html: string) => string;
}

/**
 * feeds / feed_items / feed_folders 的读写，跑在给定的连接上（服务：仓储；没有服务时：界面的连接）。
 */
export function createFeedRepo({ db, batch, sanitizeHtml }: FeedRepoDeps) {
  // ── feeds ──────────────────────────────────────────────────────────────────

  /** 全部订阅源，建的时间升序（左栏顺序 = 用户添加顺序）。 */
  async function listFeeds(): Promise<Feed[]> {
    const rows = await db.select<FeedRow[]>('SELECT * FROM feeds ORDER BY created_at');
    return rows.map(toFeed);
  }

  /**
   * 登记一个源。url 上有 UNIQUE，重复添加由 SQLite 挡（调用方接错转文案）。
     */
  async function insertFeed(input: NewFeed): Promise<Feed> {
    const feed: Feed = {
      id: crypto.randomUUID(),
      title: input.title,
      url: input.url,
      siteUrl: input.siteUrl ?? null,
      iconDataUrl: input.iconDataUrl ?? null,
      intervalMin: input.intervalMin ?? 60,
      enabled: input.enabled ?? true,
      etag: null,
      lastModified: null,
      lastFetchedAt: null,
      lastError: null,
      failCount: 0,
      folderId: input.folderId ?? null,
      createdAt: Date.now(),
    };

    await db.execute(
      `INSERT INTO feeds
         (id, title, url, site_url, icon_data_url, interval_min, enabled, folder_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [feed.id, feed.title, feed.url, feed.siteUrl, feed.iconDataUrl,
       feed.intervalMin, feed.enabled ? 1 : 0, feed.folderId, feed.createdAt],
    );
    return feed;
  }

  async function updateFeed(id: string, patch: FeedPatch): Promise<void> {
    const built = buildUpdateFeedSql(id, patch);
    if (!built) return;
    await db.execute(built.sql, built.params);
  }

  /**
   * 删源即连它的条目一起删。表上有 ON DELETE CASCADE，这里仍显式先删条目：
   * 级联依赖 `PRAGMA foreign_keys=ON`（getDb 里设），显式一条不多花什么，但不受连接状态摆布。
   */
  async function deleteFeed(id: string): Promise<void> {
    await db.execute('DELETE FROM feed_items WHERE feed_id = ?', [id]);
    await db.execute('DELETE FROM feeds WHERE id = ?', [id]);
  }

  /** 到期该拉的源：没拉过的一律算到期，拉过的看 last_fetched_at + interval_min。停用的不拉。 */
  async function listDueFeeds(now: number): Promise<Feed[]> {
    const rows = await db.select<FeedRow[]>(
      `SELECT * FROM feeds
       WHERE enabled = 1
         AND (last_fetched_at IS NULL OR last_fetched_at + interval_min * 60000 <= ?)
       ORDER BY created_at`,
      [now],
    );
    return rows.map(toFeed);
  }

  // ── feed_folders ───────────────────────────────────────────────────────────

  /** 全部订阅文件夹，按侧栏顺序（sort_order，同序再按建的时间）。 */
  async function listFolders(): Promise<FeedFolder[]> {
    const rows = await db.select<FeedFolderRow[]>('SELECT * FROM feed_folders ORDER BY sort_order, created_at');
    return rows.map(toFeedFolder);
  }

  /**
   * 新建文件夹，排在最后（sort_order = 现有最大值 + 1）。名字不查重。
     */
  async function insertFolder(name: string): Promise<FeedFolder> {
    const folder: FeedFolder = { id: crypto.randomUUID(), name, sortOrder: 0, createdAt: Date.now() };

    const rows = await db.select<Array<{ max_order: number | null }>>(
      'SELECT MAX(sort_order) AS max_order FROM feed_folders',
    );
    const maxOrder = rows[0]?.max_order;
    folder.sortOrder = maxOrder == null ? 0 : maxOrder + 1;
    await db.execute(
      'INSERT INTO feed_folders (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)',
      [folder.id, folder.name, folder.sortOrder, folder.createdAt],
    );
    return folder;
  }

  async function renameFolder(id: string, name: string): Promise<void> {
    await db.execute('UPDATE feed_folders SET name = ? WHERE id = ?', [name, id]);
  }

  /**
   * 删文件夹只拆文件夹：成员退回未归类，绝不连带取消订阅。folder_id 没有外键（见迁移 v104），
   * 置空与删行走同一批原子写——plugin-sql 逐条 execute 不在同一条连接上，拼不成事务。
   */
  async function deleteFolder(id: string): Promise<void> {
    await batch([
      { sql: 'UPDATE feeds SET folder_id = NULL WHERE folder_id = ?', params: [id] },
      { sql: 'DELETE FROM feed_folders WHERE id = ?', params: [id] },
    ]);
  }

  /** 把源放进某个文件夹；null = 移出到未归类。 */
  async function setFeedFolder(feedId: string, folderId: string | null): Promise<void> {
    await db.execute('UPDATE feeds SET folder_id = ? WHERE id = ?', [folderId, feedId]);
  }

  /** 一批源一起放进某个主题；null = 移出到未分类。 */
  async function setFeedsFolder(ids: string[], folderId: string | null): Promise<void> {
    if (!ids.length) return;
    await batch(buildUpdateByIdsBatch('feeds', 'folder_id', folderId, ids));
  }

  /** 一批源一起暂停 / 恢复更新（enabled = 0 的源调度器不拉）。 */
  async function setFeedsEnabled(ids: string[], enabled: boolean): Promise<void> {
    if (!ids.length) return;
    await batch(buildUpdateByIdsBatch('feeds', 'enabled', enabled ? 1 : 0, ids));
  }

  // ── feed_items ─────────────────────────────────────────────────────────────

  /**
   * 批量入库，重复条目直接忽略——去重靠 UNIQUE(feed_id, guid)，不在应用层比对（技术方案 §三）。
   * 返回真正新增的条数（红点与「今日新增 N」都看它）。
   * status 默认 unseen；首次拉取传 seen——刚关注的源带进来的历史文章不算「有更新」。
   */
  async function insertItemsIgnore(
    feedId: string,
    items: ParsedItem[],
    status: FeedItemStatus = 'unseen',
  ): Promise<number> {
    if (!items.length) return 0;
    const now = Date.now();
    let added = 0;

    for (const item of items) {
      const res = await db.execute(
        `INSERT OR IGNORE INTO feed_items
           (id, feed_id, guid, title, link, summary, content_html, published_at, fetched_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), feedId, item.guid, item.title, item.link, item.summary,
         item.contentHtml === null ? null : sanitizeHtml(item.contentHtml), item.publishedAt, now, status],
      );
      added += res.rowsAffected;
    }
    return added;
  }

  async function listItems(opts: ListItemsOptions = {}): Promise<FeedItem[]> {
    const { sql, params } = buildListItemsQuery(opts);
    const rows = await db.select<FeedItemRow[]>(sql, params);
    return rows.map(toFeedItem);
  }

  async function searchItems(opts: SearchItemsOptions = {}): Promise<FeedItem[]> {
    const { sql, params } = buildSearchItemsQuery(opts);
    const rows = await db.select<FeedItemRow[]>(sql, params);
    return rows.map(toFeedItem);
  }

  /**
   * 按到达时间取条目（MCP 信息速递的窗口）：start ≤ fetched_at ≤ end（两端都含、对齐到整分钟），不限状态，到达时间升序。
   * 与 packages/core/src/node/deps.ts 的 listFeedItemsFetchedBetweenFromDb 同一句 SQL。
   */
  async function listItemsFetchedBetween(start: number, end: number): Promise<FeedItem[]> {
    const rows = await db.select<FeedItemRow[]>(
      'SELECT * FROM feed_items WHERE fetched_at >= ? AND fetched_at <= ? ORDER BY fetched_at',
      [start, end],
    );
    return rows.map(toFeedItem);
  }

  /** 未删除条目里最晚的到达时间（信息速递的「数据截至」）；一条都没有 → null */
  async function latestFetchedAt(): Promise<number | null> {
    const rows = await db.select<Array<{ latest: number | null }>>(
      "SELECT MAX(fetched_at) AS latest FROM feed_items WHERE status != 'ignored'",
    );
    return rows[0]?.latest ?? null;
  }

  /** 按 id 前缀找条目（MCP 的条目短 ID 解析）：substr 比 LIKE 省一层通配符转义。 */
  async function findItemsByIdPrefix(prefix: string): Promise<FeedItem[]> {
    if (!prefix) return [];
    const rows = await db.select<FeedItemRow[]>(
      'SELECT * FROM feed_items WHERE substr(id, 1, ?) = ?',
      [prefix.length, prefix],
    );
    return rows.map(toFeedItem);
  }

  /**
   * 每个源的未看数与今天的条数（MCP 的更新概览）：一条聚合扫完，不把条目流拉回内存数。
   * 「今天」按到达时间落在 [todayStart, todayEnd] 里算，与
   * buildSearchItemsQuery 的 since / until 同一口径——概览的数按 period=today 查出来对得上。
   */
  async function countUpdatesByFeed(
    todayStart: number,
    todayEnd: number,
  ): Promise<Array<{ feedId: string; unseen: number; today: number }>> {
    const rows = await db.select<Array<{ feed_id: string; unseen: number; today: number }>>(
      `SELECT feed_id,
              SUM(CASE WHEN status = 'unseen' THEN 1 ELSE 0 END) AS unseen,
              SUM(CASE WHEN fetched_at BETWEEN ? AND ? THEN 1 ELSE 0 END) AS today
       FROM feed_items GROUP BY feed_id`,
      [todayStart, todayEnd],
    );
    return rows.map(row => ({ feedId: row.feed_id, unseen: row.unseen, today: row.today }));
  }

  /** 一个源下有多少条、其中多少条已收录（取关前要说清删几条、保留几份资料）。 */
  async function countItemsByFeed(feedId: string): Promise<{ total: number; saved: number }> {
    const rows = await db.select<Array<{ total: number; saved: number }>>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN saved_book_id IS NOT NULL THEN 1 ELSE 0 END) AS saved
       FROM feed_items WHERE feed_id = ?`,
      [feedId],
    );
    return { total: rows[0]?.total ?? 0, saved: rows[0]?.saved ?? 0 };
  }

  async function setItemStatus(itemId: string, status: FeedItemStatus): Promise<void> {
    await db.execute('UPDATE feed_items SET status = ? WHERE id = ?', [status, itemId]);
  }

  /** 一批条目一起改状态（批量标记已看、撤销时恢复成 unseen）。 */
  async function setItemsStatus(ids: string[], status: FeedItemStatus): Promise<void> {
    if (!ids.length) return;
    await batch(buildUpdateByIdsBatch('feed_items', 'status', status, ids));
  }

  /**
   * 补写正文：只给摘要的源在阅读页现抓一次全文，抓到就落到这一列上（下次打开直接读库，
   * 「收录」也因此走「正文已在手」那条分支，不会再抓一遍）。
   */
  async function updateItemContent(itemId: string, contentHtml: string): Promise<void> {
    await db.execute('UPDATE feed_items SET content_html = ? WHERE id = ?', [sanitizeHtml(contentHtml), itemId]);
  }

  /** 一个源的未看条目一次清完（左栏三点菜单的「全部标记已看」）；返回改了几行。 */
  async function markFeedSeen(feedId: string): Promise<number> {
    const res = await db.execute(
      "UPDATE feed_items SET status = 'seen' WHERE feed_id = ? AND status = 'unseen'",
      [feedId],
    );
    return res.rowsAffected;
  }

  /** 收录成功：状态与去向一次写完，别留「已收录但不知道收到哪了」的中间态。 */
  async function markSaved(itemId: string, bookId: string): Promise<void> {
    await db.execute(
      "UPDATE feed_items SET status = 'saved', saved_book_id = ? WHERE id = ?",
      [bookId, itemId],
    );
  }

  /** 撤销收录：状态退回收录前的样子，去向一并清掉（资料本身由调用方删）。 */
  async function unmarkSaved(itemId: string, status: FeedItemStatus): Promise<void> {
    await db.execute(
      'UPDATE feed_items SET status = ?, saved_book_id = NULL WHERE id = ?',
      [status, itemId],
    );
  }

  /** 收件箱红点的数据源：某时刻（通常是今天零点）之后到达、还没看的条数。 */
  async function countUnseenSince(ts: number): Promise<number> {
    const rows = await db.select<Array<{ n: number }>>(
      "SELECT COUNT(*) AS n FROM feed_items WHERE status = 'unseen' AND fetched_at >= ?",
      [ts],
    );
    return rows[0]?.n ?? 0;
  }

  /**
   * 14 天归档 sweep（硬规则，无开关）：没处理的老条目一律 archived，不再出现在收件箱。
   * 只动 unseen / seen——收录过和主动忽略过的都是用户处理过的，不该被时间抹掉。
   * 返回归档条数。
   */
  async function archiveOlderThan(ts: number): Promise<number> {
    const res = await db.execute(
      `UPDATE feed_items SET status = 'archived'
       WHERE status IN ('unseen', 'seen') AND fetched_at < ?`,
      [ts],
    );
    return res.rowsAffected;
  }

  return {
    listFeeds,
    insertFeed,
    updateFeed,
    deleteFeed,
    listDueFeeds,
    listFolders,
    insertFolder,
    renameFolder,
    deleteFolder,
    setFeedFolder,
    setFeedsFolder,
    setFeedsEnabled,
    insertItemsIgnore,
    listItems,
    searchItems,
    listItemsFetchedBetween,
    latestFetchedAt,
    findItemsByIdPrefix,
    countUpdatesByFeed,
    countItemsByFeed,
    setItemStatus,
    setItemsStatus,
    updateItemContent,
    markFeedSeen,
    markSaved,
    unmarkSaved,
    countUnseenSince,
    archiveOlderThan,
  };
}

export type FeedRepo = ReturnType<typeof createFeedRepo>;
