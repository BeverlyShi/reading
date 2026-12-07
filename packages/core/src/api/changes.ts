/**
 * 变更推送：服务改了什么，按实体告诉所有客户端。
 *
 * 规则：
 * - 一切写入（不论来自界面、助手、MCP、中转、文件监听还是服务自己）都只经服务落盘，落盘后由服务发一个批次。
 *   客户端不再自己广播「我写了」（取代今天的 noteExternalWrite / refreshWiki / reading:digest-written）。
 * - 一个命令产生的全部变更放在同一个批次里（例如改名主题 = 主题 move + 若干页面 upsert + 反链变化），
 *   客户端按批次一次性应用，界面不会看到中间态。
 * - seq 在一个服务实例内严格递增、不跳号。客户端发现跳号（丢了批次）或 instance 变了，就整体重拉（等同 resync）。
 * - upsert 带上实体的元数据（data），客户端直接替换，不必回头再查；内容（正文、封面）从不随推送走。
 * - origin + requestId 让发起方认出「这是我自己那次写」：编辑器据此不把自己的保存当成外部改动（撞写防护）。
 */
import { Type, type Static, type TSchema } from 'typebox';

import { Origin } from './protocol.js';
import { BookMeta, Id, JobState, Nullable, PageMeta, ReadingProgress, Rel, SourceFile, TopicMeta, WikiEntry } from './schema.js';

const upsert = <E extends string, K extends TSchema, D extends TSchema>(entity: E, key: K, data: D) =>
  Type.Object({ entity: Type.Literal(entity), op: Type.Literal('upsert'), key, data });
const remove = <E extends string, K extends TSchema>(entity: E, key: K) =>
  Type.Object({ entity: Type.Literal(entity), op: Type.Literal('remove'), key });
/** 改名 / 挪位置：from → key；data 是挪完的元数据 */
const move = <E extends string, K extends TSchema, D extends TSchema>(entity: E, key: K, data: D) =>
  Type.Object({ entity: Type.Literal(entity), op: Type.Literal('move'), from: key, key, data });

export const Change = Type.Union([
  // wiki 页面（索引行）
  upsert('page', Rel, PageMeta),
  remove('page', Rel),
  move('page', Rel, PageMeta),
  /** 一页的反链集合变了：data 是完整的新反链列表（不是增量） */
  Type.Object({ entity: Type.Literal('backlinks'), op: Type.Literal('upsert'), key: Rel, data: Type.Array(Rel) }),
  // wiki 目录里的非页面项（文件夹、资料原文、替身、其他文件）
  upsert('entry', Rel, WikiEntry),
  remove('entry', Rel),
  move('entry', Rel, WikiEntry),
  /** 替身 / 原文快照（1.2.0）：不成页、不进 page，单独一类 */
  upsert('source', Rel, SourceFile),
  remove('source', Rel),
  /**
   * 文件监听报上来的一批原始路径（1.2.0）：界面据此跑外部改动的收尾（认挪动、导入放进来的原文、主题改名收尾……）。
   * key 是服务当时的 wiki 根（settings 里的原样字符串）；paths 没去掉 app 自己的写（自写登记在主进程，界面自己滤）；
   * resync 为真表示监听断过又接上，paths 是根下现有的一级文件夹。总在这批路径引起的 page 变更之前发，
   * 界面收到时手上的索引就是「改动之前」的那一份。
   */
  Type.Object({
    entity: Type.Literal('wikiFs'),
    op: Type.Literal('upsert'),
    key: Type.String(),
    paths: Type.Array(Type.String()),
    resync: Type.Boolean(),
  }),
  // 主题
  upsert('topic', Rel, TopicMeta),
  remove('topic', Rel),
  move('topic', Rel, TopicMeta),
  // 资料
  upsert('book', Id, BookMeta),
  remove('book', Id),
  /** 阅读进度单独成实体：阅读时高频写，只牵动关心进度的组件 */
  upsert('progress', Id, ReadingProgress),
  // 订阅：条目量大，只推 key，客户端按需重查
  Type.Object({ entity: Type.Literal('feed'), op: Type.Union([Type.Literal('upsert'), Type.Literal('remove')]), key: Id }),
  Type.Object({ entity: Type.Literal('feedFolder'), op: Type.Union([Type.Literal('upsert'), Type.Literal('remove')]), key: Id }),
  Type.Object({
    entity: Type.Literal('feedItems'),
    op: Type.Literal('upsert'),
    /** 受影响的源；未读数等聚合值客户端重查 feeds.counts */
    key: Id,
    itemIds: Type.Array(Id),
  }),
  /** 一天的速递写了（date = YYYY-MM-DD） */
  Type.Object({ entity: Type.Literal('digest'), op: Type.Union([Type.Literal('upsert'), Type.Literal('remove')]), key: Type.String() }),
  // 设置：value 为新值，remove 表示删回默认
  Type.Object({ entity: Type.Literal('setting'), op: Type.Literal('upsert'), key: Type.String(), value: Type.Unknown() }),
  remove('setting', Type.String()),
  // 后台任务
  upsert('job', Id, JobState),
]);
export type Change = Static<typeof Change>;
export type ChangeEntity = Change['entity'];

export const ChangeBatch = Type.Object({
  type: Type.Literal('changes'),
  seq: Type.Integer({ minimum: 1 }),
  instance: Type.String(),
  origin: Origin,
  /** 发起这批变更的请求 id（同一连接内）；文件监听、服务自发的为 null */
  requestId: Nullable(Type.Integer()),
  at: Type.Number(),
  changes: Type.Array(Change),
});
export type ChangeBatch = Static<typeof ChangeBatch>;

export const ResyncScope = Type.Union([
  Type.Literal('all'),
  Type.Literal('wiki'),
  Type.Literal('library'),
  Type.Literal('feeds'),
  Type.Literal('settings'),
]);
export type ResyncScope = Static<typeof ResyncScope>;

/**
 * 「增量对不上了，整块重拉」：文件监听丢事件、换了 wiki 根、迁移跑完、批量外部改动时由服务发。
 * 也占一个 seq。
 */
export const Resync = Type.Object({
  type: Type.Literal('resync'),
  seq: Type.Integer({ minimum: 1 }),
  instance: Type.String(),
  scope: ResyncScope,
  reason: Type.String(),
  at: Type.Number(),
});
export type Resync = Static<typeof Resync>;

export type ChangeMessage = ChangeBatch | Resync;
