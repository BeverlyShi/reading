/**
 * research/limits.ts — 研究环上限常量（BEV-363）
 *
 * 单独成文件而非塞进实现文件：上限是「跨多个研究环实现文件都要读」的共享口径，写在任一
 * 实现文件里都会让另一个反向依赖实现。同 probeAttempts.ts 的取舍。
 *
 * BEV-375 起 v1 固定阶段链（Planner/Scheduler/Supervisor 实现文件）整体删除，其专属的
 * payload 上限常量（MAX_SUPERVISOR_ROUNDS/MAX_RESEARCH_QUESTIONS/PAYLOAD_*）曾留作历史
 * 参照，P2-9 第二批确认无任何调用点后删除。本文件剩下的都是 v2 researcherLoop 链路
 * （research/toolExecutor.ts 等）在用的活常量。
 */

import type { ResearchBudget } from '../protocol';

/**
 * 一次研究的检索预算。searchCalls 按「每问题约两轮」定：5 个问题 × 2 轮 + 2 次回旋；
 * readCalls 是 web 摘要不足时补正文的次数。
 *
 * 这里不再有 timeMs：墙钟上限见 loopGuard.DEFAULT_LOOP_LIMITS.maxElapsedMs（唯一生效
 * 口径）。此前的 timeMs=120s 从来没有消费者，只和真正生效的 180s 互相矛盾。
 */
export const DEFAULT_RESEARCH_BUDGET: ResearchBudget = {
  searchCalls: 12,
  readCalls: 6,
};

/** 一批检索的并发上限。再高只会同时压向量库与联网供应商，换不来更快的收敛 */
export const MAX_BATCH_CONCURRENCY = 3;

/** 单条检索动作的超时。超时按失败记一次尝试，不拖垮整批 */
export const ACTION_TIMEOUT_MS = 20_000;

/** 单条书内检索取回的段数上限 */
export const BOOK_SEARCH_TOP_K = 6;

/**
 * BEV-370：v2 自由工具循环 transcript 逐轮持久化的注入尺寸上限。
 * 单条候选 snippet 的上限，登记候选时即裁剪（toolExecutor.claimCandidateForResult）。
 */
export const TRANSCRIPT_RESULT_MAX_CHARS = 2000;

/**
 * B1-c：单条 tool_result 的模型可见文本上限（Σ candidates[].snippet + contextText）。
 *
 * 逐调用独立、零跨调用状态——这一点是刻意的：按整轮总量裁剪时，部分重放（只有未落
 * transcript 的调用会重跑）的批次更小，同一条 tool_result 两次执行会裁出不同结果，
 * 破坏 transcript 前缀稳定性。逐调用上限对「这一批里还有几条」免疫，天然稳定。
 *
 * 必须 > TOTAL_DELIVERY_BUDGET_CHARS（deliveryContext.ts）：交付层预算先于本上限生效，
 * 两者相等或倒挂会让 contextText 一进来就被这里截一刀。
 */
export const TRANSCRIPT_CALL_MAX_CHARS = 4000;

/**
 * 单轮全量的派生参考值（≈ 并发上限 × 单调用上限的量级）。enforcement 已改为逐调用
 * （见 TRANSCRIPT_CALL_MAX_CHARS），这里只作为「一轮最多会回灌多大」的估算口径保留。
 */
export const TRANSCRIPT_TURN_MAX_CHARS = 8000;
