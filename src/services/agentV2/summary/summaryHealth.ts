/**
 * summary/summaryHealth.ts — 滚动摘要降级信号（P1-4）
 *
 * "AI 失忆"故障的显形出口：连续摘要维护失败达到阈值时，让 ChatPanel 能浮出一个不打扰的
 * 提示。计数放内存 Map（按 conversationId），不动 DB——理由见
 * docs/P1-4-摘要降级信号-实施方案.md「计数放内存，不动数据库」。
 *
 * 计数以 appEntry.triggerSummaryMaintenance 拿到的 MaintenanceResult 为准：
 * failed +1、updated/rebuilt 清零、skipped 不动（没尝试，不算成功也不算失败）。
 * 失败原因另存 lastError，只供 tooltip 展示，不参与计数。
 */
import type { MaintenanceResult } from './maintenance';

/** 连续失败达到这个次数才认定为持续故障（单次失败是设计内降级，不打扰） */
export const SUMMARY_DEGRADE_THRESHOLD = 3;

interface HealthEntry {
  consecutiveFailures: number;
  lastError?: string;
}

export interface SummaryHealthSnapshot {
  degraded: boolean;
  consecutiveFailures: number;
  lastError?: string;
}

const entries = new Map<string, HealthEntry>();
const listeners = new Set<() => void>();
/** 引用稳定的快照缓存：只在对应 conversationId 的状态实际变化时失效，供 useSyncExternalStore 用 */
const snapshots = new Map<string, SummaryHealthSnapshot>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function recordSummaryMaintenanceResult(conversationId: string, result: MaintenanceResult): void {
  if (result === 'skipped') return;

  if (result === 'failed') {
    const prev = entries.get(conversationId);
    const next: HealthEntry = {
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      lastError: prev?.lastError,
    };
    entries.set(conversationId, next);
    snapshots.delete(conversationId);
    notify();
    return;
  }

  // updated / rebuilt：清零
  if (entries.has(conversationId)) {
    entries.delete(conversationId);
    snapshots.delete(conversationId);
    notify();
  }
}

export function recordSummaryFailureDetail(conversationId: string, error: unknown): void {
  const prev = entries.get(conversationId);
  const next: HealthEntry = {
    consecutiveFailures: prev?.consecutiveFailures ?? 0,
    lastError: String(error).slice(0, 200),
  };
  entries.set(conversationId, next);
  snapshots.delete(conversationId);
  notify();
}

export function getSummaryHealth(conversationId: string): SummaryHealthSnapshot {
  const cached = snapshots.get(conversationId);
  if (cached) return cached;

  const entry = entries.get(conversationId);
  const snapshot: SummaryHealthSnapshot = {
    degraded: (entry?.consecutiveFailures ?? 0) >= SUMMARY_DEGRADE_THRESHOLD,
    consecutiveFailures: entry?.consecutiveFailures ?? 0,
    lastError: entry?.lastError,
  };
  snapshots.set(conversationId, snapshot);
  return snapshot;
}

export function subscribeSummaryHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 重置全部状态（测试用）：跨用例互不污染，不为生产代码提供任何清空入口 */
export function __resetSummaryHealthForTest(): void {
  entries.clear();
  snapshots.clear();
  listeners.clear();
}
