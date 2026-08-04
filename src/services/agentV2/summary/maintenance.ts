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
import { TOKEN_BUDGET, clampText, estimateStateTokens, estimateTurnTokens } from '../tokens';
import { traceV2SummaryMaintenance, type SummaryMaintenanceTraceInfo } from '../traceAdapter';
import type { ApplyPatchResult, SummaryPatchStats } from './patch';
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

/**
 * A3-b：单次维护最多打几批（= 最多几次摘要模型调用）。
 * 挤出段一次积压太多时不追求「一轮补齐」——摘要允许滞后，余料留给下一轮：下一轮的
 * coveredThroughMessageId 切分逻辑会自然把它当成新的挤出段捡起来，不需要任何额外状态。
 */
const MAX_BATCHES_PER_RUN = 3;

/**
 * 单条挤出消息截断（A3-b）：超 summaryTurnMax 用 clampText 截断并带「…」标记。
 * 必须带标记——否则模型会把残段当全文去归纳，把「用户贴了整章然后问了一句」摘成
 * 「用户在讨论这章的开头」。未超限的原样返回（不产生无谓拷贝）。
 */
function clampTurn(turn: ConversationTurn): ConversationTurn {
  const clamped = clampText(turn.content, TOKEN_BUDGET.summaryTurnMax);
  return clamped.truncated ? { ...turn, content: clamped.text } : turn;
}

/**
 * 切连续批（A3-b）：逐条 clamp 后按 summaryInputMax 累加切分，保持原消息顺序、
 * 批间首尾相接无重叠；每轮最多 MAX_BATCHES_PER_RUN 批，余料丢给下一轮。
 *
 * 批序 = 消息序，所以逐批 updateRollingSummary 时链式 hash 天然按序接链
 * （updateRollingSummary 按 prev.sourceHash 接链）。注意
 * `hash(hash(p, b1), b2) !== hash(p, b1 ∪ b2)`——这无害：A1-b 之后 hash 只是血统
 * 打点，失效判定走 status，没有任何地方拿它跟「一次性折入全量」的值比对。
 */
function splitBatches(turns: ConversationTurn[]): ConversationTurn[][] {
  const batches: ConversationTurn[][] = [];
  let current: ConversationTurn[] = [];
  let currentTokens = 0;
  for (const turn of turns) {
    const clamped = clampTurn(turn);
    const cost = estimateTurnTokens(clamped);
    // 单条已被 clamp 到远小于总预算，故「批内至少一条」恒成立，不会切出空批
    if (current.length > 0 && currentTokens + cost > TOKEN_BUDGET.summaryInputMax) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(clamped);
    currentTokens += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches.slice(0, MAX_BATCHES_PER_RUN);
}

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

/** 跨批累加 patch 命中/拒收计数（A3-d 遥测口径：一次维护 = 一条记录） */
function mergeStats(acc: SummaryPatchStats | null, next: SummaryPatchStats): SummaryPatchStats {
  if (!acc) return next;
  const fieldCounts = { ...acc.fieldCounts };
  for (const key of Object.keys(fieldCounts) as Array<keyof typeof fieldCounts>) {
    fieldCounts[key] += next.fieldCounts[key];
  }
  return {
    fieldCounts,
    rejectedByShape: acc.rejectedByShape + next.rejectedByShape,
    rejectedByRef: acc.rejectedByRef + next.rejectedByRef,
  };
}

/** stats → 打点字段（一批都没打成时不落这几项，避免与「全 0」混淆） */
function statsInfo(stats: SummaryPatchStats | null): Omit<SummaryMaintenanceTraceInfo, 'result'> {
  return stats
    ? {
      fieldCounts: stats.fieldCounts,
      rejectedByShape: stats.rejectedByShape,
      rejectedByRef: stats.rejectedByRef,
    }
    : {};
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
 * 输入规模治理（A3-b）：两条路径喂给模型前都先逐条 clampTurn、再按 summaryInputMax
 * 切成连续批（splitBatches），每轮最多 MAX_BATCHES_PER_RUN 批串行叠加，余料留下一轮。
 *
 * 已记账的既有竞态（本波不修）：维护进行中用户编辑消息 → 写侧把行置 stale → 本次维护
 * 完成后整行覆盖写回 status='current'，那次编辑的失效信号就丢了，要等下一次编辑或
 * 下一轮才可能被重新发现。修法（写回时带版本/时间戳做 CAS）留给后续波次。
 */
async function runMaintenance(
  conversationId: string,
  deps: SummaryMaintenanceDeps,
): Promise<MaintenanceResult> {
  // 各出口统一打点（A3-d）：skipped/failed 同样要打——「摘要一直没更新」这类问题的
  // 第一手证据恰恰是一串 skipped，缺了它只能靠猜。
  const done = (
    result: MaintenanceResult,
    info: Omit<SummaryMaintenanceTraceInfo, 'result'> = {},
  ): MaintenanceResult => {
    traceV2SummaryMaintenance(conversationId, { result, ...info });
    return result;
  };

  const [allTurns, existing] = await Promise.all([
    deps.loadRecentTurns(conversationId, MAINTENANCE_LOAD_LIMIT),
    deps.loadRollingSummary(conversationId),
  ]);
  if (allTurns.length === 0) return done('skipped', { batches: 0 });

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
    if (olderTurns.length === 0) return done('skipped', { batches: 0 });
    let stats: SummaryPatchStats | null = null;
    try {
      const batches = splitBatches(olderTurns);
      let prev: RollingSummary | null = existing;
      let summary: RollingSummary | null = null;
      for (const [index, batch] of batches.entries()) {
        // 首批走 rebuild：在当前窗口重锚 hash 链、给模型「重建」口径的提示词；
        // 后续批是普通增量叠加（内容已是同一段历史的续篇，不该再重锚一次）。
        const applied: ApplyPatchResult = index === 0
          ? await rebuildRollingSummary({
            conversationId, prev, coveredTurns: batch, generate: deps.generate,
          })
          : await updateRollingSummary({
            conversationId, prev, evictedTurns: batch, coveredTurns: olderTurns,
            generate: deps.generate,
          });
        prev = applied.summary;
        summary = applied.summary;
        stats = mergeStats(stats, applied.stats);
      }
      if (!summary) return done('skipped', { batches: 0 });
      await deps.saveRollingSummary(summary);
      return done('rebuilt', {
        batches: batches.length,
        ...statsInfo(stats),
        stateTokens: estimateStateTokens(summary.state),
      });
    } catch (e) {
      console.warn('[agentV2] 滚动摘要重建失败，按 failed 降级:', e);
      notifyFailureBestEffort(deps, e);
      await markFailedBestEffort(conversationId, deps);
      return done('failed', statsInfo(stats));
    }
  }

  if (!shouldTriggerSummary(allTurns)) return done('skipped', { batches: 0 });
  if (evictedTurns.length === 0) return done('skipped', { batches: 0 });

  let stats: SummaryPatchStats | null = null;
  try {
    // 分批串行叠加（A3-b）：prev 只在内存里逐批传递，**全部成功后才单次原子写库**——
    // 任一批失败整次算 'failed'，库里保持维护前的原值，不留半截摘要（半截摘要的
    // coveredThroughMessageId 会让下一轮以为前面几批已归纳完，中间那段永久丢失）。
    // 代价是 version 一次跳 N（N=批数）：版本号只用于比较新旧，不连续可接受。
    const batches = splitBatches(evictedTurns);
    let prev: RollingSummary | null = existing;
    let summary: RollingSummary | null = null;
    for (const batch of batches) {
      const applied = await updateRollingSummary({
        conversationId,
        prev,
        evictedTurns: batch,
        coveredTurns: olderTurns,
        generate: deps.generate,
      });
      prev = applied.summary;
      summary = applied.summary;
      stats = mergeStats(stats, applied.stats);
    }
    if (!summary) return done('skipped', { batches: 0 });
    await deps.saveRollingSummary(summary);
    return done('updated', {
      batches: batches.length,
      ...statsInfo(stats),
      stateTokens: estimateStateTokens(summary.state),
    });
  } catch (e) {
    console.warn('[agentV2] 滚动摘要增量更新失败，按 failed 降级:', e);
    notifyFailureBestEffort(deps, e);
    await markFailedBestEffort(conversationId, deps);
    return done('failed', statsInfo(stats));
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
