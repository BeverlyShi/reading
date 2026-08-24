/**
 * retrieval/lexicalQuery.ts — 自然语义 query → BM25 lexical query 的确定性派生（P1-2 第一阶段，
 * 方案见 docs/agent-v2-retrieval-trace-issues-20260806.md §8.8）。
 *
 * Researcher 只产出自然语义 query（供 embedding/reranker 使用）；FTS5 是自由文本 OR 拼接
 * （Rust search_chunks_fts 自行 jieba 分词 + lowercase），不理解 what/is 这类英文功能词，
 * 会把它们当有效关键词参与召回，稀释真正的实体词。本文件只做「纯前端 lexical normalization」：
 * Unicode NFKC 归一 + 英文功能词表过滤，不分词（分词交给 Rust jieba）、不做短语保留/词形扩展
 * （第二阶段，暂不做）。
 *
 * 语言路由：
 *   - bookLanguage === 'en'：套用英文规则（NFKC + 停用词过滤，保留否定词）。
 *   - bookLanguage 为 'zh' 或 null/未知：原文原样返回，不套英文规则（中文走既有 jieba 路径，
 *     不能被英文优化破坏）。
 *   - 全部 token 被滤空（或输入本身为空白）：lexicalQuery 返回 null，调用方据此跳过 BM25、
 *     只走向量召回（lexicalFallback='vector_only'）。
 */

/**
 * 英文功能词表（白名单式小表，what/is/the/of 量级）。显式排除否定词
 * （not/no/never/without 等）——它们改变语义极性，过滤会让"未提及"类问题的 BM25 检索失真。
 */
export const ENGLISH_LEXICAL_STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the',
  'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'what', 'which', 'who', 'how', 'why', 'when', 'where',
  'does', 'do', 'did',
  'of', 'in', 'on', 'to', 'for', 'and', 'or', 'as', 'at', 'by', 'with',
]);

/** deriveLexicalQuery 的返回结构，rulesApplied 供 trace 落盘（sinkRetrieval）标注实际套用的规则。 */
export interface LexicalDerivation {
  /** 供 FTS5 使用的窄化查询；null 表示全部被滤空，调用方应跳过 BM25，只走向量召回。 */
  lexicalQuery: string | null;
  /** 本次派生实际套用的规则标识，如 ['nfkc', 'stopwords_en']；zh/未知语言恒为 []（原文原样）。 */
  rulesApplied: string[];
}

/**
 * 派生 BM25 专用的 lexical query。函数不做分词（Rust 侧 jieba 负责），英文路径按空白切分即可——
 * 每个 token 小写后与停用词表比对，被命中则整词剔除，保留原始大小写与顺序。
 */
export function deriveLexicalQuery(naturalQuery: string, bookLanguage: string | null | undefined): LexicalDerivation {
  const trimmed = naturalQuery.trim();
  if (!trimmed) return { lexicalQuery: null, rulesApplied: [] };

  if (bookLanguage !== 'en') {
    // 中文与未知/未回填语言：不套英文规则，原文原样返回。
    return { lexicalQuery: trimmed, rulesApplied: [] };
  }

  const normalized = trimmed.normalize('NFKC');
  // 折叠标点为空白（保留字母/数字/空白/撇号/连字符，兼容 don't、brainSHIFT 这类词内符号）。
  const collapsed = normalized.replace(/[^\p{L}\p{N}\s'-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!collapsed) return { lexicalQuery: null, rulesApplied: ['nfkc', 'stopwords_en'] };

  const tokens = collapsed.split(' ');
  const kept = tokens.filter((token) => !ENGLISH_LEXICAL_STOPWORDS.has(token.toLowerCase()));

  return {
    lexicalQuery: kept.length > 0 ? kept.join(' ') : null,
    rulesApplied: ['nfkc', 'stopwords_en'],
  };
}
