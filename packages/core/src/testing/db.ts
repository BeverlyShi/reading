/**
 * testing/db.ts — core 自测用的内存库：node:sqlite + **真实 MIGRATIONS**。
 *
 * Rust 时代的集成测试各自手抄一份 schema 摘录，容易与真迁移漂移；这里改成直接跑
 * 全量迁移建库，命令的 SQL 面对的就是生产表结构。
 */
import { openNodeSqlite } from '../db/node.js';
import { migrate } from '../db/migrate.js';
import type { SqlExecutor } from '../db/types.js';

export type TestDb = SqlExecutor & { close(): void };

/** 建一个跑完全部迁移的内存库。 */
export async function makeMigratedDb(): Promise<TestDb> {
  const db = openNodeSqlite(':memory:');
  await migrate(db);
  return db;
}

/** `SELECT COUNT(*) AS n ...` 的取数糖。 */
export async function count(db: SqlExecutor, sql: string, params: unknown[] = []): Promise<number> {
  const rows = await db.select<Array<{ n: number }>>(sql, params);
  return Number(rows[0]?.n ?? 0);
}

// ── 种子数据：只填生产表结构要求的必填列，其余走默认值 ──────────────────────

export async function seedBook(db: SqlExecutor, id: string, topicId?: string | null): Promise<void> {
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES (?, ?, ?, 0, ?)',
    [id, `/tmp/${id}.epub`, id, topicId ?? null]
  );
}

export async function seedChapterChunk(
  db: SqlExecutor,
  id: string,
  bookId: string,
  chapterHref = 'ch1.xhtml'
): Promise<void> {
  await db.execute(
    'INSERT INTO chapter_chunks (id, book_id, chapter_href, created_at, updated_at) VALUES (?, ?, ?, 0, 0)',
    [id, bookId, chapterHref]
  );
}

export async function seedParagraphChunk(
  db: SqlExecutor,
  id: string,
  bookId: string,
  chapterChunkId: string,
  text = '正文',
  contextText: string | null = null
): Promise<void> {
  await db.execute(
    'INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, context_text) VALUES (?, ?, ?, ?, ?)',
    [id, bookId, chapterChunkId, text, contextText]
  );
}

export async function seedTopic(db: SqlExecutor, id: string, name = id): Promise<void> {
  await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?, ?, 0, 0)', [
    id,
    name,
  ]);
}

export async function seedProject(
  db: SqlExecutor,
  id: string,
  sourceTopicId: string,
  isDeleted = 0
): Promise<void> {
  await db.execute(
    'INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)',
    [id, id, sourceTopicId, isDeleted]
  );
}
