/**
 * 仓储层的 SQLite 部分：知识库服务进程里唯一的数据库连接（任务 6 起从 Electron 主进程搬来）。
 *
 * node:sqlite 是同步的；放在服务进程里，慢查询只占服务的线程，不再卡主进程的窗口、菜单与 IPC。
 * 所有访问排进一个队列一条一条执行：事务命令（core/commands）在 BEGIN 与 COMMIT 之间有 await，
 * 不排队的话别的写会插进别人的事务里。
 *
 * SQL 口径与 Tauri plugin-sql 对齐：界面 SQL 里的 `$1` 占位符进来先改写成 SQLite 的 `?1`。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { openNodeSqlite } from '../../db/node.js';
import type { SqlExecutor } from '../../db/types.js';
import { backupsDir, dbPath } from '../../paths.js';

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

/** 备份文件名里的时间：本地时间 `YYYYMMDD-HHmmss`，按名字排就是按时间排 */
export function backupStamp(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export interface BatchStatement {
  sql: string;
  params: unknown[];
  /** CAS：该语句必须恰好影响这么多行，否则整批回滚 */
  expected_rows?: number;
}

export interface Repository {
  /** 排队的执行器：每条语句单独排队（不在事务里），给各领域的处理函数用 */
  readonly db: SqlExecutor;
  /** 独占队列跑一段（多表事务命令用）：fn 拿到的是不排队的执行器，fn 结束前别人进不来 */
  exclusive<T>(fn: (ex: SqlExecutor) => Promise<T>): Promise<T>;
  /** 一批写语句在一个事务里跑完：全成才提交，任一条失败或 CAS 未命中整批回滚 */
  executeBatch(statements: BatchStatement[]): Promise<void>;
  /** 把主库完整复制一份到备份目录，返回备份的绝对路径 */
  backup(): Promise<string>;
  close(): void;
}

export interface RepositoryOptions {
  /** 数据目录；默认 core/paths 的 app 数据目录 */
  dataDir?: string;
  /** 直接给库文件路径（测试用 ':memory:'） */
  file?: string;
  /** 备份目录；默认数据目录下的 backups/ */
  backupDir?: string;
}

export function openRepository(opts: RepositoryOptions = {}): Repository {
  const raw = openNodeSqlite(opts.file ?? dbPath(opts.dataDir));
  const ex: SqlExecutor = {
    execute: (sql, params) => raw.execute(rewritePlaceholders(sql), params),
    select: (sql, params) => raw.select(rewritePlaceholders(sql), params),
  };
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(() => {
      if (closed) throw new Error('数据库已关闭');
      return fn();
    });
    queue = run.catch(() => {});
    return run;
  }

  async function executeBatch(statements: BatchStatement[]): Promise<void> {
    await ex.execute('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < statements.length; i++) {
        const st = statements[i];
        for (const p of st.params ?? []) {
          if (p !== null && typeof p === 'object' && !(p instanceof Uint8Array)) {
            throw new Error(`第 ${i + 1} 条语句：参数只支持 null / 数字 / 字符串，数组与对象请先序列化成字符串`);
          }
        }
        let result;
        try {
          result = await ex.execute(st.sql, st.params ?? []);
        } catch (e) {
          throw new Error(`第 ${i + 1} 条语句失败：${e instanceof Error ? e.message : String(e)}`);
        }
        if (st.expected_rows != null && result.rowsAffected !== st.expected_rows) {
          throw new Error(`第 ${i + 1} 条语句 CAS 未命中：预期影响 ${st.expected_rows} 行，实际影响 ${result.rowsAffected} 行`);
        }
      }
      await ex.execute('COMMIT');
    } catch (e) {
      await ex.execute('ROLLBACK').catch(() => {});
      throw e;
    }
  }

  return {
    db: {
      execute: (sql, params) => enqueue(() => ex.execute(sql, params)),
      select: <T>(sql: string, params?: unknown[]) => enqueue(() => ex.select<T>(sql, params)),
    },
    exclusive: (fn) => enqueue(() => fn(ex)),
    executeBatch: (statements) => enqueue(() => executeBatch(statements)),
    backup: () =>
      enqueue(async () => {
        // VACUUM INTO：连同还在 WAL 里没落进主文件的写一起，得到一份自洽的库（直接拷文件会漏 WAL）
        const dir = opts.backupDir ?? backupsDir(opts.dataDir);
        await fs.mkdir(dir, { recursive: true });
        let file = path.join(dir, `reading-sby-${backupStamp()}.db`);
        for (let n = 2; await fs.stat(file).then(() => true, () => false); n++) {
          file = path.join(dir, `reading-sby-${backupStamp()}-${n}.db`);
        }
        await ex.execute(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
        return file;
      }),
    close() {
      if (closed) return;
      closed = true;
      raw.close();
    },
  };
}
