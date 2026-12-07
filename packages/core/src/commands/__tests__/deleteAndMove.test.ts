/**
 * 删书 / 删主题 / 移动书的降级语义（移植自 lib.rs 的 delete_book_tests /
 * delete_topic_tests / move_book_tests，改用真实迁移建库）。
 */
import { describe, it, expect } from 'vitest';
import { deleteBookWithDegrade, deleteTopicWithDegrade, moveBookToTopic } from '../index.js';
import {
  count,
  makeMigratedDb,
  seedBook,
  seedProject,
  seedTopic,
  type TestDb,
} from '../../testing/db.js';

async function bookNode(db: TestDb, id: string, bookId: string) {
  await db.execute(
    'INSERT INTO canvas_nodes (id, book_id, label, created_at) VALUES (?, ?, ?, 0)',
    [id, bookId, id]
  );
}

async function projectNode(
  db: TestDb,
  id: string,
  projectId: string,
  extra: { nodeType?: string; contentBookId?: string; clusterId?: string } = {}
) {
  await db.execute(
    'INSERT INTO canvas_nodes (id, project_id, cluster_id, label, node_type, content_book_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 0)',
    [
      id,
      projectId,
      extra.clusterId ?? null,
      id,
      extra.nodeType ?? 'concept',
      extra.contentBookId ?? null,
    ]
  );
}

describe('deleteBookWithDegrade', () => {
  it('软删书锚 canvas 行、清成员行、CASCADE 清子表，project 锚研究产出存活', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'A');
    await db.execute("INSERT INTO content_raw (book_id, raw_text) VALUES ('A', 'x')");
    await seedTopic(db, 'T');
    await seedProject(db, 'P', 'T');
    await db.execute("INSERT INTO project_books (project_id, book_id, added_at) VALUES ('P','A',0)");
    await bookNode(db, 'bookNode', 'A');
    await projectNode(db, 'synth', 'P');
    await projectNode(db, 'copy', 'P');
    await db.execute(
      "INSERT INTO canvas_edges (id, book_id, source_node_id, target_node_id, created_at) VALUES ('e1','A','bookNode','bookNode',0)"
    );
    await db.execute(
      "INSERT INTO canvas_node_sources (node_id, book_id, created_at) VALUES ('bookNode','A',0)"
    );

    await deleteBookWithDegrade(db, 'A');

    expect(
      await count(db, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='bookNode' AND is_deleted=1")
    ).toBe(1);
    expect(
      await count(db, "SELECT COUNT(*) AS n FROM canvas_edges WHERE id='e1' AND is_deleted=1")
    ).toBe(1);
    // 「内容随来源走、思考永远留下」
    expect(
      await count(
        db,
        "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id IN ('synth','copy') AND is_deleted=0"
      )
    ).toBe(2);
    expect(await count(db, "SELECT COUNT(*) AS n FROM project_books WHERE book_id='A'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM canvas_node_sources WHERE book_id='A'")).toBe(
      0
    );
    expect(await count(db, "SELECT COUNT(*) AS n FROM books WHERE id='A'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM content_raw WHERE book_id='A'")).toBe(0);
    db.close();
  });

  it('同一事务里清掉全文检索行，订阅条目的「已收录」指向置空', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'A');
    await seedBook(db, 'B');
    await db.execute("INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES ('x', 'c1', 'A'), ('y', 'c2', 'B')");
    await db.execute(
      "INSERT INTO feeds (id, url, title, created_at) VALUES ('F', 'https://f.example/rss', 'F', 0)"
    );
    await db.execute(
      "INSERT INTO feed_items (id, feed_id, guid, title, fetched_at, saved_book_id) VALUES ('i1', 'F', 'g1', 'i1', 0, 'A'), ('i2', 'F', 'g2', 'i2', 0, 'B')"
    );

    await deleteBookWithDegrade(db, 'A');

    expect(await count(db, "SELECT COUNT(*) AS n FROM chunk_fts WHERE book_id='A'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM chunk_fts WHERE book_id='B'")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM feed_items WHERE saved_book_id IS NULL")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM feed_items WHERE saved_book_id='B'")).toBe(1);
    db.close();
  });
});

describe('deleteTopicWithDegrade', () => {
  it('空主题直接删', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T0', '空');
    await deleteTopicWithDegrade(db, 'T0');
    expect(await count(db, "SELECT COUNT(*) AS n FROM topics WHERE id='T0'")).toBe(0);
    db.close();
  });

  it('有书无研究 → 书回未分类，书本体留存', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T1', '有书');
    await seedBook(db, 'b1', 'T1');
    await seedBook(db, 'b2', 'T1');
    await db.execute("UPDATE books SET topic_source='user' WHERE id='b1'");

    await deleteTopicWithDegrade(db, 'T1');

    expect(await count(db, "SELECT COUNT(*) AS n FROM topics WHERE id='T1'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM books WHERE id IN ('b1','b2')")).toBe(2);
    expect(
      await count(db, "SELECT COUNT(*) AS n FROM books WHERE topic_id IS NULL AND topic_source='ai'")
    ).toBe(2);
    db.close();
  });

  it('有研究 → 项目层全清（含无 FK 裸表），书回未分类，book 锚行一行不动', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T2', '研究');
    await seedBook(db, 'b1', 'T2');
    await seedBook(db, 'bX');
    await seedProject(db, 'P', 'T2');
    await db.execute(
      "INSERT INTO canvas_clusters (id, project_id, created_at) VALUES ('terr','P',0)"
    );
    await projectNode(db, 'clustered', 'P', { clusterId: 'terr' });
    await projectNode(db, 'synth', 'P');
    await projectNode(db, 'content', 'P', { nodeType: 'content', contentBookId: 'b1' });
    await db.execute(
      "INSERT INTO canvas_edges (id, project_id, source_node_id, target_node_id, created_at) VALUES ('cross','P','synth','content',0)"
    );
    await bookNode(db, 'bookNode', 'bX');
    await db.execute("INSERT INTO project_books (project_id, book_id, added_at) VALUES ('P','b1',0)");
    await db.execute(
      "INSERT INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at) VALUES ('P','b1','node','synth',0)"
    );
    await db.execute(
      "INSERT INTO project_node_overrides (project_id, original_node_id, kind, created_at) VALUES ('P','orig','edit',0)"
    );
    await db.execute(
      "INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y) VALUES ('project','P','node','synth',1,2)"
    );
    await db.execute("INSERT INTO synthesis_sources (synth_node_id, book_id) VALUES ('synth','b1')");
    await db.execute(
      "INSERT INTO cluster_merged_sources (cluster_id, message_id, created_at) VALUES ('terr','m1',0)"
    );
    await db.execute(
      "INSERT INTO cluster_embeddings (cluster_id, embedding, dim, model, created_at) VALUES ('terr', X'00', 1, 'm', 0)"
    );

    await deleteTopicWithDegrade(db, 'T2');

    expect(await count(db, "SELECT COUNT(*) AS n FROM topics WHERE id='T2'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM projects WHERE id='P'")).toBe(0);
    expect(
      await count(
        db,
        "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id IN ('clustered','synth','content')"
      )
    ).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM canvas_clusters WHERE id='terr'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM canvas_edges WHERE id='cross'")).toBe(0);
    for (const sql of [
      "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P'",
      "SELECT COUNT(*) AS n FROM project_node_inclusions WHERE project_id='P'",
      "SELECT COUNT(*) AS n FROM project_node_overrides WHERE project_id='P'",
      "SELECT COUNT(*) AS n FROM canvas_layout WHERE scope_id='P'",
      "SELECT COUNT(*) AS n FROM synthesis_sources WHERE synth_node_id='synth'",
      "SELECT COUNT(*) AS n FROM cluster_merged_sources WHERE cluster_id='terr'",
      "SELECT COUNT(*) AS n FROM cluster_embeddings WHERE cluster_id='terr'",
    ]) {
      expect(await count(db, sql), sql).toBe(0);
    }
    expect(await count(db, "SELECT COUNT(*) AS n FROM books WHERE id IN ('b1','bX')")).toBe(2);
    expect(
      await count(
        db,
        "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id IS NULL AND topic_source='ai'"
      )
    ).toBe(1);
    expect(
      await count(db, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='bookNode' AND is_deleted=0")
    ).toBe(1);
    db.close();
  });
});

describe('moveBookToTopic', () => {
  it('跨主题移动同步项目成员关系', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T1');
    await seedTopic(db, 'T2');
    await seedBook(db, 'b1', 'T1');
    await seedBook(db, 'bX');
    await seedProject(db, 'P1', 'T1');
    await seedProject(db, 'P2', 'T2');
    await db.execute("INSERT INTO project_books (project_id, book_id, added_at) VALUES ('P1','b1',0)");
    await db.execute("INSERT INTO project_included_books (project_id, book_id, added_at) VALUES ('P1','b1',0)");
    await projectNode(db, 'n1', 'P1', { nodeType: 'content', contentBookId: 'b1' });
    // 旧项目里另一本书的内容节点：不得被误软删
    await projectNode(db, 'nX', 'P1', { nodeType: 'content', contentBookId: 'bX' });

    await moveBookToTopic(db, 'b1', 'T2', 'user');

    expect(
      await count(
        db,
        "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id='T2' AND topic_source='user'"
      )
    ).toBe(1);
    expect(
      await count(db, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P1' AND book_id='b1'")
    ).toBe(0);
    expect(
      await count(
        db,
        "SELECT COUNT(*) AS n FROM project_included_books WHERE project_id='P1' AND book_id='b1'"
      )
    ).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='n1' AND is_deleted=1")).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM canvas_nodes WHERE id='nX' AND is_deleted=0")).toBe(1);
    expect(
      await count(db, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P2' AND book_id='b1'")
    ).toBe(1);
    db.close();
  });

  it('同主题（撤销到原位）只更新 topic_source，不动成员关系', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T1');
    await seedBook(db, 'b1', 'T1');
    await seedProject(db, 'P1', 'T1');
    await db.execute("INSERT INTO project_books (project_id, book_id, added_at) VALUES ('P1','b1',0)");

    await moveBookToTopic(db, 'b1', 'T1', 'user');

    expect(await count(db, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_source='user'")).toBe(1);
    expect(
      await count(db, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P1' AND book_id='b1'")
    ).toBe(1);
    db.close();
  });

  it('移回未分类：脱离旧项目、无新项目可接', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T1');
    await seedBook(db, 'b1', 'T1');
    await db.execute("UPDATE books SET topic_source='user' WHERE id='b1'");
    await seedProject(db, 'P1', 'T1');
    await db.execute("INSERT INTO project_books (project_id, book_id, added_at) VALUES ('P1','b1',0)");

    await moveBookToTopic(db, 'b1', null, 'ai');

    expect(
      await count(
        db,
        "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id IS NULL AND topic_source='ai'"
      )
    ).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM project_books WHERE book_id='b1'")).toBe(0);
    db.close();
  });

  it('软删的旧项目不参与同步', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 'T1');
    await seedTopic(db, 'T2');
    await seedBook(db, 'b1', 'T1');
    await seedProject(db, 'P1', 'T1', 1);
    await db.execute("INSERT INTO project_books (project_id, book_id, added_at) VALUES ('P1','b1',0)");

    await moveBookToTopic(db, 'b1', 'T2', 'user');

    expect(
      await count(db, "SELECT COUNT(*) AS n FROM project_books WHERE project_id='P1' AND book_id='b1'")
    ).toBe(1);
    expect(await count(db, "SELECT COUNT(*) AS n FROM books WHERE id='b1' AND topic_id='T2'")).toBe(1);
    db.close();
  });
});
