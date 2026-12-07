/**
 * db/node.ts — node:sqlite 驱动 + 打开应用库。
 *
 * 只有 Node 侧（无头 MCP、Electron 主进程、core 自测）走这里；前端 import 的是
 * `@reading/core/db`（纯定义，无 `node:*`）。
 */
import { DatabaseSync } from 'node:sqlite';
import { dbPath } from '../paths.js';
import { MIGRATIONS } from './migrations.js';
import { migrate } from './migrate.js';
import type { SqlExecutor } from './types.js';

export {
  DataDirLockedError,
  acquireDataDirLock,
  describeHolder,
  holderAlive,
  readDataDirLock,
  tryAcquireDataDirLock,
  type DataDirLock,
  type LockHolder,
  type LockOwnerInfo,
  type LockOwnerKind,
} from './lock.js';

/** node:sqlite 支持的绑定值类型（其余类型一律先归一到这几种）。 */
type Bindable = null | number | bigint | string | Uint8Array;

function toBindable(v: unknown): Bindable {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v;
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return JSON.stringify(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/**
 * 打开一个 node:sqlite 库并包成 `SqlExecutor`（与 tauri plugin-sql 的 Database 同口径）。
 * PRAGMA 与前端 getDb() 逐条对齐：foreign_keys / WAL / busy_timeout。
 * `:memory:` 走内存库（测试用），此时不设 WAL（内存库不支持）。
 * `readOnly`：只读打开（SQLITE_OPEN_READONLY），任何写都会被 SQLite 拒绝；也不设 WAL（WAL 是写进库文件的
 * 持久设置，app 早已设好，只读连接设不了也不必设）。
 */
export function openNodeSqlite(path: string, opts: { readOnly?: boolean } = {}): SqlExecutor & { close(): void } {
  const sqlite = opts.readOnly ? new DatabaseSync(path, { readOnly: true }) : new DatabaseSync(path);
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:' && !opts.readOnly) {
    sqlite.exec('PRAGMA journal_mode = WAL');
  }
  sqlite.exec('PRAGMA busy_timeout = 5000');

  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...params.map(toBindable));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      // 无参数时走 exec：支持一次执行多条语句（迁移 SQL 就是整段多语句）。
      // 影响行数取最后一条增删改的（与 plugin-sql 单条语句时一致，CAS 校验要用）。
      sqlite.exec(sql);
      const r = sqlite.prepare('SELECT changes() AS c, last_insert_rowid() AS id').get() as { c: number; id: number };
      return { rowsAffected: Number(r.c), lastInsertId: Number(r.id) };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...params.map(toBindable)) as T;
    },
    close() {
      sqlite.close();
    },
  };
}

/** MIGRATIONS 里的最高版本号，即本份 core 认识的 schema 版本。 */
export function latestSchemaVersion(): number {
  return MIGRATIONS.reduce((max, m) => (m.version > max ? m.version : max), 0);
}

/** 库里记的 schema 版本（还没建表为 0） */
export async function readSchemaVersion(db: SqlExecutor): Promise<number> {
  const rows = await db
    .select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1')
    .catch(() => [] as Array<{ version: number }>);
  return Number(rows[0]?.version ?? 0);
}

export interface OpenAppDbOptions {
  /**
   * 跑 schema 迁移（默认 true）。迁移只该由 app 的知识库服务跑：旁路进程（内置助手、无头 MCP、评测脚本）
   * 一律给 false——它们的 core 和 app 版本不一致时去迁移，会把库改成 app 不认识的样子。版本对不上只告警。
   */
  migrate?: boolean;
  /** 只读打开（隐含不迁移）：只借用户库来读的旁路进程用，写不进去，也就不会和 app 的写撞上 */
  readOnly?: boolean;
}

/**
 * 打开应用主库并跑迁移。
 *
 * 库里的 schema 版本比本份 core 认识的更新时（用户跑着更新的 app、core 是旧的），
 * **只告警不崩、也不降级写入**：跳过 migrate，直接把连接给上层用。
 */
export async function openAppDb(
  dataDir?: string,
  opts: OpenAppDbOptions = {},
): Promise<SqlExecutor & { close(): void }> {
  const db = openNodeSqlite(dbPath(dataDir), { readOnly: opts.readOnly });

  const current = await readSchemaVersion(db);
  const latest = latestSchemaVersion();

  if (current > latest) {
    console.warn(
      `[core/db] 库的 schema 版本 v${current} 高于本进程认识的 v${latest}，跳过迁移、只读式沿用（请升级 core）`
    );
    return db;
  }

  if (opts.migrate === false || opts.readOnly) {
    if (current !== latest) {
      console.warn(`[core/db] 库的 schema 版本 v${current} 与本进程认识的 v${latest} 不一致，按约定不迁移，原样沿用`);
    }
    return db;
  }

  await migrate(db);
  return db;
}
