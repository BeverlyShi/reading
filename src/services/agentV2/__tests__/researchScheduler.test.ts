/**
 * researchScheduler.test.ts — 检索批次执行与工具适配（BEV-363 P3）
 *
 * 全部走内存桩，不打网络、不碰真实向量库。
 */
import { describe, it, expect, vi } from 'vitest';
import { executeSearchBatch } from '../research/scheduler';
import { searchBooks } from '../research/tools/searchBooks';
import { searchWeb } from '../research/tools/searchWeb';
import { bookResultRef, webResultRef } from '../research/tools/resultRef';
import { bookRef, chapterRef, type NormalizedSearchResult, type SearchAction } from '../protocol';
import type { SemanticSearchHit } from '../../semanticSearchService';

function action(over: Partial<SearchAction> = {}): SearchAction {
  return { actionId: 'a1', questionId: 'q1', source: 'book', query: '规模效应', ...over };
}

function hit(over: Record<string, unknown> = {}): SemanticSearchHit {
  return {
    chunk: {
      id: 'c1', bookId: 'b1', chapterChunkId: 'cc1', text: '整段原文'.repeat(60),
      charCount: 300, cfiStart: 'epubcfi(/6/4!/4/2)', cfiEnd: 'epubcfi(/6/4!/4/6)', seq: 3,
    },
    score: 0.8,
    chapterTitle: '第三章',
    ...over,
  } as SemanticSearchHit;
}

describe('executeSearchBatch', () => {
  it('并发受限但保序，返回顺序与入参一致', async () => {
    const actions = ['a1', 'a2', 'a3', 'a4'].map(id => action({ actionId: id }));
    let inFlight = 0;
    let peak = 0;
    const run = vi.fn(async (a: SearchAction) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight -= 1;
      return [{ resultRef: `res:${a.actionId}` } as NormalizedSearchResult];
    });
    const executions = await executeSearchBatch(actions, run, { concurrency: 2 });
    expect(executions.map(e => e.action.actionId)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(peak).toBeLessThanOrEqual(2);
    expect(executions.every(e => e.status === 'ok')).toBe(true);
  });

  it('零命中记 empty，有命中记 ok——有没有用是 Supervisor 的判断，执行层不下结论', async () => {
    const executions = await executeSearchBatch(
      [action({ actionId: 'a1' }), action({ actionId: 'a2' })],
      async a => (a.actionId === 'a1' ? [] : [{ resultRef: 'r' } as NormalizedSearchResult]),
    );
    expect(executions.map(e => e.status)).toEqual(['empty', 'ok']);
  });

  it('单条失败不杀整批，失败原因随尝试记录下来', async () => {
    const executions = await executeSearchBatch(
      [action({ actionId: 'a1' }), action({ actionId: 'a2' })],
      async a => {
        if (a.actionId === 'a1') throw new Error('向量库连不上');
        return [{ resultRef: 'r' } as NormalizedSearchResult];
      },
    );
    expect(executions[0]).toMatchObject({ status: 'failed', error: '向量库连不上' });
    expect(executions[1].status).toBe('ok');
  });

  it('单条超时按失败收口，并向该条检索发出取消信号', async () => {
    let aborted = false;
    const executions = await executeSearchBatch(
      [action()],
      (_a, signal) => new Promise(resolve => {
        signal.addEventListener('abort', () => { aborted = true; });
        setTimeout(() => resolve([]), 200);
      }),
      { timeoutMs: 20 },
    );
    expect(executions[0].status).toBe('failed');
    expect(executions[0].error).toContain('检索超时');
    expect(aborted).toBe(true);
  });

  it('空批次直接返回空数组', async () => {
    const run = vi.fn();
    expect(await executeSearchBatch([], run)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('searchBooks', () => {
  const bookTitles = new Map([['b1', '规模'], ['b2', '复杂']]);

  it('命中直接携带整段原文与 CFI，模型只看到截断的 snippet', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles },
      { searchSimilarChunks: async () => [hit()] },
    );
    expect(results[0].resultRef).toBe(bookResultRef('b1', 'c1'));
    expect(results[0].title).toBe('规模 · 第三章');
    expect(results[0].citable).toBe(true);
    expect(results[0].book?.text.length).toBeGreaterThan(results[0].snippet.length);
    expect(results[0].book?.cfiStart).toBe('epubcfi(/6/4!/4/2)');
  });

  it('缺 CFI 的 chunk 标为不可引用（拼不出合法 BookEvidence.locator）', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles },
      { searchSimilarChunks: async () => [hit({ chunk: { ...hit().chunk, cfiStart: null } })] },
    );
    expect(results[0].citable).toBe(false);
    expect(results[0].book?.cfiStart).toBeUndefined();
  });

  it('多本书走跨书检索，单本走单书检索', async () => {
    const single = vi.fn(async () => [hit()]);
    const across = vi.fn(async () => [hit()]);
    await searchBooks({ action: action(), searchableBookIds: ['b1'], bookTitles },
      { searchSimilarChunks: single, searchAcrossBooks: across });
    expect(single).toHaveBeenCalledTimes(1);
    expect(across).not.toHaveBeenCalled();

    await searchBooks({ action: action(), searchableBookIds: ['b1', 'b2'], bookTitles },
      { searchSimilarChunks: single, searchAcrossBooks: across });
    expect(across).toHaveBeenCalledWith(['b1', 'b2'], '规模效应', expect.any(Number), { rerank: true });
  });

  it('targetRefs 收窄检索范围，章节 ref 归到所属书', async () => {
    const single = vi.fn(async () => [hit()]);
    await searchBooks(
      { action: action({ targetRefs: [chapterRef('b1', 'ch3.xhtml')] }), searchableBookIds: ['b1', 'b2'], bookTitles },
      { searchSimilarChunks: single, searchAcrossBooks: vi.fn() },
    );
    expect(single).toHaveBeenCalledWith('b1', '规模效应', expect.any(Number), { rerank: true });
  });

  it('指定资源都不可检索时返回空，绝不悄悄退回全集', async () => {
    const single = vi.fn();
    const across = vi.fn();
    const results = await searchBooks(
      { action: action({ targetRefs: [bookRef('b9')] }), searchableBookIds: ['b1'], bookTitles },
      { searchSimilarChunks: single, searchAcrossBooks: across },
    );
    expect(results).toEqual([]);
    expect(single).not.toHaveBeenCalled();
    expect(across).not.toHaveBeenCalled();
  });

  it('同一 chunk 重复带回时按 resultRef 去重', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles },
      { searchSimilarChunks: async () => [hit(), hit()] },
    );
    expect(results).toHaveLength(1);
  });
});

describe('searchWeb', () => {
  const webHit = {
    title: '标题', url: 'https://example.com/a', snippet: '摘要',
    siteName: '示例站', publishedAt: '2026-01-01', provider: 'tavily' as const,
  };

  it('归一为可引用结果，并透出 unavailable 供上层判断这条腿是否断了', async () => {
    const outcome = await searchWeb(action({ source: 'web' }), {
      webSearch: async () => ({ results: [webHit], isWeakHit: false, unavailable: false }),
    });
    expect(outcome.results[0]).toMatchObject({
      resultRef: webResultRef('https://example.com/a'),
      citable: true,
      web: { url: 'https://example.com/a', publisher: '示例站', publishedAt: '2026-01-01' },
    });
    expect(outcome.unavailable).toBe(false);
  });

  it('freshness 只在给出时透传', async () => {
    const run = vi.fn(async () => ({ results: [], isWeakHit: true, unavailable: false }));
    await searchWeb(action({ source: 'web' }), { webSearch: run });
    expect(run).toHaveBeenCalledWith('规模效应', undefined);
    await searchWeb(action({ source: 'web', freshness: 'week' }), { webSearch: run });
    expect(run).toHaveBeenCalledWith('规模效应', { freshness: 'week' });
  });

  it('同一 url 去重', async () => {
    const outcome = await searchWeb(action({ source: 'web' }), {
      webSearch: async () => ({ results: [webHit, { ...webHit, title: '另一个标题' }], isWeakHit: false, unavailable: false }),
    });
    expect(outcome.results).toHaveLength(1);
  });
});
