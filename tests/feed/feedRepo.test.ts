// @vitest-environment node
/**
 * 收件箱 · feeds / feed_items 读写
 *
 * 与 bookService 集成测试同一路数：mock 掉 getDb / isTauri，钉住发出去的 SQL 与参数，
 * 以及行→对象的映射。SQL 拼装（筛选、UPDATE 列白名单）是纯函数，直接单测。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/services/env', () => ({ isTauri: () => true }));

const dbExecute = vi.fn().mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 });
const dbSelect = vi.fn().mockResolvedValue([]);
const executeBatchAtomic = vi.fn().mockResolvedValue(undefined);
vi.mock('../../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
  executeBatchAtomic: (...args: unknown[]) => executeBatchAtomic(...args),
}));

import {
  buildListItemsQuery, buildSearchItemsQuery, buildUpdateFeedSql, toFeed, toFeedItem,
  countItemsByFeed, countUpdatesByFeed, findItemsByIdPrefix,
  listFeeds, listDueFeeds, insertFeed, updateFeed, deleteFeed,
  insertItemsIgnore, listItems, setItemStatus, updateItemContent, markFeedSeen, markSaved, unmarkSaved,
  countUnseenSince, archiveOlderThan,
  toFeedFolder, listFolders, insertFolder, renameFolder, deleteFolder, setFeedFolder,
  buildUpdateByIdsBatch, setFeedsFolder, setFeedsEnabled, setItemsStatus,
} from '../../src/services/feed/feedRepo';
import type { ParsedItem } from '../../src/services/feed/types';

const FEED_ROW = {
  id: 'f1', title: '灯下漫笔', url: 'https://a.example.com/feed.xml',
  site_url: 'https://a.example.com', icon_data_url: null,
  interval_min: 15, enabled: 1, etag: 'W/"v1"', last_modified: null,
  last_fetched_at: 1000, last_error: null, fail_count: 0, folder_id: null, created_at: 5,
};

const ITEM_ROW = {
  id: 'i1', feed_id: 'f1', guid: 'g1', title: '标题', link: 'https://a.example.com/1',
  summary: '一句话', content_html: '<p>正文</p>', published_at: 900, fetched_at: 1000,
  status: 'unseen', saved_book_id: null,
};

beforeEach(() => {
  dbExecute.mockClear();
  dbSelect.mockClear();
  dbSelect.mockResolvedValue([]);
  executeBatchAtomic.mockClear();
});

describe('行 → 对象', () => {
  it('feeds：enabled 是 0/1，其余原样', () => {
    expect(toFeed(FEED_ROW)).toEqual({
      id: 'f1', title: '灯下漫笔', url: 'https://a.example.com/feed.xml',
      siteUrl: 'https://a.example.com', iconDataUrl: null, intervalMin: 15, enabled: true,
      etag: 'W/"v1"', lastModified: null, lastFetchedAt: 1000, lastError: null,
      failCount: 0, folderId: null, createdAt: 5,
    });
    expect(toFeed({ ...FEED_ROW, enabled: 0 }).enabled).toBe(false);
    expect(toFeed({ ...FEED_ROW, folder_id: 'd1' }).folderId).toBe('d1');
  });

  it('feed_folders：sort_order → sortOrder', () => {
    expect(toFeedFolder({ id: 'd1', name: '技术', sort_order: 2, created_at: 7 }))
      .toEqual({ id: 'd1', name: '技术', sortOrder: 2, createdAt: 7 });
  });

  it('feed_items：认不出的状态回落 unseen，不让整条流崩掉', () => {
    expect(toFeedItem(ITEM_ROW).status).toBe('unseen');
    expect(toFeedItem({ ...ITEM_ROW, status: 'saved' }).status).toBe('saved');
    expect(toFeedItem({ ...ITEM_ROW, status: '谁写的' }).status).toBe('unseen');
    expect(toFeedItem(ITEM_ROW).contentHtml).toBe('<p>正文</p>');
  });

  it('旧行里未解码的实体在读侧兜底解开，summary 为 null 仍为 null', () => {
    const old = {
      ...ITEM_ROW,
      title: 'OpenAI&#8217;s &#8216;rogue&#8217; bots',
      summary: 'OpenAI&#8217;s &#8216;rogue&#8217; bots',
    };
    expect(toFeedItem(old).title).toBe('OpenAI’s ‘rogue’ bots');
    expect(toFeedItem(old).summary).toBe('OpenAI’s ‘rogue’ bots');
    expect(toFeedItem({ ...ITEM_ROW, summary: null }).summary).toBeNull();
    expect(toFeed({ ...FEED_ROW, title: 'The Verge&#8217;s' }).title).toBe('The Verge’s');
  });
});

describe('buildListItemsQuery', () => {
  it('默认全取，按「发布时间，没有就用到达时间」倒序', () => {
    expect(buildListItemsQuery()).toEqual({
      sql: 'SELECT * FROM feed_items ORDER BY COALESCE(published_at, fetched_at) DESC',
      params: [],
    });
  });

  it('按源 / 状态 / 起始时间筛，limit 排在最后一个参数', () => {
    const { sql, params } = buildListItemsQuery({
      feedId: 'f1', statuses: ['unseen', 'seen'], since: 100, limit: 20,
    });
    expect(sql).toBe(
      'SELECT * FROM feed_items WHERE feed_id = ? AND status IN (?, ?) AND fetched_at >= ?' +
      ' ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?',
    );
    expect(params).toEqual(['f1', 'unseen', 'seen', 100, 20]);
  });
});

describe('buildSearchItemsQuery（MCP 的 check_feeds list）', () => {
  it('时间窗按拉到本机的时间（fetched_at）比，两端都含，按到达时间倒序', () => {
    const { sql, params } = buildSearchItemsQuery({ feedId: 'f1', since: 100, until: 200, limit: 30 });
    expect(sql).toBe(
      'SELECT * FROM feed_items WHERE feed_id = ?' +
      ' AND fetched_at >= ? AND fetched_at <= ?' +
      ' ORDER BY fetched_at DESC LIMIT ?',
    );
    expect(params).toEqual(['f1', 100, 200, 30]);
  });

  it('关键词搜标题与摘要，LIKE 的通配符先转义（一个 % 就能把过滤废掉）', () => {
    const { sql, params } = buildSearchItemsQuery({ query: '100% Harness' });
    expect(sql).toContain("lower(title) LIKE ? ESCAPE '\\'");
    expect(params).toEqual(['%100\\%%', '%100\\%%', '%harness%', '%harness%']);
  });

  it('关键词按词匹配：空格拆开每个词都要命中（单复数不同也找得到），引号括起的整句算一个词', () => {
    const split = buildSearchItemsQuery({ query: 'The AI expectation gap' });
    expect(split.sql.match(/lower\(title\) LIKE/g)).toHaveLength(4);
    expect(split.params).toEqual(['%the%', '%the%', '%ai%', '%ai%', '%expectation%', '%expectation%', '%gap%', '%gap%']);
    expect(buildSearchItemsQuery({ query: '"AI expectations" gap' }).params)
      .toEqual(['%ai expectations%', '%ai expectations%', '%gap%', '%gap%']);
  });

  it('feedIds 按一组源筛（check_feeds 按分类）；空组写成恒假，一条都不要', () => {
    expect(buildSearchItemsQuery({ feedIds: ['f1', 'f2'] })).toEqual({
      sql: 'SELECT * FROM feed_items WHERE feed_id IN (?, ?) ORDER BY fetched_at DESC',
      params: ['f1', 'f2'],
    });
    expect(buildSearchItemsQuery({ feedIds: [] }).sql).toContain('WHERE 0');
  });
});

describe('buildUpdateFeedSql', () => {
  it('只写 patch 里出现的列，布尔转 0/1', () => {
    expect(buildUpdateFeedSql('f1', { enabled: false, intervalMin: 360 })).toEqual({
      sql: 'UPDATE feeds SET enabled = ?, interval_min = ? WHERE id = ?',
      params: [0, 360, 'f1'],
    });
  });

  it('null 是有效值（清空 last_error），undefined 跳过', () => {
    expect(buildUpdateFeedSql('f1', { lastError: null, etag: undefined })).toEqual({
      sql: 'UPDATE feeds SET last_error = ? WHERE id = ?',
      params: [null, 'f1'],
    });
  });

  it('folderId 映射到 folder_id，null = 移出到未归类', () => {
    expect(buildUpdateFeedSql('f1', { folderId: null })).toEqual({
      sql: 'UPDATE feeds SET folder_id = ? WHERE id = ?',
      params: [null, 'f1'],
    });
  });

  it('空 patch 给 null（调用方直接跳过写库）', () => {
    expect(buildUpdateFeedSql('f1', {})).toBeNull();
  });

  it('列名只能取自白名单，patch 里的野字段进不去 SQL', () => {
    const patch = { title: '新名字', 'drop table': 'x' } as unknown as Parameters<typeof buildUpdateFeedSql>[1];
    expect(buildUpdateFeedSql('f1', patch)).toEqual({
      sql: 'UPDATE feeds SET title = ? WHERE id = ?',
      params: ['新名字', 'f1'],
    });
  });
});

describe('feeds 读写', () => {
  it('listFeeds 按添加顺序，映射成 Feed', async () => {
    dbSelect.mockResolvedValue([FEED_ROW]);
    const feeds = await listFeeds();
    expect(dbSelect.mock.calls[0][0]).toContain('ORDER BY created_at');
    expect(feeds[0].intervalMin).toBe(15);
  });

  it('listDueFeeds：没拉过的算到期，拉过的看 last_fetched_at + interval', async () => {
    await listDueFeeds(12345);
    const [sql, params] = dbSelect.mock.calls[0];
    expect(sql).toContain('enabled = 1');
    expect(sql).toContain('last_fetched_at IS NULL OR last_fetched_at + interval_min * 60000 <= ?');
    expect(params).toEqual([12345]);
  });

  it('insertFeed 给默认频率 60 分钟、默认启用', async () => {
    const feed = await insertFeed({ title: '新源', url: 'https://n.example.com/feed' });
    expect(feed.intervalMin).toBe(60);
    expect(feed.enabled).toBe(true);
    expect(feed.failCount).toBe(0);
    const [sql, params] = dbExecute.mock.calls[0];
    expect(sql).toContain('INSERT INTO feeds');
    expect(params[1]).toBe('新源');
    expect(params[6]).toBe(1);
    expect(sql).toContain('folder_id');
    expect(feed.folderId).toBeNull();
    expect(params[7]).toBeNull();
  });

  it('insertFeed 带 folderId 就落到那个文件夹', async () => {
    const feed = await insertFeed({ title: '新源', url: 'https://n.example.com/feed', folderId: 'd1' });
    expect(feed.folderId).toBe('d1');
    expect(dbExecute.mock.calls[0][1][7]).toBe('d1');
  });

  it('updateFeed 空 patch 不发 SQL', async () => {
    await updateFeed('f1', {});
    expect(dbExecute).not.toHaveBeenCalled();
  });

  it('deleteFeed 连条目一起删', async () => {
    await deleteFeed('f1');
    expect(dbExecute.mock.calls.map(c => c[0])).toEqual([
      'DELETE FROM feed_items WHERE feed_id = ?',
      'DELETE FROM feeds WHERE id = ?',
    ]);
  });
});

describe('feed_folders 读写', () => {
  it('listFolders 按 sort_order、再按建的时间', async () => {
    dbSelect.mockResolvedValue([{ id: 'd1', name: '技术', sort_order: 0, created_at: 1 }]);
    const folders = await listFolders();
    expect(dbSelect.mock.calls[0][0]).toContain('ORDER BY sort_order, created_at');
    expect(folders).toEqual([{ id: 'd1', name: '技术', sortOrder: 0, createdAt: 1 }]);
  });

  it('insertFolder 排在最后：sort_order = 现有最大值 + 1', async () => {
    dbSelect.mockResolvedValue([{ max_order: 4 }]);
    const folder = await insertFolder('设计');
    expect(folder.sortOrder).toBe(5);
    const [sql, params] = dbExecute.mock.calls[0];
    expect(sql).toContain('INSERT INTO feed_folders');
    expect(params).toEqual([folder.id, '设计', 5, folder.createdAt]);
  });

  it('insertFolder 一个文件夹都没有时从 0 开始', async () => {
    dbSelect.mockResolvedValue([{ max_order: null }]);
    expect((await insertFolder('第一个')).sortOrder).toBe(0);
  });

  it('renameFolder / setFeedFolder 各改一列', async () => {
    await renameFolder('d1', '新名字');
    await setFeedFolder('f1', null);
    expect(dbExecute.mock.calls).toEqual([
      ['UPDATE feed_folders SET name = ? WHERE id = ?', ['新名字', 'd1']],
      ['UPDATE feeds SET folder_id = ? WHERE id = ?', [null, 'f1']],
    ]);
  });

  it('deleteFolder：同一批原子写里先把成员退回未归类，再删文件夹', async () => {
    await deleteFolder('d1');
    expect(executeBatchAtomic).toHaveBeenCalledWith([
      { sql: 'UPDATE feeds SET folder_id = NULL WHERE folder_id = ?', params: ['d1'] },
      { sql: 'DELETE FROM feed_folders WHERE id = ?', params: ['d1'] },
    ]);
    expect(dbExecute).not.toHaveBeenCalled();
  });
});

describe('批量写（订阅表格的多选）', () => {
  it('setFeedsFolder：一条 IN 语句走原子批；null = 移回未分类', async () => {
    await setFeedsFolder(['f1', 'f2'], 'd1');
    expect(executeBatchAtomic).toHaveBeenLastCalledWith([
      { sql: 'UPDATE feeds SET folder_id = ? WHERE id IN (?, ?)', params: ['d1', 'f1', 'f2'] },
    ]);
    await setFeedsFolder(['f1'], null);
    expect(executeBatchAtomic).toHaveBeenLastCalledWith([
      { sql: 'UPDATE feeds SET folder_id = ? WHERE id IN (?)', params: [null, 'f1'] },
    ]);
  });

  it('setFeedsEnabled：enabled 落成 0/1', async () => {
    await setFeedsEnabled(['f1', 'f2'], false);
    expect(executeBatchAtomic).toHaveBeenLastCalledWith([
      { sql: 'UPDATE feeds SET enabled = ? WHERE id IN (?, ?)', params: [0, 'f1', 'f2'] },
    ]);
  });

  it('setItemsStatus：条目状态批量改', async () => {
    await setItemsStatus(['i1', 'i2'], 'unseen');
    expect(executeBatchAtomic).toHaveBeenLastCalledWith([
      { sql: 'UPDATE feed_items SET status = ? WHERE id IN (?, ?)', params: ['unseen', 'i1', 'i2'] },
    ]);
  });

  it('空列表不打库；超过 500 个按块拆成多条，仍在同一批里', async () => {
    await setItemsStatus([], 'seen');
    expect(executeBatchAtomic).not.toHaveBeenCalled();
    const ids = Array.from({ length: 1201 }, (_, i) => `i${i}`);
    const batch = buildUpdateByIdsBatch('feed_items', 'status', 'seen', ids);
    expect(batch).toHaveLength(3);
    expect(batch.map(st => st.params.length - 1)).toEqual([500, 500, 201]);
    expect(batch.flatMap(st => st.params.slice(1))).toEqual(ids);
  });
});

describe('feed_items 读写', () => {
  const items: ParsedItem[] = [
    { guid: 'g1', title: '一', link: 'https://a/1', summary: '摘要一', contentHtml: null, publishedAt: 1 },
    { guid: 'g2', title: '二', link: null, summary: null, contentHtml: '<p>二</p>', publishedAt: null },
  ];

  it('INSERT OR IGNORE 去重，返回真正新增的条数', async () => {
    dbExecute
      .mockResolvedValueOnce({ rowsAffected: 1, lastInsertId: 0 })
      .mockResolvedValueOnce({ rowsAffected: 0, lastInsertId: 0 });

    const added = await insertItemsIgnore('f1', items);

    expect(added).toBe(1);
    expect(dbExecute.mock.calls[0][0]).toContain('INSERT OR IGNORE INTO feed_items');
    expect(dbExecute.mock.calls[0][1][2]).toBe('g1');
    // 状态默认 unseen，走参数不写死在 SQL 里
    expect(dbExecute.mock.calls[0][1][9]).toBe('unseen');
  });

  it('insertItemsIgnore 可指定入库状态（首次拉取写 seen）', async () => {
    await insertItemsIgnore('f1', items, 'seen');
    expect(dbExecute.mock.calls.map(call => call[1][9])).toEqual(['seen', 'seen']);
  });

  it('没有条目时连库都不碰', async () => {
    expect(await insertItemsIgnore('f1', [])).toBe(0);
    expect(dbExecute).not.toHaveBeenCalled();
  });

  it('listItems 用 buildListItemsQuery 的 SQL', async () => {
    dbSelect.mockResolvedValue([ITEM_ROW]);
    const list = await listItems({ feedId: 'f1' });
    expect(dbSelect.mock.calls[0][1]).toEqual(['f1']);
    expect(list[0].feedId).toBe('f1');
  });

  it('findItemsByIdPrefix：短 ID 用 substr 比，不经 LIKE 的通配符', async () => {
    dbSelect.mockResolvedValue([ITEM_ROW]);
    await findItemsByIdPrefix('abc12345');
    expect(dbSelect.mock.calls[0][0]).toContain('substr(id, 1, ?) = ?');
    expect(dbSelect.mock.calls[0][1]).toEqual([8, 'abc12345']);
    expect(await findItemsByIdPrefix('')).toEqual([]);
  });

  it('countUpdatesByFeed / countItemsByFeed：一条聚合扫完，不把条目流拉回内存', async () => {
    dbSelect.mockResolvedValue([{ feed_id: 'f1', unseen: 2, today: 1 }]);
    expect(await countUpdatesByFeed(900, 1900)).toEqual([{ feedId: 'f1', unseen: 2, today: 1 }]);
    expect(dbSelect.mock.calls[0][0]).toContain('fetched_at BETWEEN ? AND ?');
    expect(dbSelect.mock.calls[0][1]).toEqual([900, 1900]);

    dbSelect.mockResolvedValue([{ total: 12, saved: 3 }]);
    expect(await countItemsByFeed('f1')).toEqual({ total: 12, saved: 3 });
  });

  it('setItemStatus / markSaved：收录时状态与去向一次写完', async () => {
    await setItemStatus('i1', 'ignored');
    expect(dbExecute.mock.calls[0][1]).toEqual(['ignored', 'i1']);

    dbExecute.mockClear();
    await markSaved('i1', 'book-1');
    expect(dbExecute.mock.calls[0][0]).toContain("status = 'saved', saved_book_id = ?");
    expect(dbExecute.mock.calls[0][1]).toEqual(['book-1', 'i1']);
  });

  it('unmarkSaved：撤销收录时状态退回、去向清空', async () => {
    await unmarkSaved('i1', 'seen');
    const [sql, params] = dbExecute.mock.calls[0];
    expect(sql).toBe('UPDATE feed_items SET status = ?, saved_book_id = NULL WHERE id = ?');
    expect(params).toEqual(['seen', 'i1']);
  });

  it('updateItemContent 只补写 content_html 这一列', async () => {
    await updateItemContent('i1', '<p>抓回来的全文</p>');
    const [sql, params] = dbExecute.mock.calls[0];
    expect(sql).toBe('UPDATE feed_items SET content_html = ? WHERE id = ?');
    expect(params).toEqual(['<p>抓回来的全文</p>', 'i1']);
  });

  it('markFeedSeen 一条 UPDATE 清完这个源的未看，不碰别的源和别的状态', async () => {
    dbExecute.mockResolvedValue({ rowsAffected: 4, lastInsertId: 0 });
    expect(await markFeedSeen('f1')).toBe(4);
    const [sql, params] = dbExecute.mock.calls[0];
    expect(sql).toContain("SET status = 'seen'");
    expect(sql).toContain("feed_id = ? AND status = 'unseen'");
    expect(params).toEqual(['f1']);
  });

  it('countUnseenSince 只数今天到的未看条目', async () => {
    dbSelect.mockResolvedValue([{ n: 3 }]);
    expect(await countUnseenSince(999)).toBe(3);
    expect(dbSelect.mock.calls[0][0]).toContain("status = 'unseen' AND fetched_at >= ?");
  });

  it('archiveOlderThan 只动 unseen / seen，处理过的不碰', async () => {
    dbExecute.mockResolvedValue({ rowsAffected: 7, lastInsertId: 0 });
    expect(await archiveOlderThan(500)).toBe(7);
    const [sql, params] = dbExecute.mock.calls[0];
    expect(sql).toContain("status IN ('unseen', 'seen')");
    expect(params).toEqual([500]);
  });
});
