/**
 * FTS5 检索 + 存量补齐的库级集成测试
 * （移植自 lib.rs 的 backfill_chunk_fts_tests，并补上 search 侧覆盖）。
 */
import { describe, it, expect } from 'vitest';
import { backfillChunkFts, ftsTokenize, searchChunksFts } from '../index.js';
import {
  count,
  makeMigratedDb,
  seedBook,
  seedChapterChunk,
  seedParagraphChunk,
  type TestDb,
} from '../../testing/db.js';

async function setup(): Promise<TestDb> {
  const db = await makeMigratedDb();
  await seedBook(db, 'b1');
  await seedChapterChunk(db, 'c1', 'b1');
  return db;
}

describe('backfillChunkFts', () => {
  it('补齐缺失行且幂等', async () => {
    const db = await setup();
    await seedParagraphChunk(db, 'p1', 'b1', 'c1', '英伟达的CUDA生态很强');

    expect(await backfillChunkFts(db, 'b1')).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id = 'p1'")).toBe(1);

    expect(await backfillChunkFts(db, 'b1')).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id = 'p1'")).toBe(1);
    db.close();
  });

  it('context_text 存在时一并进 tokens', async () => {
    const db = await setup();
    await seedParagraphChunk(
      db,
      'p1',
      'b1',
      'c1',
      '这是正文',
      '本段出自《测试书》第一章，讨论英伟达CUDA生态'
    );

    await backfillChunkFts(db, 'b1');

    const rows = await db.select<Array<{ tokens: string }>>(
      "SELECT tokens FROM chunk_fts WHERE chunk_id = 'p1'"
    );
    expect(rows[0].tokens).toContain('cuda');
    // C4：书名前缀被剥掉，章题保留
    expect(rows[0].tokens).not.toContain('测试书');
    db.close();
  });
});

describe('searchChunksFts', () => {
  async function seeded(): Promise<TestDb> {
    const db = await setup();
    await seedParagraphChunk(db, 'p1', 'b1', 'c1', '英伟达的CUDA生态很强');
    await seedParagraphChunk(db, 'p2', 'b1', 'c1', '今天天气不错');
    await backfillChunkFts(db, 'b1');
    return db;
  }

  it('只命中含查询词的那条，score 越大越相关', async () => {
    const db = await seeded();
    const r = await searchChunksFts(db, { bookId: 'b1', query: 'CUDA', topK: 10 });
    expect(r.results.map(x => x.chunkId)).toEqual(['p1']);
    db.close();
  });

  it('空 query / topK<=0 返回空', async () => {
    const db = await seeded();
    expect((await searchChunksFts(db, { bookId: 'b1', query: '   ', topK: 5 })).results).toEqual([]);
    expect((await searchChunksFts(db, { bookId: 'b1', query: 'CUDA', topK: 0 })).results).toEqual(
      []
    );
    db.close();
  });

  it('查询词含 FTS5 保留字符时不炸（token 被双引号包裹）', async () => {
    const db = await seeded();
    const r = await searchChunksFts(db, { bookId: 'b1', query: 'CUDA - * 生态', topK: 10 });
    expect(r.results.map(x => x.chunkId)).toContain('p1');
    db.close();
  });

  it('限定 chapterChunkIds 时只在该章范围内检索', async () => {
    const db = await seeded();
    await seedChapterChunk(db, 'c2', 'b1', 'ch2.xhtml');
    await seedParagraphChunk(db, 'p3', 'b1', 'c2', 'CUDA 也出现在第二章');
    await backfillChunkFts(db, 'b1');

    const r = await searchChunksFts(db, {
      bookId: 'b1',
      query: 'CUDA',
      topK: 10,
      chapterChunkIds: ['c2'],
    });
    expect(r.results.map(x => x.chunkId)).toEqual(['p3']);
    db.close();
  });

  it('chapterChunkIds 为空数组时返回零命中，不退化成全书检索', async () => {
    // 同 searchSimilarChunks：可搜范围为空 → 零命中，不能当成"不限章节"。
    const db = await seeded();

    const r = await searchChunksFts(db, {
      bookId: 'b1',
      query: 'CUDA',
      topK: 10,
      chapterChunkIds: [],
    });
    expect(r.results).toEqual([]);
    db.close();
  });

  it('写入侧与查询侧共用同一份分词口径', async () => {
    const db = await seeded();
    const rows = await db.select<Array<{ tokens: string }>>(
      "SELECT tokens FROM chunk_fts WHERE chunk_id = 'p1'"
    );
    expect(rows[0].tokens).toBe(ftsTokenize('英伟达的CUDA生态很强'));
    db.close();
  });
});
