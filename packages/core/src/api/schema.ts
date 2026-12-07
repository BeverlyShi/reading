/**
 * 契约里共用的实体形状（typebox schema；TS 类型一律由 schema 推导，不手写第二份）。
 *
 * 约定：
 * - 所有形状必须能 JSON 往返：不用 Map / Set / Date / undefined 占位 / 二进制。时间一律毫秒数字，
 *   可空字段用 null。MCP 与云端中转走 JSON，MessagePort 虽能传 Map，也按 JSON 的子集来，保证三条通道同形。
 * - 「元数据」与「内容」分开：列表与变更推送只带元数据（PageMeta、BookMeta），正文、封面、目录这类大字段单独查。
 * - 页面的身份是 rel（相对 wiki 根、正斜杠、含扩展名）；资料的身份是 bookId。
 */
import { Type, type Static, type TSchema } from 'typebox';

export const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);

/** 相对 wiki 根的路径，正斜杠，不以 / 开头 */
export const Rel = Type.String({ minLength: 1, description: '相对 wiki 根的路径' });
/** wiki 里的目录路径；空串 = wiki 根 */
export const DirRel = Type.String({ description: '相对 wiki 根的目录；空串 = wiki 根' });
export const Id = Type.String({ minLength: 1 });
/** 毫秒时间戳 */
export const Millis = Type.Number();
/** 内容指纹：sha256 hex（与 wiki_page_state.last_seen_hash 同一算法） */
export const ContentHash = Type.String({ minLength: 1, description: 'sha256 hex' });
export const UiLanguage = Type.Union([Type.Literal('zh'), Type.Literal('en')]);
export type UiLanguage = Static<typeof UiLanguage>;

// ── wiki 页面 ─────────────────────────────────────────────────────────────

export const PageType = Type.Union([
  Type.Literal('question'),
  Type.Literal('excerpt'),
  Type.Literal('output'),
  /** 老的内容总结页，只读兼容 */
  Type.Literal('source'),
]);
export type PageType = Static<typeof PageType>;

export const QuestionStatus = Type.Union([
  Type.Literal('未解答'),
  Type.Literal('部分回答'),
  Type.Literal('已回答'),
]);

/**
 * 一页的索引行（对应今天 services/wiki/wikiIndex.ts 的 WikiPage，去掉 Map、改成 JSON 形状）。
 * 反链不放在行里（会让一页的保存牵动所有被链接页的行），走 pages.backlinks 查询与 backlinks 变更。
 */
export const PageMeta = Type.Object({
  rel: Rel,
  type: PageType,
  title: Type.String(),
  status: QuestionStatus,
  /** 页头 topic；不是主题内页面时为 null */
  topic: Nullable(Type.String()),
  createdAt: Nullable(Type.String()),
  mtimeMs: Nullable(Millis),
  /** 内容指纹，写入时作 baseHash 用 */
  hash: ContentHash,
  /** 服务给的单调版本号：这一页每被观察到一次内容变化 +1（含外部编辑器改动） */
  version: Type.Integer({ minimum: 0 }),
  summary: Type.String(),
  bookId: Nullable(Id),
  bookIds: Type.Array(Id),
  /** 引用资料：bookId → 显示名 */
  referenceBooks: Type.Record(Type.String(), Type.String()),
  mergedFrom: Type.Array(Rel),
  /** 解析出的出链目标 rel */
  outLinks: Type.Array(Rel),
  /** 找不到目标的链接名 */
  danglingLinks: Type.Array(Type.String()),
  linkNames: Type.Array(Type.String()),
  parseWarnings: Type.Array(Type.String()),
  noResearchNote: Type.Boolean(),
  /** 审查状态：dirty = 用户改过且与审查快照不同（reviewEngine 的 PageReviewState） */
  review: Type.Union([Type.Literal('clean'), Type.Literal('dirty')]),
  /** 谁改过这一页（wiki_page_state 的两个标记，只增不减） */
  editedBy: Type.Object({ user: Type.Boolean(), ai: Type.Boolean() }),
});
export type PageMeta = Static<typeof PageMeta>;

export const PageContent = Type.Object({
  rel: Rel,
  /** 整份 markdown（含页头） */
  content: Type.String(),
  hash: ContentHash,
  version: Type.Integer({ minimum: 0 }),
  mtimeMs: Nullable(Millis),
});
export type PageContent = Static<typeof PageContent>;

/** wiki 目录里的一项（文件夹、页面、资料原文、替身、其他文件） */
export const WikiEntry = Type.Object({
  rel: Rel,
  isDir: Type.Boolean(),
  size: Nullable(Type.Number()),
  mtimeMs: Nullable(Millis),
});
export type WikiEntry = Static<typeof WikiEntry>;

/**
 * wiki 里不成页的资料文件（1.3.0）：替身（kind = ref，页头 `type: source-ref`，bookId 是它指向的资料）与
 * 原文快照（kind = snapshot，页头 `type: source`，bookId 是页头 book_id，可能没有）。
 */
export const SourceFile = Type.Object({
  rel: Rel,
  kind: Type.Union([Type.Literal('ref'), Type.Literal('snapshot')]),
  bookId: Nullable(Type.String()),
});
export type SourceFile = Static<typeof SourceFile>;

// ── 主题 ─────────────────────────────────────────────────────────────────

/** 主题的身份是主题文件 / 文件夹（rel）；topicId 是旧分组表那一侧，可能没有 */
export const TopicRef = Type.Object({ rel: Rel, topicId: Nullable(Id) });
export type TopicRef = Static<typeof TopicRef>;

export const TopicMeta = Type.Object({
  rel: Rel,
  /** 主题文件夹（新布局）；老布局为 null */
  dir: Nullable(DirRel),
  name: Type.String(),
  topicId: Nullable(Id),
  status: QuestionStatus,
  intro: Type.String(),
  version: Type.Integer({ minimum: 0 }),
});
export type TopicMeta = Static<typeof TopicMeta>;

// ── 资料 ─────────────────────────────────────────────────────────────────

export const BookFormat = Type.Union([
  Type.Literal('epub'),
  Type.Literal('pdf'),
  Type.Literal('article'),
  Type.Literal('transcript'),
  Type.Literal('photos'),
  Type.Literal('image'),
  Type.Literal('file'),
]);

/**
 * 一份资料的元数据（对应今天 src/types/book.ts 的 Book，拆掉三样）：
 * - progress 拆到独立的 ReadingProgress（阅读时高频写，不能牵动书库列表）；
 * - coverData、toc 是大字段，走 books.cover / books.toc 单取。
 */
export const BookMeta = Type.Object({
  id: Id,
  title: Type.String(),
  author: Type.String(),
  language: Type.String(),
  format: BookFormat,
  filePath: Type.String(),
  /** 原文相对 wiki 根的路径；还没落盘为 null */
  relPath: Nullable(Rel),
  fileHash: Nullable(Type.String()),
  mediaPath: Nullable(Type.String()),
  sourceUrl: Nullable(Type.String()),
  transcriptReady: Type.Boolean(),
  totalChars: Nullable(Type.Number()),
  createdAt: Millis,
  firstOpenedAt: Nullable(Millis),
  aiSummary: Nullable(Type.String()),
  tags: Type.Array(Type.String()),
  /** 旧分组 id */
  topicId: Nullable(Id),
  topicSource: Nullable(Type.Union([Type.Literal('ai'), Type.Literal('user')])),
  hasCover: Type.Boolean(),
  version: Type.Integer({ minimum: 0 }),
});
export type BookMeta = Static<typeof BookMeta>;

export const ReadingProgress = Type.Object({
  bookId: Id,
  progressPercent: Type.Number({ minimum: 0, maximum: 100 }),
  currentChapter: Nullable(Type.String()),
  lastReadAt: Nullable(Millis),
  /** EPUB 的 CFI / PDF 的页位置等，阅读器自己解释 */
  position: Nullable(Type.String()),
});
export type ReadingProgress = Static<typeof ReadingProgress>;

export interface TocItem {
  id: string;
  label: string;
  href: string;
  subitems: TocItem[];
}
export const TocItem = Type.Cyclic(
  {
    TocItem: Type.Object({
      id: Type.String(),
      label: Type.String(),
      href: Type.String(),
      subitems: Type.Array(Type.Ref('TocItem')),
    }),
  },
  'TocItem',
);

// ── 订阅 ─────────────────────────────────────────────────────────────────

export const FeedItemStatus = Type.Union([
  Type.Literal('unseen'),
  Type.Literal('seen'),
  Type.Literal('saved'),
  Type.Literal('ignored'),
  Type.Literal('archived'),
]);
export type FeedItemStatus = Static<typeof FeedItemStatus>;

// ── 后台任务 ─────────────────────────────────────────────────────────────

/** 导入、转写、拉订阅这类长任务：命令立即返回 jobId，进度走 job 变更 */
export const JobKind = Type.Union([
  Type.Literal('import'),
  Type.Literal('transcribe'),
  Type.Literal('feedRefresh'),
  Type.Literal('photoImport'),
  Type.Literal('download'),
  Type.Literal('indexing'),
  Type.Literal('migration'),
  Type.Literal('backup'),
]);
export const JobState = Type.Object({
  jobId: Id,
  kind: JobKind,
  phase: Type.Union([
    Type.Literal('queued'),
    Type.Literal('running'),
    Type.Literal('done'),
    Type.Literal('failed'),
    Type.Literal('cancelled'),
  ]),
  /** 关联对象：bookId / feedId / 目标目录等 */
  subject: Nullable(Type.String()),
  /** 0–1，算不出为 null */
  progress: Nullable(Type.Number({ minimum: 0, maximum: 1 })),
  /** 给人看的这一步在干什么（进度条上那句话） */
  label: Nullable(Type.String()),
  error: Nullable(Type.String()),
  startedAt: Millis,
  updatedAt: Millis,
});
export type JobState = Static<typeof JobState>;

/** 结果类型照搬 core 里已有的 TS 接口、服务自产不做运行时校验时用（参数一律要有真 schema） */
export const Opaque = <T>(description?: string) => Type.Unsafe<T>(Type.Unknown({ description }));
