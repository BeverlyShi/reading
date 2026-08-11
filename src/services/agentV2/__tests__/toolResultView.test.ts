/**
 * toolResultView.test.ts — research/tools/toolResultView.ts 的 toModelCandidate（BEV-380）
 *
 * 覆盖：book 候选的 chapterTitle 已经拼进 source，不应再重复写进 locatorHint——
 * 否则渲染层（loopMessages.ts renderSearchToolResult）会拼出「· 全文 · 全文:」这类重复
 * 标签（chapterExtractor.ts 无章节结构的短文档兜底 chapterTitle='全文'，最容易暴露）。
 * web 候选的 locatorHint（heading/段号）行为不变。
 *
 * 特斯拉方案 3：web 候选把 sourceFacts.publishedAt 带进模型可见候选（search_web 与 read_page
 * 同一读取口径），缺省时不设字段、由渲染层落回 [日期未知]。
 */
import { describe, it, expect } from 'vitest';
import { toModelCandidate } from '../research/tools/toolResultView';
import { renderSearchToolResult } from '../research/loopMessages';
import type { SearchCandidateRecord, SearchToolResult } from '../protocol';

function bookCandidate(overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: 'cand_1',
    actionId: 'a1',
    researchSessionId: 'rs-1',
    sourceType: 'book',
    citable: true,
    resultId: 'r1',
    snippet: '原文片段',
    sourceFacts: { bookTitle: '短文一篇', chapterTitle: '全文' },
    aliasOrdinal: 1,
    ...overrides,
  };
}

describe('toModelCandidate · book 候选不重复携带 chapterTitle（BEV-380）', () => {
  it('chapterTitle=全文（单章节短文档兜底值）：source 带上，locatorHint 不再重复设置', () => {
    const candidate = toModelCandidate(bookCandidate());
    expect(candidate.source).toBe('《短文一篇》· 全文');
    expect(candidate.locatorHint).toBeUndefined();
  });

  it('普通 chapterTitle：同样不重复设置 locatorHint', () => {
    const candidate = toModelCandidate(
      bookCandidate({ sourceFacts: { bookTitle: '活着', chapterTitle: '第一章' } }),
    );
    expect(candidate.source).toBe('《活着》· 第一章');
    expect(candidate.locatorHint).toBeUndefined();
  });

  it('无 chapterTitle：source 退回纯书名，仍无 locatorHint', () => {
    const candidate = toModelCandidate(bookCandidate({ sourceFacts: { bookTitle: '活着' } }));
    expect(candidate.source).toBe('《活着》');
    expect(candidate.locatorHint).toBeUndefined();
  });

  it('渲染成 tool_result 文本：不再出现「· 全文 · 全文:」重复标签', () => {
    const result: SearchToolResult = {
      toolUseId: 'tu-1',
      status: 'ok',
      candidates: [toModelCandidate(bookCandidate())],
      budgetRemaining: { searchCalls: 5, pageReads: 3 },
    };
    const text = renderSearchToolResult(result);
    expect(text).toContain('- src_1 [book] 《短文一篇》· 全文: 原文片段');
    expect(text).not.toContain('全文 · 全文');
  });

  it('web 候选的 locatorHint（heading）不受影响，仍正常渲染', () => {
    const candidate = toModelCandidate(webCandidate());
    expect(candidate.locatorHint).toBe('小节标题');
    expect(candidate.source).toBe('example.com · 标题');
  });
});

function webCandidate(overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: 'cand_2',
    actionId: 'a1',
    researchSessionId: 'rs-1',
    sourceType: 'web',
    citable: true,
    resultId: 'r2',
    snippet: '网页摘要',
    sourceFacts: { url: 'https://example.com/a', title: '标题', heading: '小节标题' },
    aliasOrdinal: 2,
    origin: 'search',
    ...overrides,
  };
}

describe('toModelCandidate · publishedAt 进模型可见候选（特斯拉方案 3）', () => {
  it('search_web 登记的 publishedAt 带进候选', () => {
    const candidate = toModelCandidate(webCandidate({
      sourceFacts: { url: 'https://example.com/a', title: '行情快讯', publishedAt: '2026-08-07' },
    }));
    expect(candidate.publishedAt).toBe('2026-08-07');
  });

  it('read_page 登记的 publishedAt 同一口径读出（含完整 ISO 时间戳截成日期）', () => {
    const candidate = toModelCandidate(webCandidate({
      origin: 'read_page',
      sourceFacts: {
        url: 'https://example.com/a',
        title: '行情快讯',
        paragraphIndex: 2,
        publishedAt: '2026-08-07T13:05:00Z',
      },
    }));
    expect(candidate.publishedAt).toBe('2026-08-07');
    expect(candidate.locatorHint).toBe('第3段');
  });

  it('publishedAt 缺省/空串 → 字段不设置，由渲染层落回 [日期未知]', () => {
    expect(toModelCandidate(webCandidate()).publishedAt).toBeUndefined();
    expect(toModelCandidate(webCandidate({
      sourceFacts: { url: 'https://example.com/a', publishedAt: '  ' },
    })).publishedAt).toBeUndefined();
  });

  it('不认识的日期格式原样保留，不静默丢掉', () => {
    const candidate = toModelCandidate(webCandidate({
      sourceFacts: { url: 'https://example.com/a', publishedAt: 'Aug 7, 2026' },
    }));
    expect(candidate.publishedAt).toBe('Aug 7, 2026');
  });

  it('book 候选不带 publishedAt（书没有发布日期语义）', () => {
    expect(toModelCandidate(bookCandidate()).publishedAt).toBeUndefined();
  });
});
