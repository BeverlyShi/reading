/**
 * search/types.ts — 书内检索链路的结果协议。
 *
 * 这几个形状原来长在内置 agent 的 protocol 里（researchProcess.ts / shared.ts）。内置 agent
 * 退役时整块协议一并删除，而书内检索仍要活着——对外的 MCP 工具 search_library 直接消费它
 * （见 mcpBridgeService.ts）。故只把检索链路真正产出的字段搬过来，研究计划/督导决策/证据
 * 登记那些纯 agent 概念一律不带。
 *
 * 与 `@reading/core/tools` 的 McpSearchResult 的分工：那边是**工具出参**的最小子集（无头侧
 * 与 app 侧共用），这边是 app 内检索适配层的完整产出（多带 CFI、coverage、contextNote 等），
 * 前者是后者的结构化子集，赋值时天然兼容，不需要适配代码。
 */

/** 检索路径。书内检索只产出 'book'，'web' 保留是因为结果形状对下游是同一个。 */
export type SearchSource = 'book' | 'web';

/** 取证目标：coverage 走 bootstrap 结构读取，relevance 走语义检索。 */
export type EvidenceGoal = 'coverage' | 'relevance';

export type SourceCoverage = 'partial' | 'complete';

export interface SourceCoverageState {
  sourceRef: string;
  coverage: SourceCoverage;
  /**
   * skeleton_first_paragraph：coverage 骨架逐章条目——snippet 只是章节标题，正文只有首段
   * 全文，与 structural_sample（真实章节正文截断读取）语义不同，不能共用一个字面量。
   */
  reason: 'full_text_loaded' | 'chapter_fully_read' | 'structural_sample'
    | 'skeleton_first_paragraph' | 'semantic_hits';
}

/**
 * 一次书内检索请求。actionId / questionId 是调用方给的追溯标识，检索侧只原样带回结果里。
 */
export interface SearchAction {
  actionId: string;
  questionId: string;
  source: SearchSource;
  query: string;
  /** 书内检索的限定范围；留空表示在 searchableBookIds 全集内搜。必须是真实资源 ref */
  targetRefs?: string[];
}

export interface NormalizedBookResult {
  bookRef: string;
  bookTitle: string;
  chapterTitle?: string;
  /**
   * 这条命中所属的遍历单元——恒是 `chapter:<bookId>:<spine href>`（@reading/core/refs
   * chapterRef）。事实来源是章节结构本身（命中的 chapter_chunks.chapter_href、coverage
   * bootstrap 的目录章节 href），不是人类可读的 chapterTitle。章节 href 未随命中带出的
   * 旧链路/桩数据缺省，即「不归属任何遍历单元」，不猜。
   */
  coverageUnitRef?: string;
  chunkId: string;
  /** 整段 chunk 原文。摘录（snippet）之外的全文，消费方引用原文时读它 */
  text: string;
  cfiStart?: string;
  cfiEnd?: string;
  /**
   * paragraph_chunks.context_text（Contextual Retrieval 注释），供判断"为什么命中"，
   * non-citable——不得作为引文或事实主张来源，已在 toResult() 截断到
   * NOTE_MAX_CHARS_PER_CANDIDATE。检索命中缺注释（存量未标注）时缺省。
   */
  contextNote?: string;
  /**
   * 候选来历：`search_anchor` 是检索直接命中的锚点，`structural_neighbor` 是锚点的同章
   * 前后块/同结构组兄弟块被晋升成的正式候选。**不改变引用资格**——citable 仍只看 cfiStart。
   */
  origin?: 'search_anchor' | 'structural_neighbor';
}

export interface NormalizedSearchResult {
  /** 稳定可复算的结果标识（见 resultRef.ts）：重放同一条命中必须得到同一个值 */
  resultRef: string;
  actionId: string;
  questionId: string;
  source: SearchSource;
  title: string;
  snippet: string;
  /**
   * 工具摘录前的来源正文长度；缺省兼容旧记录。只用于区分「来源 → 摘录」和
   * 「摘录 → 交付」两层截断。
   */
  snippetSourceChars?: number;
  /**
   * 能否作为出处引用。定位需要 cfiStart，而 ParagraphChunk.cfiStart 允许为 null——
   * 这类命中标 false，仍进结果供判断，但不得被引用为出处。
   */
  citable: boolean;
  book?: NormalizedBookResult;
  /** contextNote 被摘录前的来源长度；用途与 snippetSourceChars 相同。 */
  contextNoteSourceChars?: number;
  /**
   * 短文档直读命中：整书全部 chunk 已一次性返回，非按相关性排序的检索结果。
   * 消费方据此判断「继续检索不会有新结果」。
   */
  directRead?: boolean;
  /** 按来源记录的覆盖度；旧记录缺省。 */
  sourceCoverage?: SourceCoverageState;
  /** coverage bootstrap 的 TOC / 精确范围说明，只作上下文，不作为可引用证据。 */
  coverageContext?: string;
}
