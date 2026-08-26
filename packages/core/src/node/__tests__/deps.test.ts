/**
 * 无头侧取数（core/node/deps.ts）：SQL 与前端 bookService / projectService / cardDocs
 * 同口径——列、排序、null 处理三样对上，MCP 在 app 关着时给出的结果才与 app 内一致。
 */
import { describe, it, expect } from 'vitest';
import {
  findBookBySourceUrlFromDb,
  findChunkFromDb,
  listBooksFromDb,
  listCardDocsFromDb,
  listChapterChunksFromDb,
  listIndexStatusFromDb,
  listProjectsFromDb,
  listTopicsFromDb,
  inspectCanvasPresentationFromDb,
} from '../deps.js';
import { COMPONENT_EXCLUDED_REASON, presentationHash } from '../../presentation/index.js';
import {
  makeMigratedDb,
  seedBook,
  seedChapterChunk,
  seedProject,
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

describe('inspectCanvasPresentationFromDb', () => {
  it('主题没有项目时返回空 state、不创建项目，并与 App 共用组件说明解析', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1');
    await db.execute(
      `INSERT INTO outline_versions
       (id, topic_id, seq, note, author, ops_json, snapshot_json, created_at)
       VALUES ('ov1', 't1', 3, '已有大纲', 'agent', '[]', '{"nodes":[],"links":[]}', 1)`,
    );
    const source = `<!--@component {
      "name":"指标卡","description":"展示单项指标", "accepted_material_kinds":["metric"],
      "use_when":["有指标"],"avoid_when":["没有数值"],
      "input_schema":{"type":"object","properties":{"value":{"type":"number"}},"required":["value"]},
      "examples":[{"description":"分数","data":{"value":8.5}}],"fallback_renderer":"paragraph"
    } --><div></div>`;
    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at)
       VALUES ('metric', '指标卡', 160, '[]', '<div></div>', ?, 1)`,
      [source],
    );

    const result = await inspectCanvasPresentationFromDb(db, 't1');
    expect(result.outline_version).toBe(3);
    expect(result.state).toMatchObject({
      presentation_version: null,
      is_empty: true,
      regions: [], cards: [], blocks: [],
      unmanaged_summary: { free_regions: 0, free_cards: 0, user_blocks: 0 },
    });
    expect(result.catalog.templates).toHaveLength(7);
    expect(result.catalog.components[0]).toMatchObject({
      id: 'metric', accepted_material_kinds: ['metric'], fallback_renderer: 'paragraph',
    });
    expect(await db.select<Array<{ id: string }>>('SELECT id FROM projects')).toEqual([]);
    db.close();
  });

  it('说明书不全的组件不进 Catalog，但在 excluded_components 里留一条记录', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1');
    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at)
       VALUES ('trip', '旅行行程', 160, '[]', '<div></div>', ?, 1)`,
      ['<!--@component {"name":"旅行行程"} --><div></div>'],
    );

    const result = await inspectCanvasPresentationFromDb(db, 't1');
    expect(result.catalog.components).toEqual([]);
    expect(result.catalog.excluded_components).toEqual([
      { name: '旅行行程', reason: COMPONENT_EXCLUDED_REASON },
    ]);
    db.close();
  });

  it('不凭可伪造的 @outline-template tag 认领内置模板', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1');
    await seedProject(db, 'p1', 't1');
    await db.execute(
      `INSERT INTO outline_versions
       (id, topic_id, seq, note, author, ops_json, snapshot_json, created_at)
       VALUES ('ov1', 't1', 1, '大纲', 'agent', '[]', '{"nodes":[],"links":[]}', 1)`,
    );
    await db.execute(
      `INSERT INTO canvas_regions
       (id, scope_kind, scope_id, name, slot_model, source, x, y, params_json, slots_json,
        rows, cols, created_at, updated_at)
       VALUES ('r1', 'project', 'p1', '伪造模板', 'list', ?, 0, 0, '{}', '[]', 1, 1, 1, 1)`,
      ['// @outline-template general\n({ name: "伪造" })'],
    );

    const result = await inspectCanvasPresentationFromDb(db, 't1');
    expect(result.state.regions[0].template).toBeNull();
    db.close();
  });

  it('样式还没被 AI 碰过时，画布级与区域级都返回未锁定的默认受管理状态', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1');
    await seedProject(db, 'p1', 't1');
    await db.execute(
      `INSERT INTO canvas_regions
       (id, scope_kind, scope_id, name, slot_model, source, x, y, params_json, slots_json,
        rows, cols, created_at, updated_at)
       VALUES ('r1', 'project', 'p1', '区域', 'list', '', 0, 0, '{}', '[]', 1, 1, 1, 1)`,
    );

    const result = await inspectCanvasPresentationFromDb(db, 't1');
    const untouched = {
      user_modified: false, locked: false, current_hash: presentationHash(null), last_ai_hash: null,
    };
    expect(result.state.style_state).toEqual(untouched);
    expect(result.state.regions[0].style_state).toEqual(untouched);
    expect(result.catalog.style_presets).toEqual([]);
    db.close();
  });

  it('只有已发布的样式预设进 Catalog，同一预设的每个版本各列一条', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1');
    const preset = (id: string, version: number, status: string) => db.execute(
      `INSERT INTO canvas_style_presets
        (id, version, name, description, tokens_json, origin, status, created_at)
       VALUES (?, ?, '暖调', '偏暖的纸感', '{"--canvas-bg":"#fff8f0"}', 'user', ?, 0)`,
      [id, version, status],
    );
    await preset('warm', 1, 'published');
    await preset('warm', 2, 'published');
    await preset('cold', 1, 'retired');

    const result = await inspectCanvasPresentationFromDb(db, 't1');
    expect(result.catalog.style_presets.map(item => `${item.id}:${item.version}`))
      .toEqual(['warm:1', 'warm:2']);
    expect(result.catalog.style_presets[0]).toMatchObject({
      name: '暖调', origin: 'user', tokens: { '--canvas-bg': '#fff8f0' },
    });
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
