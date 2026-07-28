/**
 * aiChatReadSection.test.ts — BEV-321 执行层测试。
 * 覆盖：参数解析、编号复用、新编号分配、状态更新。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { executeReadSection } from '../aiChatReadSection';
import type { ToolRunState } from '../aiChatTools';
import type { BookContext } from '../aiChatService';

// Mock readSection
vi.mock('../readSectionService', () => ({
  readSection: vi.fn(),
}));

import { readSection } from '../readSectionService';


/** 构造完整 LedgerState（测试只关心 evidence，其余字段给默认值） */
function makeTestLedger(evidence: any[]): any {
  return { questions: [], evidence, conflicts: [], nextEvidenceId: evidence.length + 1, rejectedCount: 0 };
}

describe('aiChatReadSection', () => {
  let mockState: ToolRunState;
  let mockCtx: BookContext;

  beforeEach(() => {
    vi.clearAllMocks();
    mockState = {
      sources: [
        {
          index: 1,
          chunkId: 'chunk1',
          text: '第一段',
          cfiStart: 'cfi1s',
          cfiEnd: 'cfi1e',
          bookTitle: '测试书',
        },
      ],
      seenChunkIds: new Set(),
      withCitation: false,
      summarizeResult: null,
      consecutiveWeakRounds: 0,
      didSearch: false,
    };
    mockCtx = {
      bookId: 'book1',
      title: '测试书',
      author: '作者',
      currentChapter: '第一章',
    };
  });

  it('参数解析：正常参数', async () => {
    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'chunk1', seq: 0, text: '段1', cfiStart: 'c1s', cfiEnd: 'c1e' },
        { paragraphId: 'p2', seq: 1, text: '段2', cfiStart: 'c2s', cfiEnd: 'c2e' },
      ],
      truncated: false,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    const result = await executeReadSection(
      JSON.stringify({ paragraph: 1, before: 2, after: 3 }),
      mockCtx,
      mockState
    );

    expect(readSection).toHaveBeenCalledWith({
      bookId: 'book1',
      paragraphId: 'chunk1',
      before: 2,
      after: 3,
      maxChars: 6000,
    });
    expect(result).toContain('【连续原文');
    expect(result).toContain('[段落 1]'); // 复用旧编号
    expect(result).toContain('[段落 2]'); // 新编号
  });

  it('BEV-324 S6-②：缺少 paragraph 和 evidence 都返回错误', async () => {
    const result = await executeReadSection(
      JSON.stringify({ before: 2 }),
      mockCtx,
      mockState
    );

    expect(result).toContain('至少传入 paragraph 或 evidence 之一');
  });

  it('参数解析失败返回错误', async () => {
    const result = await executeReadSection(
      'invalid json {',
      mockCtx,
      mockState
    );

    expect(result).toContain('参数解析失败');
  });

  it('段落不存在于 sources 返回错误', async () => {
    const result = await executeReadSection(
      JSON.stringify({ paragraph: 999 }),
      mockCtx,
      mockState
    );

    expect(result).toContain('段落 999 不存在');
  });

  it('编号复用：已在 sources 里的段落沿用旧编号', async () => {
    mockState.sources = [
      { index: 1, chunkId: 'p1', text: '段1', cfiStart: '', cfiEnd: '' },
      { index: 2, chunkId: 'p2', text: '段2', cfiStart: '', cfiEnd: '' },
    ];

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'p1', seq: 0, text: '段1', cfiStart: 'c1s', cfiEnd: 'c1e' },
        { paragraphId: 'p2', seq: 1, text: '段2', cfiStart: 'c2s', cfiEnd: 'c2e' },
      ],
      truncated: false,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    const result = await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    // 两个段落都已在 sources 里，应该都复用旧编号
    expect(result).toContain('[段落 1]');
    expect(result).toContain('[段落 2]');
    // sources 长度不变（都是复用）
    expect(mockState.sources.length).toBe(2);
  });

  it('新编号分配：未在 sources 里的段落递增分配', async () => {
    mockState.sources = [{ index: 1, chunkId: 'p1', text: '段1', cfiStart: '', cfiEnd: '' }];

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'p1', seq: 0, text: '段1', cfiStart: 'c1s', cfiEnd: 'c1e' },
        { paragraphId: 'p2', seq: 1, text: '段2新', cfiStart: 'c2s', cfiEnd: 'c2e' },
        { paragraphId: 'p3', seq: 2, text: '段3新', cfiStart: 'c3s', cfiEnd: 'c3e' },
      ],
      truncated: false,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    const result = await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    // p1 复用编号 1，p2 和 p3 分配新编号
    expect(result).toContain('[段落 1]'); // 旧
    expect(result).toContain('[段落 2]'); // 新（p2）
    expect(result).toContain('[段落 3]'); // 新（p3）

    // sources 应增加 2 条（p2 和 p3）
    expect(mockState.sources.length).toBe(3);
    expect(mockState.sources[1].index).toBe(2);
    expect(mockState.sources[1].chunkId).toBe('p2');
    expect(mockState.sources[2].index).toBe(3);
    expect(mockState.sources[2].chunkId).toBe('p3');
  });

  it('状态更新：didSearch=true、新段落注册后 withCitation=true', async () => {
    mockState.sources = [];
    mockState.withCitation = false;
    mockState.didSearch = false;

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'pnew', seq: 0, text: '新段落', cfiStart: '', cfiEnd: '' },
      ],
      truncated: false,
    };

    // 需要在 sources 里有初始段落才能调用
    mockState.sources.push({
      index: 1,
      chunkId: 'anchor',
      text: '锚点',
      cfiStart: '',
      cfiEnd: '',
    });

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    expect(mockState.didSearch).toBe(true);
    expect(mockState.withCitation).toBe(true);
  });

  it('状态不变：consecutiveWeakRounds 保持不动', async () => {
    mockState.consecutiveWeakRounds = 5;

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'p1', seq: 0, text: '段', cfiStart: '', cfiEnd: '' },
      ],
      truncated: false,
    };

    mockState.sources.push({
      index: 1,
      chunkId: 'p1',
      text: '',
      cfiStart: '',
      cfiEnd: '',
    });

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    // 精读不影响弱命中计数
    expect(mockState.consecutiveWeakRounds).toBe(5);
  });

  it('truncated 标志显示在结果末尾', async () => {
    mockState.sources.push({
      index: 1,
      chunkId: 'p1',
      text: '',
      cfiStart: '',
      cfiEnd: '',
    });

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'p1', seq: 0, text: '段', cfiStart: '', cfiEnd: '' },
      ],
      truncated: true,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    const result = await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    expect(result).toContain('达到长度上限');
  });

  it('readSection 异常被 catch 并返回错误提示', async () => {
    mockState.sources.push({
      index: 1,
      chunkId: 'p1',
      text: '',
      cfiStart: '',
      cfiEnd: '',
    });

    (readSection as any).mockRejectedValueOnce(new Error('Database error'));

    const result = await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    expect(result).toContain('精读失败');
    expect(result).toContain('Database error');
  });

  it('多书模式下新段落带 bookId 和 bookTitle', async () => {
    mockCtx.scope = {
      topicName: '测试主题',
      projectId: 'proj-x',
      focusBookId: 'book1',
      books: [
        { id: 'book1', title: '书1', author: '作者1' },
        { id: 'book2', title: '书2', author: '作者2' },
      ],
    };

    mockState.sources.push({
      index: 1,
      chunkId: 'p1',
      text: '',
      cfiStart: '',
      cfiEnd: '',
      bookId: 'book1',
      bookTitle: '书1',
    });

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'pnew', seq: 0, text: '段', cfiStart: '', cfiEnd: '' },
      ],
      truncated: false,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    await executeReadSection(
      JSON.stringify({ paragraph: 1 }),
      mockCtx,
      mockState
    );

    // 新段落应该被注册，并带 bookId
    const newSegment = mockState.sources[1];
    expect(newSegment).toBeDefined();
    expect(newSegment.bookId).toBe('book1');
    expect(newSegment.bookTitle).toBe('书1');
  });

  // ── BEV-324 S6-② evidence 参数支持 ──────────────────────────────────────

  it('evidence 参数：E 编号命中账本条目', async () => {
    const mockLedger = makeTestLedger([
        {
          id: 3,
          quote: '证据三内容',
          sourceIndex: 1,
          chunkId: 'chunk1',
          bookId: 'book1',
          bookTitle: '测试书',
          chapterTitle: '第一章',
          cfiStart: 'c1s',
          cfiEnd: 'c1e',
          supports: ['Q1'],
        },
      ]);

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'chunk1', seq: 0, text: '周边段落1', cfiStart: 'c1s', cfiEnd: 'c1e' },
        { paragraphId: 'chunk1_next', seq: 1, text: '周边段落2', cfiStart: 'c2s', cfiEnd: 'c2e' },
      ],
      truncated: false,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    const result = await executeReadSection(
      JSON.stringify({ evidence: 3, before: 1, after: 1 }),
      mockCtx,
      mockState,
      mockLedger
    );

    // 应该以 E 编号为锚精读
    expect(readSection).toHaveBeenCalledWith({
      bookId: 'book1',
      paragraphId: 'chunk1',
      before: 1,
      after: 1,
      maxChars: 6000,
    });
    expect(result).toContain('【连续原文');
  });

  it('evidence 参数：E 编号不存在返回错误', async () => {
    const mockLedger = makeTestLedger([
        {
          id: 1,
          quote: '证据一',
          sourceIndex: 1,
          chunkId: 'chunk1',
          cfiStart: 'c1s',
          cfiEnd: 'c1e',
          supports: ['Q1'],
        },
      ]);

    const result = await executeReadSection(
      JSON.stringify({ evidence: 999 }),
      mockCtx,
      mockState,
      mockLedger
    );

    expect(result).toContain('E999 不存在于账本');
  });

  it('evidence 参数：账本为空返回错误', async () => {
    const mockLedger = makeTestLedger([]);

    const result = await executeReadSection(
      JSON.stringify({ evidence: 1 }),
      mockCtx,
      mockState,
      mockLedger
    );

    expect(result).toContain('不存在于账本');
  });

  it('evidence 优先于 paragraph：两个都传时用 evidence', async () => {
    const mockLedger = makeTestLedger([
        {
          id: 2,
          quote: '证据二',
          sourceIndex: 1,
          chunkId: 'evidence_chunk',
          bookId: 'book1',
          cfiStart: 'c1s',
          cfiEnd: 'c1e',
          supports: ['Q1'],
        },
      ]);

    const mockReadResult = {
      bookId: 'book1',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      segments: [
        { paragraphId: 'evidence_chunk', seq: 0, text: '从E锚点取段', cfiStart: 'c1s', cfiEnd: 'c1e' },
      ],
      truncated: false,
    };

    (readSection as any).mockResolvedValueOnce(mockReadResult);

    await executeReadSection(
      JSON.stringify({ evidence: 2, paragraph: 1 }),
      mockCtx,
      mockState,
      mockLedger
    );

    // 应该用 evidence 的 chunkId，而不是 paragraph 对应的
    expect(readSection).toHaveBeenCalledWith({
      bookId: 'book1',
      paragraphId: 'evidence_chunk',
      before: 2,
      after: 5,
      maxChars: 6000,
    });
  });
});
