/**
 * summary/casSave.ts — 滚动摘要整行写回的 CAS 契约与重试外壳
 *
 * 一会话一行、整份 state 覆盖写，并发写入方却有三类：摘要维护（load→模型→save，中间隔着
 * 若干秒的模型调用）、trusted prior answer 的 load→modify→save、以及状态标记。无条件 upsert
 * 下后写者会静默覆盖前写者——旧快照把刚落库的可信答案整行冲掉、或把 stale 覆盖回 current。
 *
 * 分工：summaryStore 只做纯 IO（见其文件头），负责判定 CAS 命中与否；「重新加载 → 重放
 * 修改 → 再写」的编排在这里，重放规则由各调用方给（它们才知道自己那次修改是什么）。
 */

import type { RollingSummary } from '../protocol';

/**
 * 写回结果。'conflict' 是「库中现状已不是写入方看到的那一版」，与 IO 失败（仍旧抛错）
 * 必须可区分：冲突要重载重试，IO 失败要按基础设施失败降级。
 */
export type SummarySaveOutcome = 'saved' | 'conflict';

/**
 * CAS 前置条件：写入方读到的那一版（null = 当时无行）。整份 RollingSummary 可直接充当。
 * status 必须一同比对——stale 标记（编辑消息、markRollingSummaryStatus）不动 version，
 * 只比 version 的话一次维护就能把编辑失效信号覆盖回 current。
 */
export type SummaryVersionExpectation = Pick<RollingSummary, 'version' | 'status'>;

export interface RollingSummaryCasStore {
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null>;
  saveRollingSummary(
    summary: RollingSummary,
    expected: SummaryVersionExpectation | null,
  ): Promise<SummarySaveOutcome>;
}

/**
 * 冲突重试上限。摘要允许滞后，故不必死磕：真正的高频并发只有「维护 + 可信答案」两方，
 * 三次还撞不上说明有别的写入方在持续推进，让本次写入放弃比无限重试安全。
 */
export const SUMMARY_SAVE_MAX_ATTEMPTS = 3;

export interface SaveRollingSummaryWithRetryParams {
  store: RollingSummaryCasStore;
  conversationId: string;
  /** 本次修改所基于的快照；调用方通常已 load 过，首轮不再重复读库 */
  base: RollingSummary | null;
  /**
   * 基于最新快照产出要落库的那一版。attempt=0 时 latest 恒为 base（未发生冲突，
   * 调用方可直接给出原本要写的那一版）；attempt>0 是冲突重放，latest 为刚重新读到的现状。
   * 返回 null = 调用方主动放弃本次写入（按 'conflict' 收口）。
   */
  replay(latest: RollingSummary | null, attempt: number): RollingSummary | null;
  attempts?: number;
}

/** CAS 写回 + 有限次「重载重放」重试；耗尽仍冲突返回 'conflict'，由调用方按自身语义收口 */
export async function saveRollingSummaryWithRetry(
  params: SaveRollingSummaryWithRetryParams,
): Promise<SummarySaveOutcome> {
  const { store, conversationId, base, replay } = params;
  const attempts = params.attempts ?? SUMMARY_SAVE_MAX_ATTEMPTS;
  let latest = base;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) latest = await store.loadRollingSummary(conversationId);
    const next = replay(latest, attempt);
    if (!next) return 'conflict';
    if (await store.saveRollingSummary(next, latest) === 'saved') return 'saved';
  }
  return 'conflict';
}
