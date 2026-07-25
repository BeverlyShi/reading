/**
 * persistence/agentDb.ts — Agent V2 持久层共享 IO 助手（BEV-362）
 *
 * 读写策略（评审修正）：
 *  - 读：DB 不可用时降级为空（无记忆是合法状态，不该阻塞提问）。
 *  - 写 / 认领：DB 不可用时 **抛 AgentPersistenceUnavailableError**，绝不"假装成功"。
 *    幂等层的全部价值就是持久性，静默 no-op 会让重复任务与重复模型调用无法察觉。
 */

import { getDb } from '../../db';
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
