/**
 * electron/db.ts — 主进程里还没搬进服务的后台活（转写、照片导入、中转等）访问数据库的口子。
 *
 * 数据库连接已经搬进知识库服务进程（serviceHost.ts / @reading/core/service），主进程不再执行 SQL：
 * 这里的每个函数都是发给服务的一次请求（经主进程自己那条 origin = service 的连接），服务那边排队执行。
 * 多条语句要原子就用 executeBatch（一个事务里跑完），别在这边自己 BEGIN / COMMIT。
 */
import type { ServiceCommand } from '@reading/core/service';
import { serviceClient } from './serviceHost';

export interface BatchStatement {
  sql: string;
  params: unknown[];
  /** CAS：该语句必须恰好影响这么多行，否则整批回滚 */
  expected_rows?: number;
}

export function dbSelect<T>(sql: string, params?: unknown[]): Promise<T> {
  return serviceClient().request('x.sql.select', { sql, params: params ?? [] }) as Promise<T>;
}

export function dbExecute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }> {
  return serviceClient().request('x.sql.execute', { sql, params: params ?? [] }) as Promise<{
    rowsAffected: number;
    lastInsertId?: number;
  }>;
}

/** 一批写语句在一个事务里跑完：全成才提交，任一条失败或 CAS 未命中整批回滚 */
export async function executeBatch(statements: BatchStatement[]): Promise<void> {
  await serviceCommand('db_execute_batch', { statements });
}

/** 调一个搬进服务的原 Tauri 命令 */
export function serviceCommand(cmd: ServiceCommand, args: Record<string, unknown> = {}): Promise<unknown> {
  return serviceClient().request('x.cmd', { cmd, args });
}
