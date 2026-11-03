/**
 * electron/db.ts — 主进程里唯一的数据库连接。
 *
 * 界面的 select / execute、多表事务命令、原子批写都走这里，统一排进一个队列一条一条执行：
 * node:sqlite 本身是同步的，但事务命令（core/commands）在 BEGIN 和 COMMIT 之间有 await，
 * 不排队的话界面的另一条写会插进别人的事务里。
 *
 * SQL 口径与 Tauri plugin-sql 对齐：前端 SQL 里有 `$1` 这种占位符，node:sqlite 按位置绑定时
 * 不认，进来先改写成 SQLite 的编号占位符 `?1`。
 */

import { openNodeSqlite } from '@reading/core/db/node';
import type { SqlExecutor } from '@reading/core/db';
import fs from 'node:fs/promises';
import path from 'node:path';
import { backupsDir, dbPath } from '@reading/core/paths';

type Db = SqlExecutor & { close(): void };

let db: Db | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** 排队执行：前一个（不论成败）结束才开始下一个 */
export function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/** `$1` → `?1`，跳过引号里的内容（字符串字面量、带引号的标识符） */
export function rewritePlaceholders(sql: string): string {
  if (!sql.includes('$')) return sql;
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      out += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      out += c;
      continue;
    }
    if (c === '$' && /\d/.test(sql[i + 1] ?? '')) {
      out += '?';
      continue;
    }
    out += c;
  }
  return out;
}

/** 打开 app 主库（只开一次）。迁移由界面在 getDb() 里推进，和 Tauri 时一样 */
export function openDb(dataDir?: string): Db {
  if (!db) db = openNodeSqlite(dbPath(dataDir));
  return db;
}

export function getDb(): Db {
  if (!db) throw new Error('Database not loaded');
  return db;
}

/** 备份文件名里的时间：本地时间 `YYYYMMDD-HHmmss`，按名字排就是按时间排 */
export function backupStamp(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 把主库完整复制一份到数据目录 `backups/reading-sby-<时间>.db`，返回备份的绝对路径。
 * 用 `VACUUM INTO`：连同还在 WAL 里没落进主文件的写一起，得到一份自洽的库（直接拷文件会漏 WAL）。
 * 调用方须经 enqueue 排队，别插进别人的事务。
 */
export async function backupDatabase(dataDir?: string): Promise<string> {
  const dir = backupsDir(dataDir);
  await fs.mkdir(dir, { recursive: true });
  let file = path.join(dir, `reading-sby-${backupStamp()}.db`);
  for (let n = 2; await fs.stat(file).then(() => true, () => false); n++) {
    file = path.join(dir, `reading-sby-${backupStamp()}-${n}.db`);
  }
  await getDb().execute(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

/** 给 core 的事务命令用的执行器：SQL 同样过一遍占位符改写 */
export function executor(): SqlExecutor {
  const d = getDb();
  return {
    execute: (sql, params) => d.execute(rewritePlaceholders(sql), params),
    select: (sql, params) => d.select(rewritePlaceholders(sql), params),
  };
}

export function dbExecute(sql: string, params?: unknown[]) {
  return enqueue(() => executor().execute(sql, params));
}

export function dbSelect<T>(sql: string, params?: unknown[]) {
  return enqueue(() => executor().select<T>(sql, params));
}

export interface BatchStatement {
  sql: string;
  params: unknown[];
  /** CAS：该语句必须恰好影响这么多行，否则整批回滚 */
  expected_rows?: number;
}

/** 一批写语句在一个事务里跑完：全成才提交，任一条失败或 CAS 未命中整批回滚 */
export async function executeBatch(statements: BatchStatement[]): Promise<void> {
  const ex = executor();
  await ex.execute('BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < statements.length; i++) {
      const st = statements[i];
      for (const p of st.params) {
        if (p !== null && typeof p === 'object') {
          throw new Error(`第 ${i + 1} 条语句：参数只支持 null / 数字 / 字符串，数组与对象请先序列化成字符串`);
        }
      }
      let result;
      try {
        result = await ex.execute(st.sql, st.params);
      } catch (e) {
        throw new Error(`第 ${i + 1} 条语句失败：${e instanceof Error ? e.message : String(e)}`);
      }
      if (st.expected_rows != null && result.rowsAffected !== st.expected_rows) {
        throw new Error(
          `第 ${i + 1} 条语句 CAS 未命中：预期影响 ${st.expected_rows} 行，实际影响 ${result.rowsAffected} 行`,
        );
      }
    }
    await ex.execute('COMMIT');
  } catch (e) {
    await ex.execute('ROLLBACK').catch(() => {});
    throw e;
  }
}

export function closeDb(): void {
  db?.close();
  db = null;
}
