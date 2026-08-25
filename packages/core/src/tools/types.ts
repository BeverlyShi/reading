/**
 * tools/types.ts — 工具语义层的入参出参与执行依赖（从 src/services/mcpBridgeService.ts 搬）。
 *
 * 这里的取数类型刻意只声明**工具真正读到的那几个字段**，不照抄 app 内的 Book / CardDoc /
 * NormalizedSearchResult：core 不该认识前端的领域模型，而前端那几个类型是这几个的超集，
 * 结构化类型让 productionMcpToolDeps 原样满足本接口，无需任何适配代码。
 */

import type { OutlineOp, OutlineSnapshot } from '../outline/types.js';
import type {
  PresentationApplyResult,
  PresentationInspection,
  PresentOutlineRequest,
} from '../presentation/types.js';

/** 参数不合法 / 前提不满足：回执走 ok:false，由 Claude 自己改参数重试，不是运行时故障 */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

/** 书目：list_books 的出参与 search_library 的取值域，只用得上这几个字段 */
export interface McpBook {
  id: string;
  title: string;
  author?: string;
  /** 'epub' | 'pdf' | 'article' | 'transcript' …（core 不枚举，出参原样透出） */
  format: string;
  sourceUrl?: string;
  createdAt?: number;
  topicId?: string | null;
}

/** 主题：browse_library 的总览行（books.topic_id 指向它） */
export interface McpTopic {
  id: string;
  name: string;
  summary?: string;
  /** 'ai' = AI 按正文自动聚出来的，'user' = 用户手动建的（AI 永不覆盖，见 v21 迁移） */
  source: 'ai' | 'user';
}

/**
 * 一本书的索引进度（mm_book_status 的两列，原样透出不翻译）。
 * 翻成人话的那一步在 indexState()——两侧宿主取数口径一致，翻译只写一遍。
 */
export interface McpBookIndexStatus {
  bookId: string;
  /** mm_book_status.embedding_status：'pending' | 'done' | 'partial' | 'skipped'（列是自由文本，不枚举） */
  embeddingStatus: string;
  /** mm_book_status.phase1_done：分块是否跑完（没分块就没有向量可搜） */
  chunked: boolean;
}

/** 一个段落块（paragraph_chunks 一行 + JOIN 来的章节标题），read_source_context 的取值域 */
export interface McpChunk {
  id: string;
  bookId: string;
  chapterChunkId: string;
  seq: number;
  text: string;
  chapterTitle?: string;
}

/** 项目摘要里翻译用得上的那几个字段（ProjectSummary 的子集，统计一个都用不上） */
export interface McpProjectRef {
  id: string;
  name: string;
  sourceTopicId: string | null;
  sourceBookIds: string[];
}

/** 画布范围：书镜头 / 项目镜头（同 app 内 CanvasScope） */
export interface McpCanvasScope {
  kind: 'book' | 'project';
  id: string;
}

/** 画布写作卡片（CardDoc 的子集）。docJson 为 TipTap 文档 JSON 原文 */
export interface McpCardDoc {
  id: string;
  title: string;
  docJson: string;
  updatedAt?: number;
}

/** 一条检索命中（NormalizedSearchResult 的子集，只取工具出参要用的字段） */
export interface McpSearchResult {
  snippet: string;
  /** 没有可定位 CFI 的命中不能当出处引用（同 agent 侧 citable 的口径） */
  citable: boolean;
  book?: {
    bookRef: string;
    bookTitle: string;
    chapterTitle?: string;
    /**
     * 命中的 paragraph_chunks.id。**必填**：出参里原样透出，read_source_context 只认它。
     * 曾经是可选的，无头侧的 searchBooks 漏填也没人发现（工具层用 `?:` 把字段静默省掉了），
     * 结果 MCP 每条命中都没有 chunk_id、上下文接力整条断掉。可选性就是这个 bug 的藏身处。
     */
    chunkId: string;
  };
}

/** 跨书检索入参（BookSearchInput 的子集，形状与 agentV2 的 SearchAction 对齐） */
export interface McpSearchInput {
  action: {
    actionId: string;
    questionId: string;
    source: 'book';
    query: string;
    targetRefs: string[];
  };
  searchableBookIds: string[];
  bookTitles: Map<string, string>;
}

/**
 * 一个主题的整份大纲（commands/outline.readOutlineTree 的返回，结构化兼容）。
 * 这里只声明 read_outline 用得上的形状，不从 commands 里 import——工具层不该认识命令层。
 */
export interface McpOutlineTree {
  snapshot: OutlineSnapshot;
  latestVersion: { seq: number; note: string; author: string; createdAt: number } | null;
}

/**
 * 六件只读工具的执行依赖。app 内的生产接线见 mcpBridgeService.productionMcpToolDeps，
 * 无头侧见 core/node/deps.ts 的 createNodeToolDeps，单测一律自己传桩。
 */
export interface McpToolDeps {
  listBooks: () => Promise<McpBook[]>;
  /** 全部主题（browse_library 的总览，books.topic_id 的取值域） */
  listTopics: () => Promise<McpTopic[]>;
  /** 全部书的索引进度（browse_library 的三态与 search_library 的未就绪警告都读它） */
  listIndexStatus: () => Promise<McpBookIndexStatus[]>;
  /** 按 id 取一个段落块；库里没有这个 id 时返回 null（read_source_context 据此报错） */
  findChunk: (chunkId: string) => Promise<McpChunk | null>;
  /** 同一章的全部段落块（按 seq 升序 = 原文顺序） */
  listChapterChunks: (chapterChunkId: string) => Promise<McpChunk[]>;
  listProjects: () => Promise<McpProjectRef[]>;
  searchBooks: (input: McpSearchInput) => Promise<McpSearchResult[]>;
  /** 某个画布范围下的写作卡片（read_excerpts 的取数口，同 app 内画布用的那一份） */
  loadCardDocs: (scope: McpCanvasScope) => Promise<McpCardDoc[]>;
  /** 按来源 URL 查已在架的书（import_article 先查重，命中就不再导一遍） */
  findBookBySourceUrl: (url: string) => Promise<McpBook | null>;
  /** 某个主题的整份大纲（read_outline 的取数口）；主题还没有大纲时给一份空快照 */
  readOutline: (topicId: string) => Promise<McpOutlineTree>;
  /** 从持久化数据重建 Catalog 与受管理画布状态；只读且不得创建项目。 */
  inspectCanvasPresentation: (topicId: string) => Promise<PresentationInspection>;
}

/**
 * 大纲写入的执行依赖：**只有 app 侧接线**。写一律发生在渲染进程（无头侧把 revise_outline
 * 转发过去，见 packages/mcp/appBridge），所以它不进 McpToolDeps，与 import_article 的
 * importToBookshelf 同一档待遇。
 */
export interface McpOutlineWriteDeps {
  /** 应用一批原语并记一个版本（app 侧接 commands/outline.writeOutlineRevision，author='agent'） */
  writeOutline: (
    topicId: string,
    ops: OutlineOp[],
    note: string,
  ) => Promise<{ seq: number; snapshot: OutlineSnapshot }>;
}

/** 画布呈现写入只在 app 渲染进程执行，无头 MCP 只负责转发。 */
export interface McpPresentationWriteDeps {
  applyOutlinePresentation: (request: PresentOutlineRequest) => Promise<PresentationApplyResult>;
}

export interface McpToolReply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}
