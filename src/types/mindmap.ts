export type NodeType    = 'core_claim' | 'argument' | 'evidence' | 'action';
export type NodeSource  = 'ai' | 'user';
export type BookType    = 'knowledge' | 'narrative';
export type BatchStatus = 'pending' | 'processing' | 'done' | 'failed';

export interface MindmapNode {
  id: string;
  bookId: string;
  parentId: string | null;
  label: string;
  detail: string | null;
  sourceQuote: string | null;
  cfiHint: string | null;
  nodeType: NodeType;
  nodeSource: NodeSource;
  chapterRef: string | null;
  isLocked: boolean;
  isDeleted: boolean;
  sortOrder: number;
  positionX: number | null;
  positionY: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MindmapMeta {
  bookId: string;
  bookType: BookType | null;
  rootLocked: boolean;
  lastGeneratedAt: number | null;
  generatedChapters: string[];
  updateIntervalPages: number;
}

export interface PendingBatch {
  id: string;
  bookId: string;
  chapterHref: string;
  textContent: string;
  cfiStart: string | null;
  cfiEnd: string | null;
  status: BatchStatus;
  retryCount: number;
  errorMsg: string | null;
  createdAt: number;
  updatedAt: number;
}

// ── AI response shapes ─────────────────────────────────────────────────────

export interface AiFirstGenResult {
  book_type: BookType;
  core_claim_suggestion: string;
  arguments: AiArgument[];
}

export interface AiIncrementalResult {
  update_root: string | null;
  append_evidence: AiAppendEvidence[];
  new_arguments: AiArgument[];
}

export interface AiArgument {
  label: string;
  detail: string;
  evidence: AiEvidence[];
  action?: string;
}

export interface AiEvidence {
  label: string;
  detail: string;
  source_quote: string | null;
}

export interface AiAppendEvidence {
  parent_node_id: string;
  label: string;
  detail: string;
  source_quote: string | null;
}

// ── V2 类型（新脑图系统）─────────────────────────────────────────────────────

export type NodeTypeV2 = 'root' | 'core_argument' | 'sub_argument' | 'evidence';

// ── V3 语义分块类型 ───────────────────────────────────────────────────────────

export type ExtractionStatus = 'pending' | 'processing' | 'done' | 'failed';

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
}

/** 供 Phase 2 使用的完整章节数据（paragraph_chunks + sentences） */
export interface ChapterProcessingData {
  href: string;
  title: string;
  chapterChunkId: string;
  /** 章节的当前抽取状态，用于断点续跑判断 */
  extractionStatus: ExtractionStatus;
  chunks: Array<{
    id: string;              // paragraph_chunk.id
    text: string;
    cfiStart: string | null;
    sentences: Array<{ id: string; text: string; seqInChunk: number; cfiRange: string; ordinal: number }>;
  }>;
}

export interface NewMindmapNode {
  id: string;
  bookId: string;
  parentId: string | null;
  label: string;
  detail: string | null;
  nodeType: NodeTypeV2;
  nodeSource: NodeSource;   // 复用已有 'ai' | 'user'
  chapterRef: string | null;
  sortOrder: number;
  isLocked: boolean;
  isDeleted: boolean;
  createdAt: number;
  updatedAt: number;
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
  phase2Done: boolean;
  phase2Progress: { done: number; total: number } | null;
  lastError: string | null;
}

// Worker 消息协议
export interface ChapterPayload {
  href: string;
  title: string;
  sentences: Array<{ id: string; text: string; cfiRange: string; ordinal: number }>;
}

export type WorkerInMessage =
  | {
      type: 'START';
      bookId: string;
      bookTitle: string;
      bookAuthor: string;
      apiKey: string;
      chapters: ChapterPayload[];
    }
  | { type: 'ABORT' };

export interface NodeSentenceRow {
  nodeId: string;
  sentenceId: string;
  seq: number;
}

export type WorkerOutMessage =
  | {
      type: 'CHAPTER_DONE';
      chapterHref: string;
      done: number;
      total: number;
      nodes: NewMindmapNode[];
      nodeSentences: NodeSentenceRow[];
    }
  | { type: 'ALL_DONE' }
  | { type: 'ERROR'; chapterHref: string; message: string }
  | { type: 'PROGRESS'; message: string };

// ── 分批累积分析类型（内存中间态，不持久化到 SQLite）────────────────────────

export interface AccumulatedEvidence {
  label: string;
  source_sentence_ids: string[];
}

export interface AccumulatedSubArgument {
  label: string;
  detail?: string;
  /** 直接支撑该子论点的原文引用 */
  source_sentence_ids: string[];
  evidence: AccumulatedEvidence[];
}

/**
 * 分批累积分析的中间结构体。
 * 每批 AI 调用后更新，整章处理完毕后通过 accumulatedToAiResponse + parseChapterResponseV2 落库。
 */
export interface AccumulatedStructure {
  core_argument: string;
  sub_arguments: AccumulatedSubArgument[];
}

/** 传给 buildAccumulativeIncrementalPrompt 的批次上下文 */
export interface AccumulativeBatchContext {
  /** 当前批次索引（0-based，0 = 第一批） */
  batchIndex: number;
  /** 本章总批次数 */
  totalBatches: number;
}
