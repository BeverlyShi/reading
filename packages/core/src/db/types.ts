/**
 * db/types.ts — core 与宿主之间唯一的数据层接口。
 *
 * 口径刻意与 `@tauri-apps/plugin-sql` 的 `Database` 逐字对齐：前端把 Tauri 的 Database
 * 原样传进来即满足本接口，Node 侧则由 db/node.ts 的 `openNodeSqlite` 提供同形状实现。
 * 换驱动（node:sqlite → better-sqlite3）只动实现，不动任何业务 SQL。
 */
export interface SqlExecutor {
  // lastInsertId 可缺省：tauri plugin-sql 的 QueryResult 在部分语句上不给这个字段。
  execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }>;
  select<T>(sql: string, params?: unknown[]): Promise<T>;
}

/** 单条迁移：版本号 + 该版本的 SQL（append-only，顺序即推进顺序）。 */
export interface Migration {
  version: number;
  sql: string;
}
