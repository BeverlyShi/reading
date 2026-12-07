/**
 * 仓储层的 SQLite 部分：知识库服务进程里唯一的数据库连接（任务 6 起从 Electron 主进程搬来）。
 *
 * node:sqlite 是同步的；放在服务进程里，慢查询只占服务的线程，不再卡主进程的窗口、菜单与 IPC。
 * 所有访问排进一个队列一条一条执行：事务命令（core/commands）在 BEGIN 与 COMMIT 之间有 await，
 * 不排队的话别的写会插进别人的事务里。
 *
 * 队列分两级（任务 B1）：请求处理函数里发起的（交互）排在服务自己发起的（后台：备份、体检、迁移、索引）前面，
 * 同一级内先来先跑。一个任务（一条语句、一段 exclusive、一批 executeBatch）跑完才挑下一个，所以分级不会插进别人的事务；
 * 后台的批量活每批各排一次队，批与批之间交互请求就能进来。后台任务等超过 BACKGROUND_MAX_WAIT_MS 就不再让，防饿死。
 * 哪一级看 callContext 的上下文；每个任务的排队等待与执行时间记到所属调用名下，并经 onTask 报给探针。
 *
 * SQL 口径与 Tauri plugin-sql 对齐：界面 SQL 里的 `$1` 占位符进来先改写成 SQLite 的 `?1`。
 */
import { openNodeSqlite } from '../../db/node.js';
import type { SqlExecutor } from '../../db/types.js';
import { backupsDir, dbPath } from '../../paths.js';
import { vacuumBackup } from './backups.js';
import { captureContext, currentCall, type Lane } from './callContext.js';

export { backupStamp } from './backups.js';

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

/** 仓储队列里一个任务跑完报一声（探针统计排队等待、找占着线程的大活用） */
export interface RepoTaskRecord {
  /** 所属调用的操作名 / 后台活名；没有上下文为 'unscoped' */
  op: string;
  lane: Lane;
  waitMs: number;
  execMs: number;
}

/** 队列连续跑这么久就让出一次事件循环 */
const SLICE_MS = 8;

/** 后台任务最多让交互请求插队这么久 */
export const BACKGROUND_MAX_WAIT_MS = 1000;

export interface RepositoryOptions {
  /** 数据目录；默认 core/paths 的 app 数据目录 */
  dataDir?: string;
  /** 直接给库文件路径（测试用 ':memory:'） */
  file?: string;
  /** 备份目录；默认数据目录下的 backups/ */
  backupDir?: string;
  onTask?: (record: RepoTaskRecord) => void;
}

interface Task {
  run(): Promise<unknown>;
  resolve(v: unknown): void;
  reject(e: unknown): void;
  at: number;
  op: string;
  lane: Lane;
  stats: { queueMs: number; dbMs: number } | undefined;
}

export function openRepository(opts: RepositoryOptions = {}): Repository {
  const raw = openNodeSqlite(opts.file ?? dbPath(opts.dataDir));
  const ex: SqlExecutor = {
    execute: (sql, params) => raw.execute(rewritePlaceholders(sql), params),
    select: (sql, params) => raw.select(rewritePlaceholders(sql), params),
  };
  const lanes: Record<Lane, Task[]> = { interactive: [], background: [] };
  let pumping = false;
  let closed = false;

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const call = currentCall();
    // 任务在发起方自己的上下文里跑（里面再发起的活归属不乱）
    const inCtx = captureContext();
    return new Promise<T>((resolve, reject) => {
      lanes[call?.lane ?? 'background'].push({
        run: () => inCtx(fn),
        resolve: resolve as (v: unknown) => void,
        reject,
        at: performance.now(),
        op: call?.op ?? 'unscoped',
        lane: call?.lane ?? 'background',
        stats: call,
      });
      // 下一个微任务再开跑：与原来 queue.then 的时序一致（调用方同步代码先走完）
      if (!pumping) {
        pumping = true;
        queueMicrotask(() => void pump());
      }
    });
  }

  function next(): Task | undefined {
    const bg = lanes.background[0];
    if (bg && performance.now() - bg.at >= BACKGROUND_MAX_WAIT_MS) return lanes.background.shift();
    return lanes.interactive.shift() ?? lanes.background.shift();
  }

  async function pump(): Promise<void> {
    let slice = performance.now();
    for (let task = next(); task; task = next()) {
      // 连着跑了一阵就让一次宏任务：任务一个接一个在微任务里完成时，端口消息、定时器一直进不来，
      // 刚到的交互请求连排队的机会都没有（任务 B1 实测：全库检索 20 本书连跑约 1 秒不让出）
      if (performance.now() - slice >= SLICE_MS) {
        await new Promise<void>((r) => setImmediate(r));
        slice = performance.now();
        // 让出期间可能来了交互请求：重新挑
        lanes[task.lane].unshift(task);
        task = next()!;
      }
      const t0 = performance.now();
      const waitMs = t0 - task.at;
      try {
        if (closed) throw new Error('数据库已关闭');
        task.resolve(await task.run());
      } catch (e) {
        task.reject(e);
      }
      const execMs = performance.now() - t0;
      if (task.stats) {
        task.stats.queueMs += waitMs;
        task.stats.dbMs += execMs;
      }
      try {
        opts.onTask?.({ op: task.op, lane: task.lane, waitMs, execMs });
      } catch {
        // 探针自己出错不能卡住队列
      }
    }
    pumping = false;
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
    // 手动备份（VACUUM INTO，见 backups.ts）；自动备份（迁移前、每日）走各自目录与保留规则
    backup: () => enqueue(() => vacuumBackup(ex, opts.backupDir ?? backupsDir(opts.dataDir), 'reading-sby-')),
    close() {
      if (closed) return;
      closed = true;
      raw.close();
    },
  };
}
