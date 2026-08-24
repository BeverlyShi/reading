/**
 * 向量存储 + 检索的库级集成测试（移植自 lib.rs 的 storage_tests，改用真实迁移建库）。
 */
import { describe, it, expect } from 'vitest';
import {
  blobToF32,
  searchSimilarChunks,
  writeChunkEmbeddingsBatch,
  UPSERT_CHUNK_EMBEDDING_SQL,
} from '../index.js';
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
  await seedParagraphChunk(db, 'p1', 'b1', 'c1');
  return db;
}

async function write(db: TestDb, chunkId: string, vec: number[], model = 'm', createdAt = 100) {
  await writeChunkEmbeddingsBatch(db, [
    { chunkId, bookId: 'b1', embedding: vec, dim: vec.length, model, createdAt },
  ]);
}

async function readVec(db: TestDb, chunkId: string): Promise<number[]> {
  const rows = await db.select<Array<{ embedding: Uint8Array; dim: number }>>(
    'SELECT embedding, dim FROM chunk_embeddings WHERE chunk_id = ?',
    [chunkId]
  );
  return Array.from(blobToF32(rows[0].embedding, rows[0].dim));
}

describe('writeChunkEmbeddingsBatch', () => {
  it('BLOB 经 SQLite 往返保值', async () => {
    const db = await setup();
    const v = [1.5, -2.25, 3.125, 0];
    await write(db, 'p1', v);
    expect(await readVec(db, 'p1')).toEqual(v);
    db.close();
  });

  it('同一 chunk 重复写是 upsert（不新增行，非向量字段也更新）', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 1, 1], 'm1', 100);
    await write(db, 'p1', [9, 8, 7], 'm2', 200);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM chunk_embeddings')).toBe(1);
    expect(await readVec(db, 'p1')).toEqual([9, 8, 7]);
    const rows = await db.select<Array<{ model: string }>>(
      "SELECT model FROM chunk_embeddings WHERE chunk_id='p1'"
    );
    expect(rows[0].model).toBe('m2');
    db.close();
  });

  it('维度与声明 dim 不符时整批拒绝', async () => {
    const db = await setup();
    await expect(
      writeChunkEmbeddingsBatch(db, [
        { chunkId: 'p1', bookId: 'b1', embedding: [1, 2], dim: 1024, model: 'm', createdAt: 0 },
      ])
    ).rejects.toThrow(/chunk p1/);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM chunk_embeddings')).toBe(0);
    db.close();
  });

  it('删书经 FK CASCADE 清掉向量', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 2, 3]);
    await db.execute("DELETE FROM books WHERE id = 'b1'");
    expect(await count(db, 'SELECT COUNT(*) AS n FROM chunk_embeddings')).toBe(0);
    db.close();
  });
});

describe('searchSimilarChunks', () => {
  it('按 cosine 降序取 top-k', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 0, 0]); // 与 query 同向 → 1.0
    await seedParagraphChunk(db, 'p2', 'b1', 'c1');
    await write(db, 'p2', [0, 1, 0]); // 正交 → 0.0
    await seedParagraphChunk(db, 'p3', 'b1', 'c1');
    await write(db, 'p3', [0.9, 0.1, 0]); // 高度相似

    const r = await searchSimilarChunks(db, {
      bookId: 'b1',
      queryEmbedding: [1, 0, 0],
      topK: 2,
    });

    expect(r.skipped).toBe(0);
    expect(r.results.map(x => x.chunkId)).toEqual(['p1', 'p3']);
    expect(r.results[0].score).toBeGreaterThanOrEqual(r.results[1].score);
    expect(Math.abs(r.results[0].score - 1)).toBeLessThan(1e-6);
    db.close();
  });

  it('跳过损坏 BLOB 并计数，其余照常返回', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 0, 0]);
    await seedParagraphChunk(db, 'pbad', 'b1', 'c1');
    // dim 声明 3（绕过维度检查），但 blob 长度非 4 倍数 → 解码失败
    await db.execute(UPSERT_CHUNK_EMBEDDING_SQL, [
      'pbad',
      'b1',
      new Uint8Array([1, 2, 3, 4, 5]),
      3,
      'm',
      100,
    ]);

    const r = await searchSimilarChunks(db, { bookId: 'b1', queryEmbedding: [1, 0, 0], topK: 10 });
    expect(r.skipped).toBe(1);
    expect(r.results.map(x => x.chunkId)).toEqual(['p1']);
    db.close();
  });

  it('query 维度与存储 dim 不符则跳过', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 0, 0]);
    const r = await searchSimilarChunks(db, { bookId: 'b1', queryEmbedding: [1, 0], topK: 10 });
    expect(r.skipped).toBe(1);
    expect(r.results).toEqual([]);
    db.close();
  });

  it('空书返回空', async () => {
    const db = await setup();
    const r = await searchSimilarChunks(db, { bookId: 'b1', queryEmbedding: [1, 0, 0], topK: 5 });
    expect(r).toEqual({ results: [], skipped: 0 });
    db.close();
  });

  it('topK 超过实际条数返回全部；topK<=0 返回空', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 0, 0]);
    expect(
      (await searchSimilarChunks(db, { bookId: 'b1', queryEmbedding: [1, 0, 0], topK: 100 })).results
    ).toHaveLength(1);
    expect(
      (await searchSimilarChunks(db, { bookId: 'b1', queryEmbedding: [1, 0, 0], topK: 0 })).results
    ).toHaveLength(0);
    db.close();
  });

  it('限定 chapterChunkIds 时只在该章范围内检索', async () => {
    const db = await setup();
    await write(db, 'p1', [1, 0, 0]);
    await seedChapterChunk(db, 'c2', 'b1', 'ch2.xhtml');
    await seedParagraphChunk(db, 'p2', 'b1', 'c2');
    await write(db, 'p2', [1, 0, 0]);

    const r = await searchSimilarChunks(db, {
      bookId: 'b1',
      queryEmbedding: [1, 0, 0],
      topK: 10,
      chapterChunkIds: ['c2'],
    });
    expect(r.results.map(x => x.chunkId)).toEqual(['p2']);
    db.close();
  });

  it('chapterChunkIds 为空数组时返回零命中，不退化成全书检索', async () => {
    // 「限定在这些章节里搜，而章节列表是空的」→ 可搜范围为空，命中必然为零。
    // 退化成不带过滤的全书检索会静默返回范围外的结果（比报错更危险）。
    const db = await setup();
    await write(db, 'p1', [1, 0, 0]);

    const r = await searchSimilarChunks(db, {
      bookId: 'b1',
      queryEmbedding: [1, 0, 0],
      topK: 10,
      chapterChunkIds: [],
    });
    expect(r.results).toEqual([]);
    db.close();
  });

  it('空 query 向量报错', async () => {
    const db = await setup();
    await expect(
      searchSimilarChunks(db, { bookId: 'b1', queryEmbedding: [], topK: 5 })
    ).rejects.toThrow(/为空/);
    db.close();
  });
});
