/** 订阅与信息速递 */
import { Type } from 'typebox';

import type {
  McpDigestEntry,
  McpDirectoryFeed,
  McpDiscoveredFeed,
  McpFeed,
  McpFeedFolder,
  McpFeedItem,
  McpFeedUpdateCount,
  McpFollowResult,
} from '../../tools/types.js';
import { command, query } from '../op.js';
import { FeedItemStatus, Id, Millis, Nullable, Opaque } from '../schema.js';

const Date = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });

export const FEEDS = {
  'feeds.list': query('全部已关注的源（按关注顺序）', Type.Object({}), Opaque<McpFeed[]>('McpFeed[]')),
  'feeds.folders': query('全部分类（侧栏顺序）', Type.Object({}), Opaque<McpFeedFolder[]>('McpFeedFolder[]')),
  'feeds.items': query(
    '条目流，按发布时间（没有用到达时间）倒序；条件取交集',
    Type.Object({
      feedId: Type.Optional(Id),
      feedIds: Type.Optional(Type.Array(Id)),
      statuses: Type.Optional(Type.Array(FeedItemStatus)),
      since: Type.Optional(Millis),
      until: Type.Optional(Millis),
      query: Type.Optional(Type.String()),
      /** 按到达时间（fetched_at）而不是发布时间筛 since / until（速递窗口用） */
      byFetchedAt: Type.Optional(Type.Boolean()),
      limit: Type.Optional(Type.Integer({ minimum: 1 })),
      /** 1.4.0：排序。缺省 fetched = 按到达时间倒序（check_feeds 的口径）；published = 按发布时间（没有用到达时间）倒序（订阅页条目流） */
      orderBy: Type.Optional(Type.Union([Type.Literal('fetched'), Type.Literal('published')])),
    }),
    Opaque<McpFeedItem[]>('McpFeedItem[]'),
  ),
  'feeds.itemsByIdPrefix': query('按 id 前缀找条目（短 ID 解析）', Type.Object({ prefix: Type.String({ minLength: 1 }) }), Opaque<McpFeedItem[]>('McpFeedItem[]')),
  'feeds.counts': query(
    '每个源的未看数与今天的条数（今天的上下界由调用方按本机时区给）',
    Type.Object({ todayStart: Millis, todayEnd: Millis }),
    Opaque<McpFeedUpdateCount[]>('McpFeedUpdateCount[]'),
  ),
  'feeds.countItems': query('一个源下的条目数与已收录数', Type.Object({ feedId: Id }), Type.Object({ total: Type.Integer(), saved: Type.Integer() })),
  'feeds.unseenCount': query('某时刻之后到达、还没看的条数（订阅页红点）', Type.Object({ since: Millis }), Type.Integer()),
  'feeds.latestFetchedAt': query('未删除条目里最晚的到达时间', Type.Object({}), Nullable(Millis)),
  'feeds.directory': query('内置精选目录', Type.Object({}), Opaque<McpDirectoryFeed[]>('McpDirectoryFeed[]')),
  'feeds.discover': query(
    '从站点 / RSS 地址发现订阅地址；找不到为 null',
    Type.Object({ target: Type.String({ minLength: 1 }) }),
    Opaque<McpDiscoveredFeed | null>('McpDiscoveredFeed | null'),
  ),
  'feeds.fetchFullContent': query('现抓一篇全文；抓不动为 null', Type.Object({ url: Type.String({ minLength: 1 }) }), Nullable(Type.String())),

  'feeds.follow': command(
    '关注一个源：登记 → 抓图标 → 首次拉取（历史条目标已看）',
    Type.Object({ url: Type.String({ minLength: 1 }), folderId: Type.Optional(Nullable(Id)) }),
    Opaque<McpFollowResult>('McpFollowResult'),
    { emits: ['feed', 'feedItems'] },
  ),
  'feeds.add': command(
    '登记一个源（OPML 导入、目录关注）：不做发现、不抓图标，等定时拉取或 feeds.refresh 去拉；url 已存在报 conflict',
    Type.Object({
      title: Type.String({ minLength: 1 }),
      url: Type.String({ minLength: 1 }),
      siteUrl: Type.Optional(Nullable(Type.String())),
      folderId: Type.Optional(Nullable(Id)),
    }),
    Opaque<McpFeed>('McpFeed'),
    { emits: ['feed'] },
  ),
  'feeds.refresh': command(
    '现在就拉这几个源（不看到期没有；重试、刚登记的源）；拉完才返回',
    Type.Object({ feedIds: Type.Array(Id, { minItems: 1 }) }),
    Type.Null(),
    { emits: ['feed', 'feedItems'] },
  ),
  'feeds.unfollow': command('取关：删源与它的条目（已收录的资料不动）', Type.Object({ feedId: Id }), Type.Null(), { emits: ['feed', 'feedItems'] }),
  'feeds.update': command(
    '改一个或几个源的设置',
    Type.Object({
      feedIds: Type.Array(Id, { minItems: 1 }),
      patch: Type.Object({
        paused: Type.Optional(Type.Boolean()),
        intervalMin: Type.Optional(Type.Integer({ minimum: 1 })),
        folderId: Type.Optional(Nullable(Id)),
        title: Type.Optional(Type.String({ minLength: 1 })),
        /** 1.4.0：换订阅地址（如 X 账号切换是否显示转推）；换了就清掉条件请求的 ETag / Last-Modified */
        url: Type.Optional(Type.String({ minLength: 1 })),
      }),
    }),
    Type.Null(),
    { emits: ['feed'] },
  ),
  'feeds.createFolder': command('新建分类', Type.Object({ name: Type.String({ minLength: 1 }) }), Opaque<McpFeedFolder>('McpFeedFolder'), { emits: ['feedFolder'] }),
  'feeds.renameFolder': command('分类改名', Type.Object({ folderId: Id, name: Type.String({ minLength: 1 }) }), Type.Null(), { emits: ['feedFolder'] }),
  'feeds.deleteFolder': command('删分类（里面的源退回未分类）', Type.Object({ folderId: Id }), Type.Null(), { emits: ['feedFolder', 'feed'] }),
  'feeds.setItemsStatus': command(
    '批量改条目状态',
    Type.Object({ itemIds: Type.Array(Id, { minItems: 1 }), status: FeedItemStatus }),
    Type.Null(),
    { emits: ['feedItems'] },
  ),
  'feeds.setItemSaved': command(
    '记下条目收录到了哪份资料（bookId，状态随之为 saved）；bookId 为 null = 撤销收录，状态退回 status（缺省 seen）',
    Type.Object({ itemId: Id, bookId: Nullable(Id), status: Type.Optional(FeedItemStatus) }),
    Type.Null(),
    { emits: ['feedItems'] },
  ),
  'feeds.setItemContent': command('补写条目正文（抓回的全文落库）', Type.Object({ itemId: Id, contentHtml: Type.String() }), Type.Null(), { emits: ['feedItems'] }),
  'feeds.refreshDue': command(
    '把到期的源拉一遍；timeoutMs 内没拉完的转后台',
    Type.Object({ timeoutMs: Type.Optional(Type.Integer({ minimum: 0 })) }),
    Type.Object({ jobId: Nullable(Id) }),
    { job: true, emits: ['feed', 'feedItems', 'job'] },
  ),

  'digests.list': query('全部速递的日期与页头', Type.Object({}), Opaque<McpDigestEntry[]>('McpDigestEntry[]')),
  'digests.read': query('一天的速递全文；没有为 null', Type.Object({ date: Date }), Nullable(Type.String())),
  'digests.write': command('整份写入一天的速递', Type.Object({ date: Date, text: Type.String() }), Type.Null(), { emits: ['digest'] }),
} as const;
