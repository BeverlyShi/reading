/**
 * 导入流水线 / 语义分块类型。
 * 历史：原脑图（mindmap）类型文件；脑图功能移除（BEV-193）后仅保留
 * 分块、句子、已读章节与处理状态类型——RAG 语义检索与阅读统计的依赖。
 */

// ── 语义分块类型 ──────────────────────────────────────────────────────────────

export type ExtractionStatus = 'pending' | 'processing' | 'done' | 'failed';
export type EmbeddingStatus = 'pending' | 'done' | 'partial' | 'skipped';

/** 章节块：一章对应一条（超大章节 >20000 字时内部再拆成多条） */
export interface ChapterChunk {
  id: string;
  bookId: string;
  chapterHref: string;
  chapterTitle: string | null;
  charCount: number;
  cfiStart: string | null;
  cfiEnd: string | null;
  summaryOrder: number;
  extractionStatus: ExtractionStatus;
  createdAt: number;
  updatedAt: number;
}

/** 段落组块：每章内按 h2/h3 + 1500 字分割的文本段 */
export interface ParagraphChunk {
  id: string;
  bookId: string;
  chapterChunkId: string;
  text: string;
  charCount: number;
  cfiStart: string | null;
  cfiEnd: string | null;
  seq: number;
  /** BEV-377 第三步：LLM 生成的 50~100 字定位上下文（未注释为 null）。
   *  仅供检索索引（embedding/FTS/rerank）拼接使用，展示/引用一律用 text。 */
  contextText: string | null;
  /** 结构组标识（C1）：该 chunk 属于某个列表/表格等结构整体时非空；同组多块共享同一 id。旧数据为 null */
  structGroupId: string | null;
}

export interface Sentence {
  id: string;
  bookId: string;
  chapterHref: string;
  ordinal: number;
  text: string;
  cfiRange: string;
  createdAt: number;
  /** 关联 paragraph_chunks.id（v6 新增，旧数据为 null） */
  chunkId: string | null;
  /** 句子在所属 chunk 内的顺序序号（v6 新增，旧数据为 null） */
  seqInChunk: number | null;
  /** 句子所属的分节序号（提取时精确记录，仅内存传递（分块用），不落库） */
  sectionIndex?: number;
  /** 结构组序号（C1，提取时记录，仅内存传递）：同一 <ol>/<ul>/<table>/<blockquote>/<pre> 内的句子共享 */
  structGroupIndex?: number;
  /** 结构组内的条目序号（如 <li> 的序数，C1），用于超长组在条目边界切分 */
  structItemIndex?: number;
}

export interface ChapterReadStatus {
  bookId: string;
  chapterHref: string;
  readSeconds: number;
  isRead: boolean;
  lastActiveAt: number;
}

export interface MmBookStatus {
  bookId: string;
  phase1Done: boolean;
  lastError: string | null;
  embeddingStatus: EmbeddingStatus;
  embeddingModel: string | null;
  /** BEV-380：该书是否已跑过一次正文语言检测（books.language 回填） */
  languageBackfilled: boolean;
}
