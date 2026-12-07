/**
 * 测试用：归属 / 审查的 ports 接真 sqlite（node:sqlite 内存库 + 生产迁移），记账语句用服务里同一份
 * core 的 localChangeStatements，所以 SQL 本身也一并验到；表结构漂了测试就红。
 */
import { DatabaseSync } from 'node:sqlite';
import { aiEditStatements, localChangeStatements, localChangesNeedRows, type PageStateRow } from '@reading/core/wikiWrite';
import { migrate } from '@reading/core/db';
import type { PageAttributionPorts } from '../pageAttribution';

export function makeSqliteExec() {
  const sqlite = new DatabaseSync(':memory:');
  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
}
export type SqliteExec = ReturnType<typeof makeSqliteExec>;

export async function migrateExec(exec: SqliteExec): Promise<void> {
  await migrate(exec as unknown as Parameters<typeof migrate>[0]);
}

const STATE_COLUMNS = 'rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at';

/** 与服务的 pages.reviewState / files.noteLocalChanges 同口径 */
export function sqliteStatePorts(exec: SqliteExec): PageAttributionPorts {
  return {
    reviewState: async (root, rel) => {
      const [row] = await exec.select<PageStateRow[]>(`SELECT ${STATE_COLUMNS} FROM wiki_page_state WHERE root = ? AND rel = ?`, [root, rel]);
      return row
        ? {
            rel: row.rel,
            hash: row.last_seen_hash,
            editedByUser: row.edited_by_user === 1,
            editedByAi: row.edited_by_ai === 1,
            reviewSnapshot: row.review_snapshot,
            reviewedAt: row.reviewed_at ?? null,
          }
        : null;
    },
    noteLocalChanges: async (root, changes) => {
      const rows = localChangesNeedRows(changes)
        ? await exec.select<PageStateRow[]>(`SELECT ${STATE_COLUMNS} FROM wiki_page_state WHERE root = ?`, [root])
        : [];
      for (const s of await localChangeStatements(root, rows, changes)) await exec.execute(s.sql, s.params);
    },
  };
}

/** 外部（助手）改了一页：服务对账时记的那一笔（打 AI 标、推指纹，快照不动） */
export async function noteAiEdit(exec: SqliteExec, root: string, rel: string, content: string): Promise<void> {
  for (const s of await aiEditStatements(root, rel, content)) await exec.execute(s.sql, s.params);
}
