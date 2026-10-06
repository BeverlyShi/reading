/**
 * 无头侧取数（core/node/deps.ts）：SQL 与前端 bookService 同口径——列、排序、null 处理
 * 三样对上，MCP 在 app 关着时给出的结果才与 app 内一致。
 */
import { describe, it, expect } from 'vitest';
import { parsePeriod } from '../../tools/checkFeeds.js';
import {
  countFeedUpdatesFromDb,
  findBookBySourceUrlFromDb,
  findChunkFromDb,
  getBookRawTextFromDb,
  listBooksFromDb,
  listChapterChunksFromDb,
  listFeedItemsFromDb,
  listIndexStatusFromDb,
  listTopicsFromDb,
} from '../deps.js';
import {
  makeMigratedDb,
  seedBook,
  seedChapterChunk,
  seedTopic,
  type TestDb,
} from '../../testing/db.js';

async function book(
  db: TestDb,
  id: string,
  patch: { title?: string; author?: string | null; format?: string; sourceUrl?: string | null; createdAt?: number; topicId?: string | null } = {},
): Promise<void> {
  await db.execute(
    'INSERT INTO books (id, file_path, title, author, format, source_url, created_at, topic_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      `/tmp/${id}`,
      patch.title ?? id,
      patch.author ?? '',
      patch.format ?? 'epub',
      patch.sourceUrl ?? null,
      patch.createdAt ?? 0,
      patch.topicId ?? null,
    ],
  );
}

describe('listBooksFromDb', () => {
  it('按导入时间倒序，author / source_url 为空时不带出该字段（books.author 是 NOT NULL，空值即空串）', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { title: '活着', author: '余华', createdAt: 100 });
    await book(db, 'b2', { title: '新书', createdAt: 200, sourceUrl: 'https://x.test/a' });

    const books = await listBooksFromDb(db);
    expect(books.map(b => b.id)).toEqual(['b2', 'b1']);
    expect(books[0]).toEqual({
      id: 'b2', title: '新书', format: 'epub', sourceUrl: 'https://x.test/a', createdAt: 200,
      topicId: null, transcriptReady: false,
    });
    expect(books[1].author).toBe('余华');
    db.close();
  });

  it('落了转写句的书 transcriptReady 为真（browse_library 的「转写中」看它）', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { format: 'transcript' });
    await book(db, 'b2', { format: 'transcript' });
    await db.execute(
      "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text) VALUES ('b1', 0, 0, 100, '第一句')",
    );

    const ready = Object.fromEntries(
      (await listBooksFromDb(db)).map(b => [b.id, b.transcriptReady]),
    );
    expect(ready).toEqual({ b1: true, b2: false });
    db.close();
  });
});

describe('getBookRawTextFromDb', () => {
  it('先读 content_raw；转写类没有 content_raw 时回落逐句转写', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { format: 'article' });
    await book(db, 'b2', { format: 'transcript' });
    await db.execute("INSERT INTO content_raw (book_id, raw_text) VALUES ('b1', '<p>正文</p>')");
    await db.execute(
      "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, clean_text) VALUES ('b2', 1, 0, 1, '原句二', '清洗句二')",
    );
    await db.execute(
      "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text) VALUES ('b2', 0, 0, 1, '原句一')",
    );

    expect(await getBookRawTextFromDb(db, 'b1')).toBe('<p>正文</p>');
    // 有 clean_text 用它，按 idx 升序拼
    expect(await getBookRawTextFromDb(db, 'b2')).toBe('原句一\n清洗句二');
    expect(await getBookRawTextFromDb(db, '不存在')).toBe('');
    db.close();
  });
});

describe('findBookBySourceUrlFromDb', () => {
  it('同 URL 多本时取最近导入的那本；没有则 null', async () => {
    const db = await makeMigratedDb();
    await book(db, 'old', { sourceUrl: 'https://x.test/a', createdAt: 1 });
    await book(db, 'new', { sourceUrl: 'https://x.test/a', createdAt: 2 });

    expect((await findBookBySourceUrlFromDb(db, 'https://x.test/a'))?.id).toBe('new');
    expect(await findBookBySourceUrlFromDb(db, 'https://x.test/b')).toBeNull();
    db.close();
  });
});

describe('listTopicsFromDb', () => {
  it('带出 summary 与 source（source 缺省算 ai），创建时间倒序', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1', '余华');
    await db.execute(
      "INSERT INTO topics (id, name, summary, source, created_at, updated_at) VALUES ('t2', '手动主题', '两句摘要', 'user', 1, 1)",
    );

    const topics = await listTopicsFromDb(db);
    expect(topics.map(t => t.id)).toEqual(['t2', 't1']);
    expect(topics[0]).toEqual({ id: 't2', name: '手动主题', summary: '两句摘要', source: 'user' });
    expect(topics[1].source).toBe('ai');
    expect(topics[1].summary).toBeUndefined();
    db.close();
  });
});

describe('listIndexStatusFromDb', () => {
  it('原样透出 embedding_status 与 phase1_done，不在取数层翻译', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await db.execute(
      "INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, embedding_status, created_at, updated_at) VALUES ('b1', 1, 0, 'done', 0, 0)",
    );

    expect(await listIndexStatusFromDb(db)).toEqual([
      { bookId: 'b1', embeddingStatus: 'done', chunked: true },
    ]);
    db.close();
  });
});

describe('findChunkFromDb / listChapterChunksFromDb', () => {
  it('按 id 取块（JOIN 出章节标题），同章按 seq 升序；查无返回 null', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await db.execute(
      "INSERT INTO chapter_chunks (id, book_id, chapter_href, chapter_title, created_at, updated_at) VALUES ('ch1', 'b1', 'c1.xhtml', '第三章', 0, 0)",
    );
    await seedChapterChunk(db, 'ch2', 'b1', 'c2.xhtml');
    const insert = async (id: string, chapter: string, seq: number) => {
      await db.execute(
        'INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, seq) VALUES (?, ?, ?, ?, ?)',
        [id, 'b1', chapter, `正文${id}`, seq],
      );
    };
    await insert('p2', 'ch1', 2);
    await insert('p1', 'ch1', 1);
    await insert('p3', 'ch2', 1);

    expect(await findChunkFromDb(db, 'p1')).toEqual({
      id: 'p1', bookId: 'b1', chapterChunkId: 'ch1', seq: 1, text: '正文p1', chapterTitle: '第三章',
    });
    expect(await findChunkFromDb(db, '不存在')).toBeNull();
    expect((await listChapterChunksFromDb(db, 'ch1')).map(c => c.id)).toEqual(['p1', 'p2']);
    // 没有章节标题的章不硬造一个
    expect((await listChapterChunksFromDb(db, 'ch2'))[0].chapterTitle).toBeUndefined();
    db.close();
  });
});

describe('countFeedUpdatesFromDb', () => {
  it('今天的条数与 period=today 的清单同一口径：发布时间优先，上下界都卡', async () => {
    const db = await makeMigratedDb();
    await db.execute("INSERT INTO feeds (id, title, url, created_at) VALUES ('f1', 'Latent Space', 'https://x.test/feed', 0)");
    const today = parsePeriod('today');
    const day = 24 * 60 * 60 * 1000;
    const item = async (id: string, publishedAt: number | null, fetchedAt: number, status = 'unseen') => {
      await db.execute(
        'INSERT INTO feed_items (id, feed_id, guid, title, published_at, fetched_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, 'f1', id, id, publishedAt, fetchedAt, status],
      );
    };
    // 首次拉进来的老文章：今天到达、一个月前发布，不算今天
    await item('old', today.since - 30 * day, today.since + 1000);
    // 今天发布的（看过的也算），与没有发布时间、今天到达的
    await item('fresh', today.since + 2000, today.since + 3000, 'seen');
    await item('undated', null, today.since + 4000);
    // 发布时间写在明天的：超出今天的上界
    await item('future', today.until + 1, today.since + 5000);

    const [counts] = await countFeedUpdatesFromDb(db, today.since, today.until);
    const listed = await listFeedItemsFromDb(db, { feedId: 'f1', since: today.since, until: today.until });
    expect(counts).toMatchObject({ feedId: 'f1', unseen: 3, today: 2 });
    expect(listed.map(row => row.id).sort()).toEqual(['fresh', 'undated']);
    expect(counts.today).toBe(listed.length);
    db.close();
  });
});
