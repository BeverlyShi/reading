import Database from '@tauri-apps/plugin-sql';

let initPromise: Promise<Database> | null = null;

// Versioned migrations — append new entries to add future schema changes
const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS books (
        id           TEXT    PRIMARY KEY,
        file_path    TEXT    NOT NULL UNIQUE,
        title        TEXT    NOT NULL,
        author       TEXT    NOT NULL DEFAULT '',
        language     TEXT    NOT NULL DEFAULT 'en',
        cover_data   TEXT,
        format       TEXT    NOT NULL DEFAULT 'epub',
        total_chars  INTEGER,
        toc          TEXT,
        created_at   INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reading_progress (
        book_id          TEXT    PRIMARY KEY,
        cfi_position     TEXT,
        progress_percent REAL    NOT NULL DEFAULT 0,
        current_chapter  TEXT,
        last_read_at     INTEGER,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS translations (
        id               TEXT    PRIMARY KEY,
        book_id          TEXT    NOT NULL,
        source_text      TEXT    NOT NULL,
        target_text      TEXT    NOT NULL,
        context_sentence TEXT,
        cfi_position     TEXT,
        highlight_type   TEXT    NOT NULL DEFAULT 'translated',
        provider         TEXT,
        created_at       INTEGER NOT NULL,
        is_flashcard     INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS mind_map_nodes (
        id           TEXT    PRIMARY KEY,
        book_id      TEXT    NOT NULL,
        parent_id    TEXT,
        label        TEXT    NOT NULL,
        detail       TEXT,
        source_quote TEXT,
        cfi_hint     TEXT,
        node_type    TEXT    NOT NULL,
        node_source  TEXT    NOT NULL DEFAULT 'ai',
        chapter_ref  TEXT,
        is_locked    INTEGER NOT NULL DEFAULT 0,
        is_deleted   INTEGER NOT NULL DEFAULT 0,
        sort_order   INTEGER NOT NULL DEFAULT 0,
        position_x   REAL,
        position_y   REAL,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS mind_map_meta (
        book_id               TEXT    PRIMARY KEY,
        book_type             TEXT,
        root_locked           INTEGER NOT NULL DEFAULT 0,
        last_generated_at     INTEGER,
        generated_chapters    TEXT,
        update_interval_pages INTEGER NOT NULL DEFAULT 5,
        created_at            INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS mind_map_pending_batches (
        id           TEXT    PRIMARY KEY,
        book_id      TEXT    NOT NULL,
        chapter_href TEXT    NOT NULL,
        text_content TEXT    NOT NULL,
        cfi_start    TEXT,
        cfi_end      TEXT,
        status       TEXT    NOT NULL DEFAULT 'pending',
        retry_count  INTEGER NOT NULL DEFAULT 0,
        error_msg    TEXT,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 3,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_mmn_book_deleted_sort
        ON mind_map_nodes(book_id, is_deleted, sort_order);
      CREATE INDEX IF NOT EXISTS idx_mmpb_book_status_created
        ON mind_map_pending_batches(book_id, status, created_at);
    `,
  },
  {
    version: 4,
    sql: `DELETE FROM settings WHERE key = 'deepseek_api_key';`,
  },
];

export function getDb(): Promise<Database> {
  if (!initPromise) {
    initPromise = Database.load('sqlite:reading-sby.db')
      .then(async db => {
        await db.execute('PRAGMA foreign_keys = ON');
        await migrate(db);
        return db;
      })
      .catch(e => {
        initPromise = null; // allow retry on failure
        throw e;
      });
  }
  return initPromise;
}

async function migrate(db: Database): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)
  `);

  const rows = await db.select<Array<{ version: number }>>(
    'SELECT version FROM schema_version LIMIT 1'
  );
  if (rows.length === 0) {
    await db.execute('INSERT INTO schema_version VALUES (0)');
  }

  let current = rows[0]?.version ?? 0;

  for (const m of MIGRATIONS) {
    if (m.version > current) {
      await db.execute(m.sql);
      await db.execute('UPDATE schema_version SET version = ?', [m.version]);
      current = m.version;
    }
  }
}
