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
import { BookFormat, BookMeta, Id, Millis, Nullable, Opaque, ReadingProgress, Rel, TocItem, TopicRef, UiLanguage } from '../schema.js';

const ById = Type.Object({ id: Id });

/** 1.8：补抽 / 补生成要处理的那几份资料（只给定位原文要的几样） */
const PendingBook = Type.Object({ id: Id, format: BookFormat, filePath: Type.String(), relPath: Nullable(Rel) });

/** 1.8：转写句的原样一行（阅读页按 paragraph / 说话人分段要用，books.transcript 只给拼好的文字） */
const TranscriptRow = Type.Object({
  idx: Type.Integer(),
  startMs: Type.Number(),
  endMs: Type.Number(),
  /** 识别原文 */
  text: Type.String(),
  /** 整理过的文字；没整理为 null */
  cleanText: Nullable(Type.String()),
  /** 整理时分的自然段号；没整理为 null */
  paragraph: Nullable(Type.Integer()),
  speakerId: Nullable(Type.Integer()),
});

/** 1.8：导入落库的一行（books 的列，id 不给由服务生成） */
const NewBook = Type.Object({
  id: Type.Optional(Id),
  filePath: Type.String({ minLength: 1 }),
  title: Type.String(),
  author: Type.Optional(Type.String()),
  language: Type.Optional(Type.String()),
  format: BookFormat,
  /** 封面 data URL */
  coverData: Type.Optional(Nullable(Type.String())),
  mediaPath: Type.Optional(Nullable(Type.String())),
  /** 目录树（解析器给的原样存，books.toc 读回） */
  toc: Type.Optional(Type.Array(Type.Unknown())),
  sourceUrl: Type.Optional(Nullable(Type.String())),
  /** 本地原件的内容指纹（复制进 wiki 前算的，查重用） */
  sourceHash: Type.Optional(Nullable(Type.String())),
  /** 从订阅收进来的记来源订阅源 */
  feedId: Type.Optional(Nullable(Id)),
  createdAt: Type.Optional(Millis),
});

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

  'books.storedText': query(
    '1.8：库里原样存的正文（文章 HTML / 纯文本、音视频的简介）；不拼转写稿、不转格式。没有为 null',
    ById,
    Nullable(Type.String()),
  ),
  'books.transcriptRows': query('1.8：音视频逐句转写的原样行（含整理文字、自然段号、说话人），按句序', ById, Type.Array(TranscriptRow)),
  'books.findDuplicate': query(
    '1.8：导入查重。file_path 命中 filePaths、source_url 命中 sourceUrls、内容指纹（file_hash / source_hash）命中 hashes，任一即算；返回已有那份的 id',
    Type.Object({
      filePaths: Type.Optional(Type.Array(Type.String())),
      sourceUrls: Type.Optional(Type.Array(Type.String())),
      hashes: Type.Optional(Type.Array(Type.String())),
    }),
    Nullable(Id),
  ),
  'books.pendingText': query(
    '1.8：启动补齐要处理的资料。pdfPages = 还没有逐页文字的 PDF；bookText = 落在 wiki 里、有正文可生成文字版的（epub、有逐页文字的 PDF、转写好的音视频）。新导入的在前',
    Type.Object({ kind: Type.Union([Type.Literal('pdfPages'), Type.Literal('bookText')]) }),
    Type.Array(PendingBook),
  ),

  'books.create': command(
    '1.8：导入落一行资料；给了 rawText 一并存正文。放进 wiki 文件夹（relPath）由调用方随后做',
    Type.Object({ book: NewBook, rawText: Type.Optional(Type.String()) }),
    BookMeta,
    { emits: ['book'] },
  ),
  'books.setContent': command(
    '1.8：整份替换库里存的正文（插件重存同一网址、图片本地化改地址、正文解析完落库）；给了 title 一并改标题',
    Type.Object({ id: Id, rawText: Type.String(), title: Type.Optional(Type.String({ minLength: 1 })) }),
    Type.Null(),
    { emits: ['book'] },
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
        /** 1.8 起：导入侧与原文位置的几样（订阅收录改来源、正文解析完记字数、落盘 / 挪动后的位置、存量 YouTube 改格式） */
        sourceUrl: Type.Optional(Nullable(Type.String())),
        totalChars: Type.Optional(Nullable(Type.Integer({ minimum: 0 }))),
        relPath: Type.Optional(Nullable(Rel)),
        fileHash: Type.Optional(Nullable(Type.String())),
        filePath: Type.Optional(Type.String({ minLength: 1 })),
        format: Type.Optional(BookFormat),
      }),
    }),
    BookMeta,
    { emits: ['book'] },
  ),
  'books.delete': command(
    '删一份资料在库里的那部分：行、全文检索与向量、订阅条目的收录指向，画布书锚降级（原文文件、图片等库外文件由界面清；degradedPages 目前恒为 0）',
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
    '整本重写 PDF 的逐页文字（扫描版识字后回写）。1.8：failed = 补抽失败，整本换成失败哨兵（pages 忽略），以后不再补抽',
    Type.Object({
      id: Id,
      pages: Type.Array(Type.Object({ page: Type.Integer({ minimum: 1 }), text: Type.String() })),
      failed: Type.Optional(Type.Boolean()),
    }),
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

  'progress.addActiveSeconds': command(
    '1.8：给某一天累加有效阅读秒数（界面攒一阵再写）',
    Type.Object({ day: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }), seconds: Type.Integer({ minimum: 1 }) }),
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
