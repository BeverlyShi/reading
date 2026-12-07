/** wiki 页面与索引：任务 7 的窄订阅接口（usePage / useTopicPages / useBacklinks）只包这里的查询，不另起形状 */
import { Type } from 'typebox';

import type { McpRelationMap } from '../../tools/types.js';
import { command, query } from '../op.js';
import { ContentHash, DirRel, Id, Millis, Nullable, Opaque, PageContent, PageMeta, PageType, Rel, SourceFile } from '../schema.js';

const Empty = Type.Object({});

export const PAGES = {
  'pages.snapshot': query(
    '全库页面索引的快照：界面启动 / 收到 resync 时拉一次，之后靠 page 变更增量维护。seq 是快照对应的变更序号',
    Empty,
    Type.Object({
      seq: Type.Integer({ minimum: 0 }),
      pages: Type.Array(PageMeta),
      warnings: Type.Array(Type.String()),
      readFailures: Type.Array(Rel),
      /** 1.3.0：快照对应的 wiki 根（settings 里的原样字符串；没设根为 null）。界面据此丢掉换根途中拿到的旧根快照 */
      root: Type.Optional(Nullable(Type.String())),
      /** 1.3.0：替身与原文快照（之后靠 source 变更增量维护） */
      sources: Type.Optional(Type.Array(SourceFile)),
    }),
  ),
  'pages.refresh': command(
    '1.3.0：让服务立刻对一遍盘，不等文件监听的防抖。给 rels 只重读这几页（不存在的当删掉）；不给就列一次树按修改时间对账。' +
      '返回时这次引起的变更批次已经发出（同一条连接上先于这个返回到达）；seq 是那之后的变更序号',
    Type.Object({ rels: Type.Optional(Type.Array(Rel)) }),
    Type.Object({ seq: Type.Integer({ minimum: 0 }) }),
    { emits: ['page', 'backlinks', 'topic', 'source'] },
  ),
  'pages.get': query('按 rel 取一页的索引行；没有返回 null', Type.Object({ rel: Rel }), Nullable(PageMeta)),
  'pages.getMany': query('按 rel 批量取；不存在的跳过', Type.Object({ rels: Type.Array(Rel) }), Type.Array(PageMeta)),
  'pages.list': query(
    '按条件列页面（条件取交集；都不给 = 全部）',
    Type.Object({
      type: Type.Optional(PageType),
      /** 页头 topic 或所在主题名 */
      topic: Type.Optional(Type.String()),
      /** 只要这个目录下（含子目录）的 */
      dir: Type.Optional(DirRel),
      /** 挂着这份资料的（bookId / bookIds / referenceBooks 任一命中） */
      bookId: Type.Optional(Id),
    }),
    Type.Array(PageMeta),
  ),
  'pages.read': query('一页的正文（含页头）与指纹', Type.Object({ rel: Rel }), PageContent),
  'pages.backlinks': query('链接到这一页的页面', Type.Object({ rel: Rel }), Type.Array(Rel)),
  'pages.nameIndex': query(
    '链接名 → 页面的解析表（编辑器补全、链接解析用）；同名多页时 rels 有多个',
    Empty,
    Type.Array(Type.Object({ name: Type.String(), rels: Type.Array(Rel) })),
  ),
  'pages.relationMap': query(
    '关系地图（服务里算好的派生数据）；给 topic 只要这个主题范围内的',
    Type.Object({ topic: Type.Optional(Type.String()) }),
    Opaque<McpRelationMap>('McpRelationMap'),
  ),

  'pages.create': command(
    '建一张页面并写进正文：落哪个目录、最终标题由服务按既有起名规则定（撞名带后缀）',
    Type.Object({
      kind: Type.Union([Type.Literal('output'), Type.Literal('source')]),
      title: Type.Optional(Type.String({ minLength: 1 })),
      topic: Type.Optional(Type.String({ minLength: 1 })),
      dir: Type.Optional(DirRel),
      bookId: Type.Optional(Id),
      body: Type.String(),
    }),
    Type.Object({ rel: Rel, title: Type.String(), hash: ContentHash, version: Type.Integer() }),
    { emits: ['page', 'backlinks', 'topic'] },
  ),
  'pages.write': command(
    '整份写回一页（含页头）。baseHash = 写之前读到的指纹：与当前内容不符时拒绝（conflict），这就是撞写防护；' +
      '传 null 表示明知覆盖（用户在冲突提示里选了「保留我的」）。commit 默认 true（git 自动提交）',
    Type.Object({
      rel: Rel,
      content: Type.String(),
      baseHash: Nullable(ContentHash),
      commit: Type.Optional(Type.Boolean()),
    }),
    Type.Object({ hash: ContentHash, version: Type.Integer() }),
    { emits: ['page', 'backlinks'] },
  ),
  'pages.reviewState': query(
    '1.8：一页的编辑者归属与审查快照（wiki_page_state 一行）；库里没有这一页为 null（= 不审）',
    Type.Object({ rel: Rel }),
    Nullable(
      Type.Object({
        rel: Rel,
        hash: ContentHash,
        editedByUser: Type.Boolean(),
        editedByAi: Type.Boolean(),
        reviewSnapshot: Nullable(Type.String()),
        reviewedAt: Nullable(Millis),
      }),
    ),
  ),
  'pages.markReviewed': command(
    '把一页当前内容记为已审查（review 回到 clean）',
    Type.Object({ rel: Rel }),
    Type.Null(),
    { callers: ['ui'], emits: ['page'] },
  ),
} as const;
