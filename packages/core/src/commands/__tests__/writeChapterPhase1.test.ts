/**
 * writeChapterPhase1 / updateChunkContextsBatch 的库级 round-trip
 * （updateChunkContexts 部分移植自 lib.rs 的 chunk_context_tests）。
 */
import { describe, it, expect } from 'vitest';
import { updateChunkContextsBatch, writeChapterPhase1 } from '../index.js';
import { ftsTokenize } from '../../fts/index.js';
import { count, makeMigratedDb, seedBook, type TestDb } from '../../testing/db.js';

const chapter = {
  id: 'c1',
  bookId: 'b1',
  chapterHref: 'ch1.xhtml',
  chapterTitle: '第一章',
  charCount: 10,
  summaryOrder: 0,
};

function paragraph(id: string, text: string, seq: number) {
  return { id, bookId: 'b1', chapterChunkId: 'c1', text, charCount: text.length, seq };
}

function sentence(id: string, ordinal: number) {
  return {
    id,
    bookId: 'b1',
    chapterHref: 'ch1.xhtml',
    chunkId: 'p1',
    seqInChunk: ordinal,
    ordinal,
    text: `句子${ordinal}`,
    cfiRange: `cfi/${ordinal}`,
    createdAt: 0,
  };
}

async function setup(): Promise<TestDb> {
  const db = await makeMigratedDb();
  await seedBook(db, 'b1');
  return db;
}

describe('writeChapterPhase1', () => {
  it('一次写入章/段/句三层并落 FTS 分词、触碰 mm_book_status', async () => {
    const db = await setup();
    await writeChapterPhase1(
      db,
      chapter,
      [paragraph('p1', '英伟达的CUDA生态很强', 0)],
      [sentence('s1', 0)]
    );

    expect(await count(db, "SELECT COUNT(*) AS n FROM chapter_chunks WHERE id='c1'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM paragraph_chunks WHERE id='p1'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM sentences WHERE id='s1'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM mm_book_status WHERE book_id='b1'")).toBe(1);

    const fts = await db.select<Array<{ tokens: string }>>(
      "SELECT tokens FROM chunk_fts WHERE chunk_id='p1'"
    );
    expect(fts[0].tokens).toBe(ftsTokenize('英伟达的CUDA生态很强'));
    db.close();
  });

  it('重跑同一章是幂等的（先删旧数据，不留重复行）', async () => {
    const db = await setup();
    await writeChapterPhase1(db, chapter, [paragraph('p1', '旧正文', 0)], [sentence('s1', 0)]);
    await writeChapterPhase1(db, chapter, [paragraph('p2', '新正文', 0)], [sentence('s2', 0)]);

    expect(await count(db, "SELECT COUNT(*) AS n FROM paragraph_chunks WHERE book_id='b1'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM paragraph_chunks WHERE id='p2'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM sentences WHERE book_id='b1'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM chunk_fts WHERE book_id='b1'")).toBe(1);
    db.close();
  });

  it('中途失败整体回滚（外键不存在的 chapter_chunk_id）', async () => {
    const db = await setup();
    await expect(
      writeChapterPhase1(
        db,
        chapter,
        [{ ...paragraph('p1', '正文', 0), chapterChunkId: '不存在的章' }],
        []
      )
    ).rejects.toThrow();
    expect(await count(db, "SELECT COUNT(*) AS n FROM chapter_chunks WHERE id='c1'")).toBe(0);
    db.close();
  });
});

describe('updateChunkContextsBatch', () => {
  async function seeded(): Promise<TestDb> {
    const db = await setup();
    await writeChapterPhase1(db, chapter, [paragraph('p1', '英伟达的CUDA生态很强', 0)], []);
    return db;
  }

  const context = '本段出自《测试书》第一章，讨论英伟达在人工智能领域的布局';

  it('写 context_text 并刷新 chunk_fts.tokens', async () => {
    const db = await seeded();
    await updateChunkContextsBatch(db, [
      { chunkId: 'p1', bookId: 'b1', contextText: context },
    ]);

    const rows = await db.select<Array<{ context_text: string }>>(
      "SELECT context_text FROM paragraph_chunks WHERE id='p1'"
    );
    expect(rows[0].context_text).toBe(context);

    const fts = await db.select<Array<{ tokens: string }>>(
      "SELECT tokens FROM chunk_fts WHERE chunk_id='p1'"
    );
    expect(fts[0].tokens).toContain('人工智能');
    expect(fts[0].tokens).toContain('cuda');
    db.close();
  });

  it('chunk_fts 里本无行时走 INSERT 兜底（老库从未跑过 backfill）', async () => {
    const db = await seeded();
    await db.execute("DELETE FROM chunk_fts WHERE chunk_id='p1'");
    expect(await count(db, "SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id='p1'")).toBe(0);

    await updateChunkContextsBatch(db, [
      { chunkId: 'p1', bookId: 'b1', contextText: context },
    ]);

    const fts = await db.select<Array<{ tokens: string; book_id: string }>>(
      "SELECT tokens, book_id FROM chunk_fts WHERE chunk_id='p1'"
    );
    expect(fts).toHaveLength(1);
    expect(fts[0].book_id).toBe('b1');
    expect(fts[0].tokens).toContain('人工智能');
    expect(fts[0].tokens).toContain('cuda');
    db.close();
  });
});
