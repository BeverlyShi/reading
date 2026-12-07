/** 资料（书、文章、转写、图片、PDF）、阅读进度、检索、转写 */
import { Type } from 'typebox';

import type {
  McpBookIndexStatus,
  McpBookPage,
  McpChunk,
  McpImagePreview,
  McpSearchResult,
  McpStartTranscriptionResult,
  McpTranscriptSegment,
} from '../../tools/types.js';
import { command, query } from '../op.js';
import { BookMeta, Id, Millis, Nullable, Opaque, ReadingProgress, TocItem, TopicRef, UiLanguage } from '../schema.js';

const ById = Type.Object({ id: Id });

export const LIBRARY = {
  'books.list': query('全部资料的元数据（不含封面、目录、进度）', Type.Object({}), Type.Array(BookMeta)),
  'books.get': query('按 id 取一份资料', ById, Nullable(BookMeta)),
  'books.findBySourceUrl': query('按来源网址查已在库的资料', Type.Object({ url: Type.String({ minLength: 1 }) }), Nullable(BookMeta)),
  'books.cover': query('封面（base64）；没有为 null', ById, Nullable(Type.Object({ mime: Type.String(), data: Type.String() }))),
  'books.toc': query('目录树', ById, Type.Array(TocItem)),
  'books.rawText': query(
    '纯文本正文；转写类拼成带时间与说话人的文字稿。没有正文返回空串',
    Type.Object({ id: Id, lang: Type.Optional(UiLanguage) }),
    Type.String(),
  ),
  'books.chapters': query('建索引时切好的章节', ById, Type.Array(Type.Object({ title: Type.String(), text: Type.String() }))),
  'books.pages': query('PDF 逐页文字', ById, Opaque<McpBookPage[]>('McpBookPage[]')),
  'books.transcript': query('音视频逐句转写', ById, Opaque<McpTranscriptSegment[]>('McpTranscriptSegment[]')),
  'books.indexStatus': query('全部资料的索引进度', Type.Object({}), Opaque<McpBookIndexStatus[]>('McpBookIndexStatus[]')),
  'books.imagePreview': query(
    '图片资料缩成长边 maxEdge 的 JPEG；转不了为 null',
    Type.Object({ id: Id, maxEdge: Type.Integer({ minimum: 16 }) }),
    Opaque<McpImagePreview | null>('McpImagePreview | null'),
  ),

  'books.patch': command(
    '改资料的可编辑字段（只给要改的）',
    Type.Object({
      id: Id,
      patch: Type.Object({
        title: Type.Optional(Type.String({ minLength: 1 })),
        author: Type.Optional(Type.String()),
        tags: Type.Optional(Type.Array(Type.String())),
        aiSummary: Type.Optional(Nullable(Type.String())),
        firstOpenedAt: Type.Optional(Nullable(Millis)),
      }),
    }),
    BookMeta,
    { emits: ['book'] },
  ),
  'books.delete': command(
    '删一份资料：库里的行、原文文件、索引与向量一起删，引用它的页面降级为纯文字',
    ById,
    Type.Object({ degradedPages: Type.Integer() }),
    { atomic: true, emits: ['book', 'progress', 'entry', 'page'] },
  ),
  'books.moveToTopic': command(
    '把资料归到一个主题（挪原文文件 + 改归属）；topic 为 null = 回到待整理。source=user 表示手动归类（AI 以后不挪）',
    Type.Object({ id: Id, topic: Nullable(TopicRef), source: Type.Union([Type.Literal('user'), Type.Literal('ai')]) }),
    BookMeta,
    { atomic: true, emits: ['book', 'entry', 'topic'] },
  ),
  'books.savePages': command(
    '整本重写 PDF 的逐页文字（扫描版识字后回写）',
    Type.Object({ id: Id, pages: Type.Array(Type.Object({ page: Type.Integer({ minimum: 1 }), text: Type.String() })) }),
    Type.Null(),
    { emits: ['book'] },
  ),

  'progress.get': query('一份资料的阅读进度；没读过为 null', Type.Object({ bookId: Id }), Nullable(ReadingProgress)),
  'progress.list': query('全部阅读进度（书库排序、继续阅读用）', Type.Object({}), Type.Array(ReadingProgress)),
  'progress.save': command(
    '保存阅读进度。可以高频调（服务合并写入）；只产生 progress 变更，不动 book',
    ReadingProgress,
    Type.Null(),
    { callers: ['ui'], emits: ['progress'] },
  ),
  'progress.saveChapterRead': command(
    '1.7：记一章的有效阅读秒数与是否算读过（阅读计时，按书 + 章覆盖写）',
    Type.Object({
      bookId: Id,
      chapterHref: Type.String({ minLength: 1 }),
      readSeconds: Type.Integer({ minimum: 0 }),
      isRead: Type.Boolean(),
      lastActiveAt: Millis,
    }),
    Type.Null(),
    { callers: ['ui'] },
  ),

  'search.library': query(
    '在资料原文里检索（词法 + 语义融合）。bookIds 不给 = 全库可检索的',
    Type.Object({
      query: Type.String({ minLength: 1 }),
      bookIds: Type.Optional(Type.Array(Id)),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
    }),
    Opaque<McpSearchResult[]>('McpSearchResult[]'),
  ),
  'chunks.get': query('按 id 取一个段落块', ById, Opaque<McpChunk | null>('McpChunk | null')),
  'chunks.ofChapter': query('同一章的全部段落块（原文顺序）', Type.Object({ chapterChunkId: Id }), Opaque<McpChunk[]>('McpChunk[]')),

  'transcribe.start': command(
    '开一次转写，立即返回；cleanup 不给按用户设置，force 跳过缓存重新识别（会重新计费）',
    Type.Object({
      bookId: Id,
      cleanup: Type.Optional(Type.Boolean()),
      force: Type.Optional(Type.Boolean()),
      /** 1.2：还没下载的播客，界面解析出的音频直链（服务下载到本地并用直链走云端识别，不再上传） */
      audioUrl: Type.Optional(Type.String({ minLength: 1 })),
      /** 1.2：界面从播放器读到的时长（毫秒），服务自己读不到时长时用它判断要不要关说话人分离 */
      durationMs: Type.Optional(Type.Number({ minimum: 0 })),
    }),
    Opaque<McpStartTranscriptionResult & { jobId?: string }>('McpStartTranscriptionResult & { jobId }'),
    { job: true, emits: ['job', 'book'] },
  ),
  'transcribe.state': query(
    '一份音视频的转写状态与当前步骤',
    Type.Object({ bookId: Id }),
    Type.Object({
      state: Type.Union([Type.Literal('idle'), Type.Literal('transcribing'), Type.Literal('failed')]),
      label: Nullable(Type.String()),
    }),
  ),
} as const;
