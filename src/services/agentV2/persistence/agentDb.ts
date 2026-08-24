/**
 * persistence/agentDb.ts — Agent V2 持久层共享 IO 助手（BEV-362）
 *
 * 读写策略（评审修正）：
 *  - 读：DB 不可用时降级为空（无记忆是合法状态，不该阻塞提问）。
 *  - 写 / 认领：DB 不可用时 **抛 AgentPersistenceUnavailableError**，绝不"假装成功"。
 *    幂等层的全部价值就是持久性，静默 no-op 会让重复任务与重复模型调用无法察觉。
 */

import { getDb, executeBatchAtomic } from '../../db';
import { isTauri } from '../../env';

type SqlDb = Awaited<ReturnType<typeof getDb>>;

/** 持久层不可用（非 Tauri 环境或数据库未就绪）——写路径据此明确失败 */
export class AgentPersistenceUnavailableError extends Error {
  constructor(operation: string) {
    super(`Agent persistence unavailable: ${operation}`);
    this.name = 'AgentPersistenceUnavailableError';
  }
}

/** 读路径用：取数据库句柄；不可用返回 null（调用方降级为空） */
export async function agentDb(): Promise<SqlDb | null> {
  if (!isTauri()) return null;
  return getDb();
}

/** 写 / 认领路径用：取数据库句柄；不可用直接抛错，不静默跳过 */
export async function requireAgentDb(operation: string): Promise<SqlDb> {
  const db = await agentDb();
  if (!db) throw new AgentPersistenceUnavailableError(operation);
  return db;
}

/** 一条待原子执行的写语句（对齐 db.executeBatchAtomic 的入参形状） */
export interface AgentBatchStatement {
  sql: string;
  params: unknown[];
}

/**
 * 取「一批写语句原子执行」的执行器：生产（Tauri）走 Rust 单连接真事务
 * （db.executeBatchAtomic，全成才提交、任一条失败整批回滚）；测试后端（node:sqlite）
 * 在 db 句柄上自带同名 executeBatchAtomic（BEGIN…COMMIT），据此注入。
 */
export function batchExecutor(db: SqlDb): (statements: AgentBatchStatement[]) => Promise<void> {
  const own = (db as unknown as {
    executeBatchAtomic?: (statements: AgentBatchStatement[]) => Promise<void>;
  }).executeBatchAtomic;
  return own ? own.bind(db) : executeBatchAtomic;
}

/** ISO 字符串 → epoch ms（供排序列）；非法输入回退当前时刻 */
export function isoToMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Date.now() : ms;
}

/** epoch ms → ISO 字符串（列 → 协议对象） */
export function msToIso(ms: number): string {
  return new Date(ms).toISOString();
}

/** JSON 列统一解析：损坏/遗留行降级为 fallback，不让单行毒死整次加载 */
export function safeParse<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}
