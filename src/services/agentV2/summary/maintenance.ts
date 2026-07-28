/**
 * summary/maintenance.ts — 滚动摘要生产接线编排（P1-6）
 *
 * 定位：summarizer.ts 只负责「给定移出轮生成/应用补丁」的纯编排；本文件负责「什么时候该
 * 触发、该增量还是该重建、移出轮怎么切」——把 appEntry 的接线点收窄成一次函数调用。
 * 触发/回落/失效语义完全沿用 summarizer.ts 既有设计（shouldTriggerSummary/isSummaryStale/
 * updateRollingSummary/rebuildRollingSummary），本文件不重新设计。
 *
 * 降级底线：摘要维护绝不阻塞用户提问——调用方（appEntry）以 fire-and-forget 方式触发；
 * 本模块内部任何失败（模型/解析/校验/DB）都被捕获，返回 'failed'，绝不向上抛出。
 */

import { trimRecentTurns } from '../context/probeContext';
import type { ConversationTurn, RollingSummary } from '../protocol';
import { TOKEN_BUDGET } from '../tokens';
import {
  isSummaryStale,
  rebuildRollingSummary,
  shouldTriggerSummary,
  updateRollingSummary,
  type SummaryPatchGenerator,
} from './summarizer';

export type MaintenanceResult = 'updated' | 'rebuilt' | 'skipped' | 'failed';

export interface SummaryMaintenanceDeps {
  loadRecentTurns(conversationId: string, limit?: number): Promise<ConversationTurn[]>;
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null>;
  saveRollingSummary(summary: RollingSummary): Promise<void>;
  /** 生成/校验失败时尽力标记 failed；summaryStore 若无对应行应为空操作，不抛错 */
  markSummaryFailed?(conversationId: string): Promise<void>;
  generate: SummaryPatchGenerator;
}

/**
 * 维护窗口条数：覆盖「逐字窗口（trimRecentTurns 按 TOKEN_BUDGET.recentMax 估算保留，
 * 短消息场景可能远超 20 条）」+「预留给移出段的余量」，避免 loadRecentTurns 默认条数
 * 截断掉本该纳入摘要覆盖范围的旧消息。经验值，非精确推导。
 */
const MAINTENANCE_LOAD_LIMIT = 60;

async function markFailedBestEffort(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<void> {
  try {
    await deps.markSummaryFailed?.(conversationId);
  } catch (e) {
    console.warn('[agentV2] 摘要维护:标记 failed 状态失败:', e);
  }
}

/**
 * 单次维护的核心决策：
 *  1. 已有摘要且 stale（已覆盖消息被编辑/删除）→ 全量重建，优先级高于触发阈值判断——
 *     内容已变，继续按旧摘要增量打补丁只会在错误的基础上叠加。
 *  2. 否则近期原文超阈值 → 计算移出轮，增量打补丁。
 *  3. 都不满足 → 'skipped'。
 *
 * 移出轮口径：与 probeContext.trimRecentTurns 的保留逻辑呈镜像——它从最新往回按
 * TOKEN_BUDGET.recentMax 保留逐字窗口；本函数把「保不住」的最旧段作为待覆盖历史
 * （coveredTurns），已有摘要时再从中排除 coveredThroughMessageId 之前的部分，只把
 * 新移出的那截喂给生成器。
 */
async function runMaintenance(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<MaintenanceResult> {
  const [allTurns, existing] = await Promise.all([
    deps.loadRecentTurns(conversationId, MAINTENANCE_LOAD_LIMIT),
    deps.loadRollingSummary(conversationId),
  ]);
  if (allTurns.length === 0) return 'skipped';

  const kept = trimRecentTurns(allTurns, TOKEN_BUDGET.recentMax);
  const keptIds = new Set(kept.map(t => t.messageId));
  // 已加载消息中「保不住」的最旧段——摘要该覆盖的全部历史（受限于本次加载窗口）
  const olderTurns = allTurns.filter(t => !keptIds.has(t.messageId));

  if (existing && isSummaryStale(existing, olderTurns)) {
    try {
      const { summary } = await rebuildRollingSummary({
        conversationId,
        coveredTurns: olderTurns,
        generate: deps.generate,
      });
      await deps.saveRollingSummary(summary);
      return 'rebuilt';
    } catch (e) {
      console.warn('[agentV2] 滚动摘要重建失败，按 failed 降级:', e);
      await markFailedBestEffort(conversationId, deps);
      return 'failed';
    }
  }

  if (!shouldTriggerSummary(allTurns)) return 'skipped';
  if (olderTurns.length === 0) return 'skipped';

  let evictedTurns = olderTurns;
  if (existing) {
    const idx = olderTurns.findIndex(t => t.messageId === existing.coveredThroughMessageId);
    evictedTurns = idx >= 0 ? olderTurns.slice(idx + 1) : olderTurns;
  }
  if (evictedTurns.length === 0) return 'skipped';

  try {
    const { summary } = await updateRollingSummary({
      conversationId,
      prev: existing,
      evictedTurns,
      coveredTurns: olderTurns,
      generate: deps.generate,
    });
    await deps.saveRollingSummary(summary);
    return 'updated';
  } catch (e) {
    console.warn('[agentV2] 滚动摘要增量更新失败，按 failed 降级:', e);
    await markFailedBestEffort(conversationId, deps);
    return 'failed';
  }
}

/** 同会话进行中的维护任务，去重用——键为 conversationId */
const inFlight = new Map<string, Promise<MaintenanceResult>>();

/**
 * 维护滚动摘要（增量打补丁或全量重建），供 appEntry 在成功交付后 fire-and-forget 调用。
 * 同一 conversationId 已有维护在跑时直接返回 'skipped'（摘要允许滞后，下轮再触发）。
 * 绝不抛出：任何内部失败都已捕获，最终以 'failed' 反映。
 */
export async function maintainRollingSummary(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<MaintenanceResult> {
  if (inFlight.has(conversationId)) return 'skipped';
  const run = runMaintenance(conversationId, deps).catch((e) => {
    console.warn('[agentV2] 滚动摘要维护异常:', e);
    return 'failed' as const;
  });
  inFlight.set(conversationId, run);
  try {
    return await run;
  } finally {
    inFlight.delete(conversationId);
  }
}
