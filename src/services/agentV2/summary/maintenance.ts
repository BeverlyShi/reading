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
  /** 失败时带出原始错误（P1-4 降级信号）：仅用于记录失败详情，绝不能反过来影响本函数的降级路径 */
  onFailure?(error: unknown): void;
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

/** onFailure 自身绝不能把失败路径炸出去——空吞，不影响 'failed' 的返回 */
function notifyFailureBestEffort(deps: SummaryMaintenanceDeps, error: unknown): void {
  try {
    deps.onFailure?.(error);
  } catch (e) {
    console.warn('[agentV2] 摘要维护:onFailure 回调自身抛错:', e);
  }
}

/**
 * 单次维护的核心决策：
 *  1. 已有摘要且 status === 'stale' → 保状态重建，优先级高于触发阈值判断——
 *     已覆盖内容变了，继续按旧摘要增量打补丁只会在错误的基础上叠加。
 *  2. 否则近期原文超阈值 → 切出新移出段，增量打补丁。
 *  3. 都不满足 → 'skipped'。
 *
 * 失效判定的唯一通道是 status（P0-2）：写侧编辑消息（conversationStore 落 UPDATE
 * ... status='stale'）与读侧 schema 降级（summaryStore 把旧 schema 行读成 stale）
 * 两条路都汇到这里。此前用 sourceHash 比对「已覆盖段」当判据——但摘要覆盖范围随会话
 * 增长只增不减，早期已覆盖的原文迟早滑出 60 条加载窗口，比对必然对不上，长会话约 30 轮
 * 后每轮都被误判 stale 退化成重建（且旧实现 prev=null，等于每轮清空长期记忆）。
 * hash 现在只做链式血统打点，不参与判定。
 *
 * 移出轮口径：与 probeContext.trimRecentTurns 的保留逻辑呈镜像——它从最新往回按
 * TOKEN_BUDGET.recentMax 保留逐字窗口；本函数把「保不住」的最旧段作为待覆盖历史
 * （olderTurns），已有摘要时再按 coveredThroughMessageId 从中切出「新移出段」
 * （增量路径的 evictedTurns）。
 *
 * 已记账的既有竞态（本波不修）：维护进行中用户编辑消息 → 写侧把行置 stale → 本次维护
 * 完成后整行覆盖写回 status='current'，那次编辑的失效信号就丢了，要等下一次编辑或
 * 下一轮才可能被重新发现。修法（写回时带版本/时间戳做 CAS）留给后续波次。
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

  // 新移出段切分：从上一版覆盖游标之后开始，游标本身及之前的都已归纳进 existing。
  let evictedTurns = olderTurns;
  if (existing) {
    const idx = olderTurns.findIndex(t => t.messageId === existing.coveredThroughMessageId);
    if (idx >= 0) {
      evictedTurns = olderTurns.slice(idx + 1);
    } else if (kept.some(t => t.messageId === existing.coveredThroughMessageId)) {
      // 游标落在逐字窗口内：摘要声称覆盖到了一条「还没被挤出去」的消息（异常数据，
      // 正常路径不可能出现）。此时 olderTurns 已全部被覆盖过，没有新移出段——按空处理，
      // 宁可这轮不更新，也不能把已覆盖的历史再喂一遍造成重复归纳。
      evictedTurns = [];
    }
    // 都没找到：游标已滑出本次 60 条加载窗口（正常长会话的常态）——窗口内的全部待覆盖
    // 历史都视为新移出段。可能与上一版有重叠，但 applySummaryPatch 各字段都按内容去重。
  }

  if (existing && existing.status === 'stale') {
    // 重建需要真实原文来重新对齐；窗口内没有任何待覆盖历史时无从对齐，跳过等下一轮。
    if (olderTurns.length === 0) return 'skipped';
    try {
      const { summary } = await rebuildRollingSummary({
        conversationId,
        prev: existing,
        coveredTurns: olderTurns,
        generate: deps.generate,
      });
      await deps.saveRollingSummary(summary);
      return 'rebuilt';
    } catch (e) {
      console.warn('[agentV2] 滚动摘要重建失败，按 failed 降级:', e);
      notifyFailureBestEffort(deps, e);
      await markFailedBestEffort(conversationId, deps);
      return 'failed';
    }
  }

  if (!shouldTriggerSummary(allTurns)) return 'skipped';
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
    notifyFailureBestEffort(deps, e);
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
    notifyFailureBestEffort(deps, e);
    return 'failed' as const;
  });
  inFlight.set(conversationId, run);
  try {
    return await run;
  } finally {
    inFlight.delete(conversationId);
  }
}
