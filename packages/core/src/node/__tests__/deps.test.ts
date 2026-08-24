/**
 * 无头侧取数（core/node/deps.ts）：SQL 与前端 bookService / projectService / cardDocs
 * 同口径——列、排序、null 处理三样对上，MCP 在 app 关着时给出的结果才与 app 内一致。
 */
import { describe, it, expect } from 'vitest';
import {
  findBookBySourceUrlFromDb,
  listBooksFromDb,
  listCardDocsFromDb,
  listProjectsFromDb,
} from '../deps.js';
import { makeMigratedDb, seedBook, seedProject, seedTopic, type TestDb } from '../../testing/db.js';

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
      id: 'b2', title: '新书', format: 'epub', sourceUrl: 'https://x.test/a', createdAt: 200, topicId: null,
    });
    expect(books[1].author).toBe('余华');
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

describe('listProjectsFromDb', () => {
  it('只列活项目，成员书按 added_at 升序', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1');
    await seedBook(db, 'b1');
    await seedBook(db, 'b2');
    await seedProject(db, 'p1', 't1');
    await seedProject(db, 'p2', 't1', 1);
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)', ['p1', 'b2', 20]);
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)', ['p1', 'b1', 10]);

    const projects = await listProjectsFromDb(db);
    expect(projects.map(p => p.id)).toEqual(['p1']);
    expect(projects[0].sourceBookIds).toEqual(['b1', 'b2']);
    expect(projects[0].sourceTopicId).toBe('t1');
    db.close();
  });
});

describe('listCardDocsFromDb', () => {
  it('按范围取卡片，created_at 升序', async () => {
    const db = await makeMigratedDb();
    const insert = async (id: string, kind: string, scopeId: string, createdAt: number) => {
      await db.execute(
        'INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, created_at, updated_at) VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?)',
        [id, kind, scopeId, `标题${id}`, '{}', createdAt, createdAt],
      );
    };
    await insert('c2', 'book', 'b1', 20);
    await insert('c1', 'book', 'b1', 10);
    await insert('c3', 'project', 'p1', 30);

    expect((await listCardDocsFromDb(db, { kind: 'book', id: 'b1' })).map(c => c.id)).toEqual(['c1', 'c2']);
    expect((await listCardDocsFromDb(db, { kind: 'project', id: 'p1' })).map(c => c.id)).toEqual(['c3']);
    db.close();
  });
});
