/** 主题：身份是主题文件 / 文件夹（rel）。旧分组表（topics）只是兼容的一侧 */
import { Type } from 'typebox';

import type { McpTopicSummary } from '../../tools/types.js';
import { command, query } from '../op.js';
import { Id, Nullable, Opaque, QuestionStatus, Rel, TopicMeta, TopicRef } from '../schema.js';

export const TOPICS = {
  'topics.list': query('全部研究主题', Type.Object({}), Type.Array(TopicMeta)),
  'topics.get': query('按 rel 取一个主题', Type.Object({ rel: Rel }), Nullable(TopicMeta)),
  'topics.ofBook': query(
    '一份资料存放在哪个主题（home），以及哪些主题里有它的替身',
    Type.Object({ bookId: Id }),
    Type.Object({ home: Nullable(TopicRef), aliases: Type.Array(TopicRef) }),
  ),
  'topics.ofBooks': query(
    '批量版 topics.ofBook：bookId → 所在主题 rel（待整理为 null）。书库列表一次取齐用',
    Type.Object({}),
    Type.Record(Type.String(), Nullable(Rel)),
  ),
  'topics.intro': query('wiki 根「主题介绍.md」全文；没有返回 null', Type.Object({}), Nullable(Type.String())),
  'topics.legacyGroups': query(
    '1.8：旧分组表（topics）的全部行，新建的在前。只给老数据迁移、旧分组名回显用；主题的身份是主题文件（topics.list）',
    Type.Object({}),
    Type.Array(Type.Object({ id: Id, name: Type.String(), summary: Nullable(Type.String()), source: Type.Union([Type.Literal('user'), Type.Literal('ai')]) })),
  ),
  'topics.summaries': query('总结与它所属的研究主题', Type.Object({}), Opaque<McpTopicSummary[]>('McpTopicSummary[]')),

  'topics.create': command(
    '新建主题：主题文件 + 旧分组表一行 + 主题介绍补一行',
    Type.Object({ name: Type.String({ minLength: 1 }), status: QuestionStatus, intro: Type.String() }),
    TopicRef,
    { atomic: true, emits: ['topic', 'page', 'entry'] },
  ),
  'topics.rename': command(
    '改名：文件夹、主题文件、旧分组表一起改，并级联改反链与资料归属',
    Type.Object({ topic: TopicRef, newName: Type.String({ minLength: 1 }) }),
    Type.Object({ rel: Rel, backlinks: Type.Integer() }),
    { atomic: true, emits: ['topic', 'page', 'backlinks', 'entry', 'book'] },
  ),
  'topics.setStatus': command(
    '改主题状态（只动主题文件页头 status 一行）',
    Type.Object({ rel: Rel, status: QuestionStatus }),
    Type.Null(),
    { emits: ['topic', 'page'] },
  ),
  'topics.delete': command(
    '删主题：删文件夹与里面的页面；里面的资料回到待整理，别的主题有替身的交给第一个替身的位置',
    Type.Object({ topic: TopicRef }),
    Type.Object({ removedPages: Type.Integer(), booksToInbox: Type.Integer(), booksHandedOver: Type.Integer() }),
    { atomic: true, emits: ['topic', 'page', 'backlinks', 'entry', 'book'] },
  ),
} as const;
