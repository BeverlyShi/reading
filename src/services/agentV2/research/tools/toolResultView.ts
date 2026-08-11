/**
 * research/tools/toolResultView.ts — 检索/读页共用的结果渲染 + 超时封装（BEV-371/373）
 *
 * 从 toolExecutor.ts 抽出（BEV-373）：read_page（tools/readPage.ts）与检索工具共用同一套
 * 「登记记录 → 模型可见候选」映射、预算余量计算、超时/取消封装。抽到独立文件是为了避免
 * toolExecutor.ts（分派调用 readPage.ts）与 readPage.ts 相互 import 成环——两边都从这里
 * 单向导入，谁也不依赖谁。
 */

import { aliasFor, type ResearchBudgetState, type SearchCandidateRecord } from '../../protocol';

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url || '未知来源';
  }
}

export interface ModelCandidate {
  alias: string;
  snippet: string;
  citable: boolean;
  source: string;
  locatorHint?: string;
  /** BEV-378：候选来历，只对 web 候选有意义；book 候选恒不设置，由渲染层落回 [book] */
  origin?: 'search' | 'read_page';
  /**
   * P0-3B（BEV-368 §8.4）：AI 生成的导航说明，non-citable——只对 book 候选可能存在，
   * 渲染层（loopMessages.ts）必须显式标注，不能只靠字段名暗示。
   */
  contextNote?: string;
  /**
   * 特斯拉方案 3：网页候选的发布日期（登记簿 sourceFacts.publishedAt），只对 web 候选有意义
   * （书没有发布日期语义）。缺省不等于"新"——渲染层必须落回 [日期未知]，见 publishedDateTag。
   */
  publishedAt?: string;
}

/** 未知发布日期的显式标记。省略不写会让模型默认候选是新的，这正是方案 3 要堵的洞。 */
export const UNKNOWN_PUBLISHED_TAG = '[日期未知]';

/**
 * sourceFacts.publishedAt 的统一读取口径：search_web（tools/searchWeb.ts）与 read_page
 * （tools/readPage.ts）往登记簿写的是同一个字段，但供应商给的可能是完整 ISO 时间戳、也可能
 * 只有日期。统一截到 YYYY-MM-DD，是为了让判官能直接做「证据日期 vs 需求日期」的逐字对比，
 * 不用自己解析时区；认不出的格式原样保留——宁可让模型看到原始文本，也不静默丢掉日期。
 */
export function readPublishedAt(sourceFacts: Record<string, unknown>): string | undefined {
  const raw = sourceFacts.publishedAt;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const isoDate = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return isoDate ? isoDate[1] : trimmed;
}

/** 候选行里的日期标记，各渲染层（loopMessages / sufficiencyGate）共用同一种写法。 */
export function publishedDateTag(publishedAt?: string): string {
  return publishedAt ? `[日期: ${publishedAt}]` : UNKNOWN_PUBLISHED_TAG;
}

/**
 * SearchCandidateRecord → 模型可见候选。candidateRef/actionId/resultId/CFI 一律不进这里。
 * web 分支额外识别 read_page 登记的 heading/paragraphIndex（sourceFacts 里有则展示为
 * locatorHint，没有 heading 时退回「第 N 段」；search_web 摘要候选没有这两个字段，行为
 * 与 BEV-371 时期完全一致，不受影响），以及 origin（供 loopMessages 渲染 [snippet]/[page]）。
 */
export function toModelCandidate(record: SearchCandidateRecord): ModelCandidate {
  if (record.sourceType === 'book') {
    const facts = record.sourceFacts as { bookTitle?: string; chapterTitle?: string };
    const title = facts.bookTitle ?? '未知书籍';
    // BEV-380：chapterTitle 已经拼进 source（"《书名》· 章节"），不再重复写进 locatorHint——
    // 否则渲染出 "《书名》· 章节 · 章节: ..."（章节标签重复），单章节短文档尤其明显
    // （chapterExtractor.ts 无章节结构时兜底 chapterTitle='全文'，渲染出 "· 全文 · 全文:"）。
    return {
      alias: aliasFor(record.aliasOrdinal),
      snippet: record.snippet,
      citable: record.citable,
      source: facts.chapterTitle ? `《${title}》· ${facts.chapterTitle}` : `《${title}》`,
      ...(record.contextNote ? { contextNote: record.contextNote } : {}),
    };
  }
  const facts = record.sourceFacts as {
    url?: string;
    title?: string;
    heading?: string;
    paragraphIndex?: number;
  };
  const domain = domainOf(facts.url ?? '');
  const locatorHint = facts.heading
    ?? (typeof facts.paragraphIndex === 'number' ? `第${facts.paragraphIndex + 1}段` : undefined);
  // publishedAt 此前只落在 sourceFacts 里、不进模型可见候选，判官与成文因此分不出一个价格是
  // 今天的还是三个月前的（方案 3）。search_web 与 read_page 写的是同一个字段，这里一并覆盖。
  const publishedAt = readPublishedAt(record.sourceFacts);
  return {
    alias: aliasFor(record.aliasOrdinal),
    snippet: record.snippet,
    citable: record.citable,
    source: facts.title ? `${domain} · ${facts.title}` : domain,
    ...(locatorHint ? { locatorHint } : {}),
    origin: record.origin ?? 'search',
    ...(publishedAt ? { publishedAt } : {}),
  };
}

export async function currentBudgetRemaining(
  deriveBudgetState: (researchSessionId: string) => Promise<ResearchBudgetState>,
  researchSessionId: string,
): Promise<{ searchCalls: number; pageReads: number }> {
  const state = await deriveBudgetState(researchSessionId);
  return {
    searchCalls: Math.max(0, state.limits.searchCalls - state.spentSearchCalls),
    pageReads: Math.max(0, state.limits.pageReads - state.spentPageReads),
  };
}

// ── 超时 / 取消（同 research/scheduler.ts 的 runWithTimeout 手法）──────────

export class ToolTimeoutError extends Error {
  constructor(ms: number) {
    super(`操作超时（${ms}ms）`);
    this.name = 'ToolTimeoutError';
  }
}

export class ToolAbortedError extends Error {
  constructor() {
    super('操作已取消');
    this.name = 'ToolAbortedError';
  }
}

/**
 * 注意能力边界：底层调用（searchBooks/searchWeb/readWebpage）不接收 AbortSignal，这里只能
 * 停止「等待」，停不掉已经发出去的请求。取消/超时都必须让 race 落地。
 */
export async function runWithTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  outer?: AbortSignal,
): Promise<T> {
  if (outer?.aborted) throw new ToolAbortedError();
  const controller = new AbortController();
  let onAbort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ToolTimeoutError(timeoutMs));
        }, timeoutMs);
        onAbort = () => {
          controller.abort();
          reject(new ToolAbortedError());
        };
        outer?.addEventListener('abort', onAbort);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) outer?.removeEventListener('abort', onAbort);
  }
}
