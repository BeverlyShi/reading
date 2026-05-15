import Database from '@tauri-apps/plugin-sql';

let instance: Database | null = null;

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
];

export async function getDb(): Promise<Database> {
  if (instance) return instance;

  instance = await Database.load('sqlite:reading-sby.db');
  await migrate(instance);
  return instance;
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
