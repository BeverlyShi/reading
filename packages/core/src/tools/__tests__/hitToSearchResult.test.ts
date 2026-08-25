/**
 * hitToSearchResult：检索命中 → 检索结果共有字段的唯一映射。
 *
 * 覆盖：chapterTitle 两种落点（core 在 chunk 上 / app 在 hit 上）与优先级、
 * 无章节标题时不设置该键（不是设为 undefined）、citable ↔ cfiStart、
 * chunkId 必须原样带出（漏掉它 read_source_context 就断）、书名缺失回退 bookId。
 */

import { describe, it, expect } from 'vitest';

import { hitToSearchResult, type SearchHitLike } from '../hitToSearchResult.js';

const titles = new Map([['b1', '活着']]);

const hit = (over: Partial<SearchHitLike['chunk']> = {}, hitLevel: Partial<SearchHitLike> = {}): SearchHitLike => ({
  chunk: { id: 'c1', bookId: 'b1', text: '正文', cfiStart: 'epubcfi(/6/4!/4/2)', ...over },
  ...hitLevel,
});

describe('hitToSearchResult', () => {
  it('chapterTitle 长在 chunk 上（core RetrievalHit 形状）也能带出', () => {
    const result = hitToSearchResult(hit({ chapterTitle: '第三章' }), titles);

    expect(result.book.chapterTitle).toBe('第三章');
  });

  it('chapterTitle 长在 hit 上（app SemanticSearchHit 形状）也能带出，且优先于 chunk 级', () => {
    expect(hitToSearchResult(hit({}, { chapterTitle: '序' }), titles).book.chapterTitle).toBe('序');
    expect(
      hitToSearchResult(hit({ chapterTitle: '第三章' }, { chapterTitle: '序' }), titles).book.chapterTitle,
    ).toBe('序');
  });

  it('两处都没有章节标题时 book 上不出现这个键（形状承诺是不设置，不是设为 undefined）', () => {
    const result = hitToSearchResult(hit(), titles);

    expect('chapterTitle' in result.book).toBe(false);
  });

  it('citable 只看 cfiStart：有则可引用，null 则只能供判断', () => {
    expect(hitToSearchResult(hit(), titles).citable).toBe(true);
    expect(hitToSearchResult(hit({ cfiStart: null }), titles).citable).toBe(false);
    expect(hitToSearchResult(hit({ cfiStart: undefined }), titles).citable).toBe(false);
  });

  it('chunkId 恒等于 chunk.id，snippet 是整段原文，bookRef 按约定拼', () => {
    const result = hitToSearchResult(hit({ id: 'c9', text: '一段正文' }), titles);

    expect(result.book.chunkId).toBe('c9');
    expect(result.snippet).toBe('一段正文');
    expect(result.book.bookRef).toBe('book:b1');
  });

  it('bookTitles 里没有这本书时用 bookId 兜底（宁可显示 id，也不空着书名）', () => {
    const result = hitToSearchResult(hit({ bookId: 'b2' }), titles);

    expect(result.book.bookTitle).toBe('b2');
  });
});
