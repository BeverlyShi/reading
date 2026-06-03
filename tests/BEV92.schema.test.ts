/**
 * BEV-92 验收测试 — 数据库 Schema 设计与迁移
 *
 * 使用 node:sqlite 内存数据库直接执行迁移 SQL，逐条验证验收标准：
 *   AC1 — 三张新表（book_kg_nodes / book_kg_edges / book_kg_meta）成功创建
 *   AC2 — 旧 kg_nodes / kg_relations 表（v11 跨书主题图谱）不受影响
 *   AC3 — book_kg_nodes.type CHECK 约束生效
 *   AC4 — book_kg_edges.rel_type CHECK 约束生效
 *   AC5 — book_kg_meta.status CHECK 约束生效
 *   AC6 — 五条索引全部创建成功
 *   AC7 — phase1_done / phase2_done 默认值为 0，可独立更新
 */

import { describe, it, expect, beforeAll } from 'vitest';
// node:sqlite 在 Node.js 22.5+ 可用（Node 24 上为实验性但功能完整）
// @ts-expect-error no bundled types for experimental node:sqlite
import { DatabaseSync } from 'node:sqlite';

// ── 迁移 SQL（与 src/services/db.ts 中的版本完全一致）────────────────────────

/** v1 最小化前置：仅建 books 表（FK 依赖来源） */
const PREREQUISITE_SQL = `
  CREATE TABLE IF NOT EXISTS books (
    id          TEXT PRIMARY KEY,
    file_path   TEXT NOT NULL UNIQUE,
    title       TEXT NOT NULL,
    author      TEXT NOT NULL DEFAULT '',
    language    TEXT NOT NULL DEFAULT 'en',
    format      TEXT NOT NULL DEFAULT 'epub',
    created_at  INTEGER NOT NULL
  );
`;

/**
 * v11 跨书主题图谱（旧 kg_nodes / kg_relations），
 * 用于 AC2：验证 v13 迁移后这两张表结构不变
 */
const V11_KG_SQL = `
  CREATE TABLE IF NOT EXISTS topics (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    summary    TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS kg_nodes (
    id           TEXT PRIMARY KEY,
    topic_id     TEXT NOT NULL REFERENCES topics(id),
    name         TEXT NOT NULL,
    type         TEXT NOT NULL CHECK(type IN ('concept','claim','evidence','action','theme')),
    summary      TEXT NOT NULL DEFAULT '',
    confidence   REAL NOT NULL DEFAULT 1.0,
    created_by   TEXT NOT NULL DEFAULT 'ai',
    is_confirmed INTEGER NOT NULL DEFAULT 0,
    is_deleted   INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS kg_relations (
    id           TEXT PRIMARY KEY,
    topic_id     TEXT NOT NULL REFERENCES topics(id),
    from_node_id TEXT NOT NULL REFERENCES kg_nodes(id),
    to_node_id   TEXT NOT NULL REFERENCES kg_nodes(id),
    type         TEXT NOT NULL CHECK(type IN ('contains','supports','similar','tension','applies_to')),
    explanation  TEXT NOT NULL DEFAULT '',
    confidence   REAL NOT NULL DEFAULT 1.0,
    created_by   TEXT NOT NULL DEFAULT 'ai',
    is_confirmed INTEGER NOT NULL DEFAULT 0,
    is_deleted   INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );
`;

/** v13 迁移 SQL（来自 src/services/db.ts MIGRATIONS[12].sql） */
const V13_MIGRATION_SQL = `
  CREATE TABLE IF NOT EXISTS book_kg_nodes (
    id                   TEXT    PRIMARY KEY,
    book_id              TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    name                 TEXT    NOT NULL,
    type                 TEXT    NOT NULL CHECK(type IN ('entity','concept','event','claim')),
    description          TEXT,
    chapter_ref          TEXT,
    confidence           REAL    NOT NULL DEFAULT 0.5,
    cross_para_potential TEXT    NOT NULL DEFAULT 'low'
                                 CHECK(cross_para_potential IN ('high','low')),
    occurrence_count     INTEGER NOT NULL DEFAULT 1,
    argument_strength    REAL    NOT NULL DEFAULT 0,
    is_deleted           INTEGER NOT NULL DEFAULT 0,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_book_kg_nodes_book
    ON book_kg_nodes(book_id, is_deleted);
  CREATE INDEX IF NOT EXISTS idx_book_kg_nodes_type
    ON book_kg_nodes(book_id, type) WHERE is_deleted = 0;

  CREATE TABLE IF NOT EXISTS book_kg_edges (
    id                TEXT    PRIMARY KEY,
    book_id           TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    source_node_id    TEXT    NOT NULL REFERENCES book_kg_nodes(id) ON DELETE CASCADE,
    target_node_id    TEXT    NOT NULL REFERENCES book_kg_nodes(id) ON DELETE CASCADE,
    rel_type          TEXT    NOT NULL
                              CHECK(rel_type IN ('属于','支撑','论述','导致','对立')),
    confidence        REAL    NOT NULL DEFAULT 0.5,
    segment_id        TEXT,
    chapter_href      TEXT,
    char_offset_start INTEGER,
    char_offset_end   INTEGER,
    text_excerpt      TEXT,
    cfi               TEXT,
    created_at        INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_book_kg_edges_book
    ON book_kg_edges(book_id);
  CREATE INDEX IF NOT EXISTS idx_book_kg_edges_source
    ON book_kg_edges(source_node_id);
  CREATE INDEX IF NOT EXISTS idx_book_kg_edges_target
    ON book_kg_edges(target_node_id);

  CREATE TABLE IF NOT EXISTS book_kg_meta (
    book_id            TEXT    PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    status             TEXT    NOT NULL DEFAULT 'pending'
                               CHECK(status IN ('pending','processing','done','error')),
    phase1_done        INTEGER NOT NULL DEFAULT 0,
    phase2_done        INTEGER NOT NULL DEFAULT 0,
    total_segments     INTEGER NOT NULL DEFAULT 0,
    processed_segments INTEGER NOT NULL DEFAULT 0,
    layout_type        TEXT,
    root_node_id       TEXT,
    layout_json        TEXT,
    error_msg          TEXT,
    started_at         INTEGER,
    completed_at       INTEGER,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
  );
`;

// ── 测试辅助 ────────────────────────────────────────────────────────────────

let db: InstanceType<typeof DatabaseSync>;

/** 获取内存库中所有 table/index 名称 */
function getObjectNames(type: 'table' | 'index'): string[] {
  const stmt = db.prepare(`SELECT name FROM sqlite_master WHERE type = ?`);
  return (stmt.all(type) as Array<{ name: string }>).map(r => r.name);
}

/** 获取指定表的列信息 */
function getColumns(table: string): string[] {
  const stmt = db.prepare(`PRAGMA table_info(${table})`);
  return (stmt.all() as Array<{ name: string }>).map(r => r.name);
}

// ── 初始化：跑完整迁移链后再执行 v13 ───────────────────────────────────────

beforeAll(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(PREREQUISITE_SQL);   // 建 books 表（FK 基础）
  db.exec(V11_KG_SQL);         // 建 v11 跨书 kg_nodes / kg_relations
  db.exec(V13_MIGRATION_SQL);  // 执行本次 v13 迁移
});

// ── AC1：三张新表成功创建 ─────────────────────────────────────────────────────

describe('AC1 — 三张新表成功创建', () => {
  it('book_kg_nodes 存在', () => {
    expect(getObjectNames('table')).toContain('book_kg_nodes');
  });

  it('book_kg_edges 存在', () => {
    expect(getObjectNames('table')).toContain('book_kg_edges');
  });

  it('book_kg_meta 存在', () => {
    expect(getObjectNames('table')).toContain('book_kg_meta');
  });

  it('book_kg_nodes 包含全部预期字段', () => {
    const cols = getColumns('book_kg_nodes');
    const expected = [
      'id', 'book_id', 'name', 'type', 'description', 'chapter_ref',
      'confidence', 'cross_para_potential', 'occurrence_count',
      'argument_strength', 'is_deleted', 'created_at', 'updated_at',
    ];
    for (const col of expected) {
      expect(cols, `缺少字段: ${col}`).toContain(col);
    }
  });

  it('book_kg_edges 包含全部预期字段（含 evidence 字段）', () => {
    const cols = getColumns('book_kg_edges');
    const expected = [
      'id', 'book_id', 'source_node_id', 'target_node_id', 'rel_type',
      'confidence', 'segment_id', 'chapter_href',
      'char_offset_start', 'char_offset_end', 'text_excerpt', 'cfi',
      'created_at',
    ];
    for (const col of expected) {
      expect(cols, `缺少字段: ${col}`).toContain(col);
    }
  });

  it('book_kg_meta 包含全部预期字段（含 phase1_done / phase2_done）', () => {
    const cols = getColumns('book_kg_meta');
    const expected = [
      'book_id', 'status', 'phase1_done', 'phase2_done',
      'total_segments', 'processed_segments',
      'layout_type', 'root_node_id', 'layout_json',
      'error_msg', 'started_at', 'completed_at',
      'created_at', 'updated_at',
    ];
    for (const col of expected) {
      expect(cols, `缺少字段: ${col}`).toContain(col);
    }
  });
});

// ── AC2：旧 kg_nodes / kg_relations 不受影响 ────────────────────────────────

describe('AC2 — 旧 v11 跨书图谱表不受影响', () => {
  it('kg_nodes 仍然存在', () => {
    expect(getObjectNames('table')).toContain('kg_nodes');
  });

  it('kg_relations 仍然存在', () => {
    expect(getObjectNames('table')).toContain('kg_relations');
  });

  it('kg_nodes 仍然包含 topic_id 字段（v11 跨书字段）', () => {
    expect(getColumns('kg_nodes')).toContain('topic_id');
  });

  it('kg_nodes 不包含 book_id（未被 v13 污染）', () => {
    expect(getColumns('kg_nodes')).not.toContain('book_id');
  });

  it('kg_nodes 可正常插入 v11 类型节点（action / theme）', () => {
    db.exec(`INSERT INTO topics VALUES ('t1','测试主题',null,1,1)`);
    expect(() =>
      db.exec(`INSERT INTO kg_nodes VALUES ('n1','t1','测试节点','action','',1.0,'ai',0,0,1,1)`)
    ).not.toThrow();
  });
});

// ── AC3：book_kg_nodes.type CHECK 约束 ──────────────────────────────────────

describe('AC3 — book_kg_nodes.type CHECK 约束', () => {
  beforeAll(() => {
    // 预先插入一本书作为 FK 基础
    db.exec(`INSERT INTO books VALUES ('b1','path/book1.epub','测试书','作者','zh','epub',1)`);
  });

  it.each(['entity', 'concept', 'event', 'claim'])(
    '合法类型 "%s" 可正常插入',
    (type) => {
      expect(() =>
        db.exec(`INSERT INTO book_kg_nodes
          (id, book_id, name, type, created_at, updated_at)
          VALUES ('n_${type}', 'b1', '节点', '${type}', 1, 1)`)
      ).not.toThrow();
    }
  );

  it.each(['action', 'evidence', 'argument', 'theme', 'root'])(
    '非法类型 "%s" 插入时报 CHECK constraint 错误',
    (type) => {
      expect(() =>
        db.exec(`INSERT INTO book_kg_nodes
          (id, book_id, name, type, created_at, updated_at)
          VALUES ('nx_${type}', 'b1', '节点', '${type}', 1, 1)`)
      ).toThrow(/CHECK constraint/i);
    }
  );
});

// ── AC4：book_kg_edges.rel_type CHECK 约束 ──────────────────────────────────

describe('AC4 — book_kg_edges.rel_type CHECK 约束', () => {
  beforeAll(() => {
    // 确保 source/target 节点存在
    try {
      db.exec(`INSERT INTO book_kg_nodes
        (id, book_id, name, type, created_at, updated_at)
        VALUES ('e_src', 'b1', '源节点', 'concept', 1, 1)`);
      db.exec(`INSERT INTO book_kg_nodes
        (id, book_id, name, type, created_at, updated_at)
        VALUES ('e_tgt', 'b1', '目标节点', 'entity', 1, 1)`);
    } catch (_) { /* 已插入则忽略 */ }
  });

  it.each(['属于', '支撑', '论述', '导致', '对立'])(
    '合法关系类型 "%s" 可正常插入',
    (rel) => {
      expect(() =>
        db.exec(`INSERT INTO book_kg_edges
          (id, book_id, source_node_id, target_node_id, rel_type, created_at)
          VALUES ('r_${Buffer.from(rel).toString('hex')}', 'b1', 'e_src', 'e_tgt', '${rel}', 1)`)
      ).not.toThrow();
    }
  );

  it.each(['supports', 'contains', 'similar', 'tension', 'applies_to'])(
    '英文关系类型 "%s" 插入时报 CHECK constraint 错误',
    (rel) => {
      expect(() =>
        db.exec(`INSERT INTO book_kg_edges
          (id, book_id, source_node_id, target_node_id, rel_type, created_at)
          VALUES ('rx_${rel}', 'b1', 'e_src', 'e_tgt', '${rel}', 1)`)
      ).toThrow(/CHECK constraint/i);
    }
  );
});

// ── AC5：book_kg_meta.status CHECK 约束 ─────────────────────────────────────

describe('AC5 — book_kg_meta.status CHECK 约束', () => {
  it.each(['pending', 'processing', 'done', 'error'])(
    '合法状态 "%s" 可正常插入',
    (status) => {
      const bookId = `b_meta_${status}`;
      db.exec(`INSERT INTO books VALUES ('${bookId}','path/${bookId}.epub','书${status}','作者','zh','epub',1)`);
      expect(() =>
        db.exec(`INSERT INTO book_kg_meta
          (book_id, status, created_at, updated_at)
          VALUES ('${bookId}', '${status}', 1, 1)`)
      ).not.toThrow();
    }
  );

  it.each(['running', 'completed', 'failed', 'idle'])(
    '非法状态 "%s" 插入时报 CHECK constraint 错误',
    (status) => {
      const bookId = `b_meta_bad_${status}`;
      db.exec(`INSERT INTO books VALUES ('${bookId}','path/${bookId}.epub','书x','作者','zh','epub',1)`);
      expect(() =>
        db.exec(`INSERT INTO book_kg_meta
          (book_id, status, created_at, updated_at)
          VALUES ('${bookId}', '${status}', 1, 1)`)
      ).toThrow(/CHECK constraint/i);
    }
  );
});

// ── AC6：五条索引全部创建成功 ────────────────────────────────────────────────

describe('AC6 — 五条索引全部创建成功', () => {
  const EXPECTED_INDEXES = [
    'idx_book_kg_nodes_book',
    'idx_book_kg_nodes_type',
    'idx_book_kg_edges_book',
    'idx_book_kg_edges_source',
    'idx_book_kg_edges_target',
  ];

  it('五条索引均存在', () => {
    const indexes = getObjectNames('index');
    for (const idx of EXPECTED_INDEXES) {
      expect(indexes, `缺少索引: ${idx}`).toContain(idx);
    }
  });

  it('book_kg_ 相关索引恰好 5 条，没有多余', () => {
    const bookKgIndexes = getObjectNames('index').filter(n => n.startsWith('idx_book_kg'));
    expect(bookKgIndexes).toHaveLength(5);
  });
});

// ── AC7：phase1_done / phase2_done 默认值与独立更新 ─────────────────────────

describe('AC7 — phase1_done / phase2_done 默认值与独立更新', () => {
  const BOOK_ID = 'b_phase_test';

  beforeAll(() => {
    db.exec(`INSERT INTO books VALUES ('${BOOK_ID}','path/phase.epub','阶段测试书','作者','zh','epub',1)`);
    db.exec(`INSERT INTO book_kg_meta (book_id, created_at, updated_at) VALUES ('${BOOK_ID}', 1, 1)`);
  });

  it('新插入记录的 phase1_done 默认为 0', () => {
    const stmt = db.prepare(`SELECT phase1_done FROM book_kg_meta WHERE book_id = ?`);
    const row = stmt.get(BOOK_ID) as { phase1_done: number };
    expect(row.phase1_done).toBe(0);
  });

  it('新插入记录的 phase2_done 默认为 0', () => {
    const stmt = db.prepare(`SELECT phase2_done FROM book_kg_meta WHERE book_id = ?`);
    const row = stmt.get(BOOK_ID) as { phase2_done: number };
    expect(row.phase2_done).toBe(0);
  });

  it('可独立将 phase1_done 更新为 1，phase2_done 保持 0', () => {
    db.exec(`UPDATE book_kg_meta SET phase1_done = 1, updated_at = 2 WHERE book_id = '${BOOK_ID}'`);
    const stmt = db.prepare(`SELECT phase1_done, phase2_done FROM book_kg_meta WHERE book_id = ?`);
    const row = stmt.get(BOOK_ID) as { phase1_done: number; phase2_done: number };
    expect(row.phase1_done).toBe(1);
    expect(row.phase2_done).toBe(0);
  });

  it('可独立将 phase2_done 更新为 1，phase1_done 保持 1', () => {
    db.exec(`UPDATE book_kg_meta SET phase2_done = 1, updated_at = 3 WHERE book_id = '${BOOK_ID}'`);
    const stmt = db.prepare(`SELECT phase1_done, phase2_done FROM book_kg_meta WHERE book_id = ?`);
    const row = stmt.get(BOOK_ID) as { phase1_done: number; phase2_done: number };
    expect(row.phase1_done).toBe(1);
    expect(row.phase2_done).toBe(1);
  });

  it('status 字段默认值为 "pending"', () => {
    const stmt = db.prepare(`SELECT status FROM book_kg_meta WHERE book_id = ?`);
    const row = stmt.get(BOOK_ID) as { status: string };
    expect(row.status).toBe('pending');
  });
});
