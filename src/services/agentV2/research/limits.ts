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
 * readCalls 是 web 摘要不足时补正文的次数；timeMs 是整轮研究的墙钟上限。
 */
export const DEFAULT_RESEARCH_BUDGET: ResearchBudget = {
  searchCalls: 12,
  readCalls: 6,
  timeMs: 120_000,
};

/** 一批检索的并发上限。再高只会同时压向量库与联网供应商，换不来更快的收敛 */
export const MAX_BATCH_CONCURRENCY = 3;

/** 单条检索动作的超时。超时按失败记一次尝试，不拖垮整批 */
export const ACTION_TIMEOUT_MS = 20_000;

/** 单条书内检索取回的段数上限 */
export const BOOK_SEARCH_TOP_K = 6;

/**
 * BEV-370：v2 自由工具循环 transcript 逐轮持久化的注入尺寸上限。
 * 单条工具结果 / 单轮全量分别设上限，超出部分由工具实现（BEV-371）裁剪后再落库与
 * 回灌模型——本 issue 只定常量，enforcement 不在此处。
 */
export const TRANSCRIPT_RESULT_MAX_CHARS = 2000;
export const TRANSCRIPT_TURN_MAX_CHARS = 8000;
