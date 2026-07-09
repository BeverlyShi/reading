/**
 * aiChatTools.test.ts — routeSearch 与 fetchChunksById 单元测试（BEV-321）
 * 覆盖：book_ids 路由逻辑 + chapter_chunks LEFT JOIN 数据补充
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeSearch } from '../aiChatTools';
import { fetchChunksById } from '../semanticSearchService';
import { getDb } from '../db';
import type { BookContext, ResearchScope } from '../aiChatService';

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
    it('6. fetchChunksById 带回 chapterTitle（LEFT JOIN chapter_chunks）', async () => {
      // Mock select 返回包含 chapter_title 的数据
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
        },
      ]);

      const { chunks, chapterTitles } = await fetchChunksById(['p1', 'p2', 'p3']);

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
      });

      // 验证 chapterTitle 被正确提取
      expect(chapterTitles.get('p1')).toBe('第一章 简介');
      expect(chapterTitles.get('p2')).toBe('第二章 进阶');
      expect(chapterTitles.get('p3')).toBeUndefined(); // null 不存入

      // 验证 SQL 调用了正确的 SELECT
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('LEFT JOIN chapter_chunks'),
        ['p1', 'p2', 'p3'],
      );
    });
  });
});
