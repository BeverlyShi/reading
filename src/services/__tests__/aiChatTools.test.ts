/**
 * aiChatTools.test.ts — routeSearch 与 fetchChunksById 单元测试（BEV-321）
 * 覆盖：book_ids 路由逻辑 + chapter_chunks LEFT JOIN 数据补充
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeSearch, filterLowRerank } from '../aiChatTools';
import { formatToolResult, formatCrossBookResult } from '../prompts/chat';
import { fetchChunksById } from '../semanticSearchService';
import { getDb } from '../db';
import type { BookContext, ResearchScope } from '../aiChatService';
import type { SemanticSearchHit } from '../semanticSearchService';

vi.mock('../db');

const mockSelect = vi.fn();
const mockDb = { select: mockSelect };

describe('routeSearch 与 fetchChunksById', () => {
  beforeEach(() => {
    mockSelect.mockReset();
    (getDb as any).mockResolvedValue(mockDb);
  });

  // ── routeSearch 单元测试 ──

  describe('routeSearch', () => {
    it('1. 无 scope（单书）：忽略 book_ids，恒返锚点书，带 redirectNote', () => {
      const ctx: BookContext = {
        bookId: 'book-A',
        title: '书A',
        author: '作者A',
        currentChapter: '第1章',
      };
      const result = routeSearch(ctx, ['unknown-id']);
      expect(result).toEqual({
        crossBook: false,
        targetBookIds: ['book-A'],
        redirectNote: expect.stringContaining('单独内容'),
      });
    });

    it('2a. 有 scope + book_ids 全有效（单 id）：crossBook=false，不带 redirectNote', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: null,
      };
      const ctx: BookContext = {
        bookId: 'book-A',
        title: '书A',
        author: '作者A',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, ['book-B']);
      expect(result).toEqual({
        crossBook: false,
        targetBookIds: ['book-B'],
        redirectNote: undefined,
      });
    });

    it('2b. 有 scope + book_ids 全有效（多 id）：crossBook=true', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: null,
      };
      const ctx: BookContext = {
        bookId: 'book-A',
        title: '书A',
        author: '作者A',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, ['book-A', 'book-B']);
      expect(result).toEqual({
        crossBook: true,
        targetBookIds: ['book-A', 'book-B'],
        redirectNote: undefined,
      });
    });

    it('3. 有 scope + book_ids 部分无效：有效子集 + redirectNote 列出无效 id', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: null,
      };
      const ctx: BookContext = {
        bookId: 'book-A',
        title: '书A',
        author: '作者A',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, ['book-A', 'unknown-id']);
      expect(result.targetBookIds).toEqual(['book-A']);
      expect(result.redirectNote).toContain('unknown-id');
      expect(result.redirectNote).toContain('不在本主题范围');
    });

    it('4a. 有 scope + book_ids 全无效 + 有 focusBookId：落锚点书 + redirectNote', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: 'book-B',
      };
      const ctx: BookContext = {
        bookId: 'book-B',
        title: '书B',
        author: '作者B',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, ['unknown-id']);
      expect(result).toEqual({
        crossBook: false,
        targetBookIds: ['book-B'],
        redirectNote: expect.stringContaining('unknown-id'),
      });
      expect(result.redirectNote).toContain('已改用当前锚定');
    });

    it('4b. 有 scope + book_ids 全无效 + 无 focusBookId：跨全主题 + redirectNote', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: null,
      };
      const ctx: BookContext = {
        bookId: 'book-A',
        title: '书A',
        author: '作者A',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, ['unknown-id']);
      expect(result).toEqual({
        crossBook: true,
        targetBookIds: ['book-A', 'book-B'],
        redirectNote: expect.stringContaining('unknown-id'),
      });
      expect(result.redirectNote).toContain('已改为跨全部');
    });

    it('5a. 有 scope 未传 book_ids + focusBookId 有：锚点书单书检索', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: 'book-B',
      };
      const ctx: BookContext = {
        bookId: 'book-B',
        title: '书B',
        author: '作者B',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, undefined);
      expect(result).toEqual({
        crossBook: false,
        targetBookIds: ['book-B'],
        redirectNote: undefined,
      });
    });

    it('5b. 有 scope 未传 book_ids + focusBookId 无：跨全主题检索', () => {
      const scope: ResearchScope = {
        topicName: '主题X',
        projectId: 'proj-x',
        books: [
          { id: 'book-A', title: '书A', author: '作者A' },
          { id: 'book-B', title: '书B', author: '作者B' },
        ],
        focusBookId: null,
      };
      const ctx: BookContext = {
        bookId: 'book-A',
        title: '书A',
        author: '作者A',
        currentChapter: '第1章',
        scope,
      };
      const result = routeSearch(ctx, undefined);
      expect(result).toEqual({
        crossBook: true,
        targetBookIds: ['book-A', 'book-B'],
        redirectNote: undefined,
      });
    });
  });

  // ── fetchChunksById 单元测试 ──

  describe('fetchChunksById', () => {
    it('6. fetchChunksById 带回 chapterTitle 和 bookLang（LEFT JOIN chapter_chunks + books）', async () => {
      // Mock select 返回包含 chapter_title 和 language 的数据
      mockSelect.mockResolvedValueOnce([
        {
          id: 'p1',
          book_id: 'book-A',
          chapter_chunk_id: 'cc1',
          text: '段落文本1',
          char_count: 10,
          cfi_start: 'cfi1',
          cfi_end: null,
          seq: 0,
          chapter_title: '第一章 简介',
          language: 'zh',
        },
        {
          id: 'p2',
          book_id: 'book-A',
          chapter_chunk_id: 'cc2',
          text: '段落文本2',
          char_count: 15,
          cfi_start: 'cfi2',
          cfi_end: null,
          seq: 1,
          chapter_title: '第二章 进阶',
          language: 'zh',
        },
        {
          id: 'p3',
          book_id: 'book-A',
          chapter_chunk_id: 'cc3',
          text: '段落文本3',
          char_count: 20,
          cfi_start: 'cfi3',
          cfi_end: null,
          seq: 2,
          chapter_title: null, // 测试 null 处理
          language: 'zh',
        },
      ]);

      const { chunks, chapterTitles, bookLangs } = await fetchChunksById(['p1', 'p2', 'p3']);

      // 验证返回的是 Map
      expect(chunks).toBeInstanceOf(Map);
      expect(chunks.size).toBe(3);

      // 验证 chunk 数据
      const p1 = chunks.get('p1');
      expect(p1).toEqual({
        id: 'p1',
        bookId: 'book-A',
        chapterChunkId: 'cc1',
        text: '段落文本1',
        charCount: 10,
        cfiStart: 'cfi1',
        cfiEnd: null,
        seq: 0,
        contextText: null,
      });

      // 验证 chapterTitle 被正确提取
      expect(chapterTitles.get('p1')).toBe('第一章 简介');
      expect(chapterTitles.get('p2')).toBe('第二章 进阶');
      expect(chapterTitles.get('p3')).toBeUndefined(); // null 不存入

      // 验证 bookLangs 被正确提取
      expect(bookLangs.get('p1')).toBe('zh');
      expect(bookLangs.get('p2')).toBe('zh');
      expect(bookLangs.get('p3')).toBe('zh');

      // 验证 SQL 调用了正确的 SELECT（包含两个 JOIN）
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('LEFT JOIN chapter_chunks'),
        ['p1', 'p2', 'p3'],
      );
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('LEFT JOIN books'),
        ['p1', 'p2', 'p3'],
      );
    });
  });

  // ── filterLowRerank 单元测试（BEV-328） ──

  describe('filterLowRerank', () => {
    const mockHit = (rerankScore?: number, id: string = 'chunk1'): SemanticSearchHit => ({
      chunk: {
        id,
        bookId: 'book-A',
        chapterChunkId: 'ch1',
        text: '测试段落',
        charCount: 10,
        cfiStart: 'cfi1',
        cfiEnd: 'cfi2',
        seq: 0,
        contextText: null,
      },
      score: 0.8,
      ...(rerankScore !== undefined ? { rerankScore } : {}),
    });

    it('无 rerankScore（降级轮）：返回完整列表，removedCount=0', () => {
      const hits = [mockHit(undefined, 'c1'), mockHit(undefined, 'c2')];
      const result = filterLowRerank(hits, 0.15);
      expect(result.filtered.length).toBe(2);
      expect(result.removedCount).toBe(0);
    });

    it('混合分数：过滤低于 tLow 的段落', () => {
      const hits = [
        mockHit(0.25, 'c1'), // >= 0.15，保留
        mockHit(0.10, 'c2'), // < 0.15，过滤
        mockHit(0.20, 'c3'), // >= 0.15，保留
        mockHit(0.05, 'c4'), // < 0.15，过滤
      ];
      const result = filterLowRerank(hits, 0.15);
      expect(result.filtered.length).toBe(2);
      expect(result.filtered.map(h => h.chunk.id)).toEqual(['c1', 'c3']);
      expect(result.removedCount).toBe(2);
    });

    it('全部低分：返回空列表', () => {
      const hits = [
        mockHit(0.10, 'c1'),
        mockHit(0.08, 'c2'),
        mockHit(0.12, 'c3'),
      ];
      const result = filterLowRerank(hits, 0.15);
      expect(result.filtered.length).toBe(0);
      expect(result.removedCount).toBe(3);
    });

    it('全部高分：返回完整列表', () => {
      const hits = [
        mockHit(0.25, 'c1'),
        mockHit(0.30, 'c2'),
        mockHit(0.20, 'c3'),
      ];
      const result = filterLowRerank(hits, 0.15);
      expect(result.filtered.length).toBe(3);
      expect(result.removedCount).toBe(0);
    });

    it('边界：恰好等于 tLow 的分数保留', () => {
      const hits = [
        mockHit(0.15, 'c1'), // 恰好等于 tLow
        mockHit(0.149, 'c2'), // 略低于 tLow
      ];
      const result = filterLowRerank(hits, 0.15);
      expect(result.filtered.length).toBe(1);
      expect(result.filtered[0].chunk.id).toBe('c1');
      expect(result.removedCount).toBe(1);
    });
  });

  // ── BEV-328 集成回归测试：全低分过滤走零命中口径 ──

  describe('BEV-328 低分过滤集成回归', () => {
    it('全低分过滤后的 resultText 不含「请直接引用」字样', () => {
      // 全低分过滤的结果是空数组，传给 formatToolResult 应返回零命中文案
      const emptyHits: SemanticSearchHit[] = [];
      const resultText = formatToolResult(emptyHits, '《测试书》');

      // 验证零命中文案包含"禁止使用 [段落 N]"，不应包含"请直接引用"
      expect(resultText).toContain('禁止使用 [段落 N]');
      expect(resultText).not.toContain('请直接引用');
    });

    it('跨书全低分过滤后的 resultText 不含「请直接引用」字样', () => {
      const emptyHits: SemanticSearchHit[] = [];
      const resultText = formatCrossBookResult(emptyHits, () => '《书》');

      expect(resultText).toContain('禁止使用 [段落 N]');
      expect(resultText).not.toContain('请直接引用');
    });
  });
});
