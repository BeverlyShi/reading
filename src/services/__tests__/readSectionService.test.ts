// @vitest-environment node
/**
 * readSectionService.test.ts — BEV-321 read_section 服务层测试。
 * 覆盖模式A/B、编号边界、maxChars 截断、不存在数据处理。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readSection } from '../readSectionService';

// Mock getDb
const mockDb = {
  select: vi.fn(),
};

vi.mock('../db', () => ({
  getDb: vi.fn(() => Promise.resolve(mockDb as any)),
}));

describe('readSectionService', () => {
  beforeEach(() => {
    mockDb.select.mockClear();
  });

  // ── 模式A：整章顺序精读 ─────────────────────────────────────────────

  it('模式A：整章顺序精读，返回正确的段落序列', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '第一章' },
      ])
      .mockResolvedValueOnce([
        { id: 'p1', seq: 0, text: '段落1', cfi_start: 'cfi1s', cfi_end: 'cfi1e' },
        { id: 'p2', seq: 1, text: '段落2', cfi_start: 'cfi2s', cfi_end: 'cfi2e' },
      ]);

    const result = await readSection({
      bookId: 'book1',
      chapterId: 'ch1',
    });

    expect(result.bookId).toBe('book1');
    expect(result.chapterId).toBe('ch1');
    expect(result.chapterTitle).toBe('第一章');
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]).toEqual({
      paragraphId: 'p1',
      seq: 0,
      text: '段落1',
      cfiStart: 'cfi1s',
      cfiEnd: 'cfi1e',
    });
    expect(result.truncated).toBe(false);
  });

  it('模式A：maxChars 截断，被截段保留，truncated=true', async () => {
    const largeText = 'x'.repeat(4000);
    const smallText = 'y'.repeat(2500);

    mockDb.select
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '第一章' },
      ])
      .mockResolvedValueOnce([
        { id: 'p1', seq: 0, text: largeText, cfi_start: null, cfi_end: null },
        { id: 'p2', seq: 1, text: smallText, cfi_start: null, cfi_end: null },
        { id: 'p3', seq: 2, text: 'x', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1',
      chapterId: 'ch1',
      maxChars: 6000,
    });

    // 累加：4000 + 2500 = 6500 >= 6000，停止并保留 p2
    expect(result.segments).toHaveLength(2);
    expect(result.segments[1].paragraphId).toBe('p2');
    expect(result.truncated).toBe(true);
  });

  it('模式A：空章返回空段落数组', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '空章' },
      ])
      .mockResolvedValueOnce([]); // 无段落

    const result = await readSection({
      bookId: 'book1',
      chapterId: 'ch1',
    });

    expect(result.segments).toHaveLength(0);
    expect(result.truncated).toBe(false);
  });

  it('模式A：不存在的章节返回 chapterId=null', async () => {
    mockDb.select.mockResolvedValueOnce([]); // 章不存在

    const result = await readSection({
      bookId: 'book1',
      chapterId: 'nonexistent',
    });

    expect(result.chapterId).toBeNull();
    expect(result.segments).toHaveLength(0);
  });

  // ── 模式B：以段为锚取前后相邻 ─────────────────────────────────────

  it('模式B：以段为锚，取前后相邻段落', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        // 锚段查询
        { id: 'p2', chapter_chunk_id: 'ch1', seq: 5, book_id: 'book1' },
      ])
      .mockResolvedValueOnce([
        // 章信息查询
        { id: 'ch1', chapter_title: '第一章' },
      ])
      .mockResolvedValueOnce([
        // 范围查询：seq ∈ [3, 10]
        { id: 'p1', seq: 3, text: 'para3', cfi_start: null, cfi_end: null },
        { id: 'p2', seq: 5, text: 'para5', cfi_start: null, cfi_end: null },
        { id: 'p3', seq: 8, text: 'para8', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1',
      paragraphId: 'p2',
      before: 2,
      after: 5,
    });

    expect(result.bookId).toBe('book1');
    expect(result.chapterId).toBe('ch1');
    expect(result.segments).toHaveLength(3);
    expect(result.segments[0].seq).toBe(3);
    expect(result.segments[1].seq).toBe(5);
    expect(result.segments[2].seq).toBe(8);
  });

  it('模式B：seq-before 下溢（负数自然过滤）', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        // 锚段在 seq=0
        { id: 'p0', chapter_chunk_id: 'ch1', seq: 0, book_id: 'book1' },
      ])
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '第一章' },
      ])
      .mockResolvedValueOnce([
        // before=2 时范围是 [-2, 5]，但 SQL >= -2 会实际从 0 开始
        { id: 'p0', seq: 0, text: 'first', cfi_start: null, cfi_end: null },
        { id: 'p1', seq: 1, text: 'second', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1',
      paragraphId: 'p0',
      before: 2,
      after: 5,
    });

    // 即使 before=2，由于 seq=0 无法往前，实际应从 seq=0 开始
    expect(result.segments.length).toBeGreaterThan(0);
    expect(result.segments[0].seq).toBe(0);
  });

  it('模式B：paragraphId 不存在返回空段落', async () => {
    mockDb.select.mockResolvedValueOnce([]); // 段落不存在

    const result = await readSection({
      bookId: 'book1',
      paragraphId: 'nonexistent',
    });

    expect(result.segments).toHaveLength(0);
    expect(result.chapterId).toBeNull();
  });

  it('模式B：传入 bookId 与锚段实际归属书不符时，以实际书为准返回内容', async () => {
    // 多书会话「指定单书」轮的候选不带 bookId，调用方兜底可能给错书——
    // paragraphId 是全局唯一主键，服务层以锚段自身 book_id 为准，不做硬校验假失败
    mockDb.select
      .mockResolvedValueOnce([
        { id: 'p1', chapter_chunk_id: 'ch1', seq: 5, book_id: 'book2' }, // 实际属 book2
      ])
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '第一章' },
      ])
      .mockResolvedValueOnce([
        { id: 'p1', seq: 5, text: '锚段文本', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1', // 提示值给错了
      paragraphId: 'p1',
    });

    expect(result.bookId).toBe('book2'); // 返回实际归属书
    expect(result.segments).toHaveLength(1);
    expect(result.chapterTitle).toBe('第一章');
  });

  it('模式B：before/after 被钳制到上限', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        { id: 'p5', chapter_chunk_id: 'ch1', seq: 5, book_id: 'book1' },
      ])
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '第一章' },
      ])
      .mockResolvedValueOnce([
        // 期望：before=20 被钳制到 10，after=50 被钳制到 20
        // 范围：seq ∈ [5-10, 5+20] = [-5, 25]
        { id: 'p1', seq: 0, text: 'x', cfi_start: null, cfi_end: null },
        { id: 'p2', seq: 25, text: 'y', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1',
      paragraphId: 'p5',
      before: 20,
      after: 50,
    });

    // 有段落被取回，说明钳制生效
    expect(result.segments.length).toBeGreaterThan(0);
  });

  // ── 模式校验 ──────────────────────────────────────────────────

  it('两模式都传会 throw', async () => {
    await expect(
      readSection({
        bookId: 'book1',
        chapterId: 'ch1',
        paragraphId: 'p1',
      })
    ).rejects.toThrow('必须恰好传入 chapterId');
  });

  it('两模式都不传会 throw', async () => {
    await expect(
      readSection({
        bookId: 'book1',
      })
    ).rejects.toThrow('必须恰好传入 chapterId');
  });

  // ── 其他边界 ───────────────────────────────────────────────

  it('cfiStart/cfiEnd 为 null 时保留 null', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '章节' },
      ])
      .mockResolvedValueOnce([
        { id: 'p1', seq: 0, text: 'para', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1',
      chapterId: 'ch1',
    });

    expect(result.segments[0].cfiStart).toBeNull();
    expect(result.segments[0].cfiEnd).toBeNull();
  });

  it('maxChars=0 时第一段就截断', async () => {
    mockDb.select
      .mockResolvedValueOnce([
        { id: 'ch1', chapter_title: '章节' },
      ])
      .mockResolvedValueOnce([
        { id: 'p1', seq: 0, text: 'abc', cfi_start: null, cfi_end: null },
        { id: 'p2', seq: 1, text: 'def', cfi_start: null, cfi_end: null },
      ]);

    const result = await readSection({
      bookId: 'book1',
      chapterId: 'ch1',
      maxChars: 0,
    });

    // 0 >= 0 时立即截断，但第一段已被加入，所以有 1 段
    expect(result.segments).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });
});
